// Runs the MLS working group's interop test runner with this package's
// adapter on one side and a reference implementation's interop client
// on the other: OpenMLS, or MLS++ when INTEROP_REFERENCE=mlspp.
//
//   1. builds the runner and the reference client at their pinned
//      revisions (src/pins.ts) under the root's node_modules/.cache/
//      (skipped when a stamp says the build is current, or when
//      MLS_INTEROP_RUNNER / OPENMLS_INTEROP_CLIENT /
//      MLSPP_INTEROP_CLIENT name binaries),
//   2. starts both gRPC servers and waits for them to accept calls,
//   3. runs every script of each scenario config under ciphersuites 1,
//      2 and 3, both handshake modes and every actor assignment,
//   4. compares the outcome of every case with the known-failures.json
//      entries for that reference.
//
// It exits 0 only when every case not listed there passed, every listed
// case failed, every listed case ran, and at least one case paired this
// package with the reference. Results land in interop/mls-client/results/.
//
// Adapted from ts-mls's interop/src/run.ts (MIT, see NOTICE.md).
import * as grpc from '@grpc/grpc-js'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { availableParallelism } from 'node:os'
import {
    closeSync,
    copyFileSync,
    existsSync,
    mkdirSync,
    openSync,
    readFileSync,
    writeFileSync,
} from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { IMPLEMENTATION_NAME } from './name.ts'
import {
    MLSPP_REPO,
    MLSPP_REV,
    OPENMLS_REPO,
    OPENMLS_REV,
    PROTOC_GEN_GO,
    PROTOC_GEN_GO_GRPC,
    RUNNER_COMBINATIONS_FIX,
    RUNNER_REPO,
    RUNNER_REV,
} from './pins.ts'

const SUITES = [1, 2, 3]
/** The scenario configs every reference runs. */
const SCENARIOS = ['ci', 'branch', 'reinit']

// --- paths -------------------------------------------------------------

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(pkgDir, '../..')
const fromRoot = (p:string) => path.resolve(repoRoot, p)

// Under node_modules so that eslint, which does not read .gitignore and
// skips node_modules by default, never walks the cloned sources.
const workDir = fromRoot(process.env.INTEROP_WORK_DIR ??
    'node_modules/.cache/webcrypto-mls-interop')
const resultsDir = fromRoot(
    process.env.INTEROP_RESULTS_DIR ?? 'interop/mls-client/results')
const configsDir = fromRoot(
    process.env.MLS_INTEROP_CONFIGS ?? 'interop/mls-client/configs')
const knownFailuresPath = fromRoot(
    process.env.INTEROP_KNOWN_FAILURES ??
    'interop/mls-client/known-failures.json')

const adapterPort = intEnv('WEBCRYPTO_MLS_PORT', 50053)
const readyTimeoutMs = intEnv('INTEROP_READY_TIMEOUT_MS', 60_000)
const scenarioTimeoutMs = intEnv('INTEROP_SCENARIO_TIMEOUT_MS', 20 * 60_000)

function intEnv (name:string, fallback:number):number {
    const raw = process.env[name]
    if (raw === undefined || raw === '') return fallback
    const n = Number(raw)
    if (!Number.isInteger(n) || n < 1) {
        throw new Error(`${name} must be a positive integer, got ${raw}`)
    }
    return n
}

// --- building the reference tools --------------------------------------

function sh (cmd:string, args:string[], opts:{
    cwd?:string
    env?:NodeJS.ProcessEnv
} = {}):void {
    console.log(`$ ${cmd} ${args.join(' ')}`)
    const r = spawnSync(cmd, args, {
        cwd: opts.cwd ?? repoRoot,
        env: opts.env ?? process.env,
        stdio: 'inherit',
    })
    if (r.error) throw r.error
    if (r.status !== 0) {
        throw new Error(`${cmd} exited with ${r.status ?? r.signal}`)
    }
}

/** A checkout of `repo` at `rev` in `dir`, fetched only when missing. */
function checkout (repo:string, rev:string, dir:string):void {
    if (!existsSync(path.resolve(dir, '.git'))) {
        sh('git', ['clone', '--quiet', repo, dir])
    }
    const has = spawnSync(
        'git', ['-C', dir, 'cat-file', '-e', rev + '^{commit}'])
    if (has.status !== 0) sh('git', ['-C', dir, 'fetch', '--quiet', 'origin'])
    sh('git', ['-C', dir, 'checkout', '--quiet', '--force', rev])
}

/**
 * Runs `build` unless `stampFile` already holds `stamp` and `output`
 * exists. The stamp is written only after a successful build.
 */
function cached (
    output:string,
    stampFile:string,
    stamp:string,
    build:() => void,
):string {
    const current = existsSync(stampFile) &&
        readFileSync(stampFile, 'utf8') === stamp
    if (current && existsSync(output)) return output
    build()
    if (!existsSync(output)) throw new Error(`Build produced no ${output}`)
    writeFileSync(stampFile, stamp)
    return output
}

function patchRunnerCombinations (file:string):void {
    const source = readFileSync(file, 'utf8')
    if (source.includes(RUNNER_COMBINATIONS_FIX.to)) return
    if (!source.includes(RUNNER_COMBINATIONS_FIX.from)) {
        throw new Error(`${file}: combinationsInner is not the pinned one`)
    }
    writeFileSync(file, source.replace(
        RUNNER_COMBINATIONS_FIX.from, RUNNER_COMBINATIONS_FIX.to))
}

function buildRunner ():string {
    if (process.env.MLS_INTEROP_RUNNER) {
        return fromRoot(process.env.MLS_INTEROP_RUNNER)
    }
    const src = path.resolve(workDir, 'mls-implementations')
    const binary = path.resolve(src, 'test-runner')
    const stamp = [
        RUNNER_REV,
        PROTOC_GEN_GO,
        PROTOC_GEN_GO_GRPC,
        RUNNER_COMBINATIONS_FIX.to,
    ].join('\n')
    const stampFile = path.resolve(workDir, 'test-runner.stamp')
    return cached(binary, stampFile, stamp, () => {
        checkout(RUNNER_REPO, RUNNER_REV, src)
        patchRunnerCombinations(
            path.resolve(src, 'interop/test-runner/main.go'))
        const bin = path.resolve(workDir, 'bin')
        const env = {
            ...process.env,
            GOBIN: bin,
            PATH: `${bin}:${process.env.PATH ?? ''}`,
        }
        sh('go', ['install', PROTOC_GEN_GO], { env })
        sh('go', ['install', PROTOC_GEN_GO_GRPC], { env })
        const proto = path.resolve(src, 'interop/proto')
        sh(process.env.PROTOC ?? 'protoc', [
            '-I', proto,
            `--go_out=${proto}`, '--go_opt=paths=source_relative',
            `--go-grpc_out=${proto}`, '--go-grpc_opt=paths=source_relative',
            path.resolve(proto, 'mls_client.proto'),
        ], { env })
        sh('go', [
            'build', '-mod=mod', '-o', binary, './interop/test-runner',
        ], { cwd: src, env })
    })
}

function sha256Files (files:string[]):string {
    const hash = createHash('sha256')
    for (const f of files) hash.update(readFileSync(f))
    return hash.digest('hex')
}

function buildOpenmls ():string {
    if (process.env.OPENMLS_INTEROP_CLIENT) {
        return fromRoot(process.env.OPENMLS_INTEROP_CLIENT)
    }
    const src = path.resolve(workDir, 'openmls')
    const binary = path.resolve(src, 'target/debug/interop_client')
    const lockfile = path.resolve(pkgDir, 'openmls.Cargo.lock')
    const stamp = [OPENMLS_REV, sha256Files([lockfile])].join('\n')
    const stampFile = path.resolve(workDir, 'openmls.stamp')
    return cached(binary, stampFile, stamp, () => {
        checkout(OPENMLS_REPO, OPENMLS_REV, src)
        copyFileSync(lockfile, path.resolve(src, 'Cargo.lock'))
        sh('cargo', [
            'build', '--locked',
            '--manifest-path', path.resolve(src, 'Cargo.toml'),
            '-p', 'interop_client',
        ])
    })
}

/**
 * MLS++'s interop client, built through the CMake wrapper in mlspp/
 * against system gRPC, protobuf, gflags, ICU, OpenSSL and nlohmann-json
 * (CMAKE_PREFIX_PATH and friends reach CMake from the environment). It
 * compiles the runner's pinned mls_client.proto, so it needs the
 * runner's checkout too.
 */
function buildMlspp ():string {
    if (process.env.MLSPP_INTEROP_CLIENT) {
        return fromRoot(process.env.MLSPP_INTEROP_CLIENT)
    }
    const src = path.resolve(workDir, 'mlspp')
    const runnerSrc = path.resolve(workDir, 'mls-implementations')
    const buildDir = path.resolve(workDir, 'mlspp-build')
    const binary = path.resolve(buildDir, 'mlspp_client')
    const wrapper = path.resolve(pkgDir, 'mlspp')
    const patch = path.resolve(wrapper, 'branch-tree.patch')
    const stamp = [
        MLSPP_REV,
        RUNNER_REV,
        sha256Files([path.resolve(wrapper, 'CMakeLists.txt'), patch]),
    ].join('\n')
    const stampFile = path.resolve(workDir, 'mlspp.stamp')
    return cached(binary, stampFile, stamp, () => {
        checkout(RUNNER_REPO, RUNNER_REV, runnerSrc)
        // checkout --force drops a patch an earlier build applied
        checkout(MLSPP_REPO, MLSPP_REV, src)
        sh('git', ['-C', src, 'apply', patch])
        sh('cmake', [
            '-S', wrapper, '-B', buildDir,
            '-DCMAKE_BUILD_TYPE=Release',
            `-DMLSPP_SOURCE_DIR=${src}`,
            `-DMLS_IMPLEMENTATIONS_SOURCE_DIR=${runnerSrc}`,
        ])
        sh('cmake', [
            '--build', buildDir, '--target', 'mlspp_client',
            '--parallel', String(availableParallelism()),
        ])
    })
}

// --- reference implementations -----------------------------------------

interface Reference {
    /** The key known-failures.json entries name it by. */
    key:ReferenceKey
    port:number
    /** Scenario configs run when none are named on the command line. */
    scenarios:string[]
    build:() => string
    args:(port:number) => string[]
}

const REFERENCE_KEYS = ['openmls', 'mlspp'] as const
type ReferenceKey = typeof REFERENCE_KEYS[number]

function isReferenceKey (s:unknown):s is ReferenceKey {
    return (REFERENCE_KEYS as readonly unknown[]).includes(s)
}

function selectReference ():Reference {
    const key = process.env.INTEROP_REFERENCE || 'openmls'
    if (!isReferenceKey(key)) {
        throw new Error('INTEROP_REFERENCE must be one of ' +
            `${REFERENCE_KEYS.join(', ')}, got ${key}`)
    }
    if (key === 'openmls') {
        return {
            key,
            port: intEnv('OPENMLS_PORT', 50051),
            scenarios: SCENARIOS,
            build: buildOpenmls,
            args: (port) => ['--host', '127.0.0.1', '--port', String(port)],
        }
    }
    // OpenMLS's interop client leaves most of the RPCs the extended
    // scenarios need unimplemented, so only MLS++ runs them, as in
    // ts-mls.
    return {
        key,
        port: intEnv('MLSPP_PORT', 50052),
        scenarios: [...SCENARIOS, 'extended'],
        build: buildMlspp,
        args: (port) => ['-live', String(port)],
    }
}

// --- processes ---------------------------------------------------------

interface Exit {
    code:number | null
    signal:NodeJS.Signals | null
    error?:Error
}

interface Running {
    name:string
    child:ChildProcess
    done:Promise<Exit>
    log:string
}

function launch (
    name:string,
    command:string,
    args:string[],
    stdoutFile?:string,
):Running {
    const log = path.resolve(resultsDir, `${name}.log`)
    const logFd = openSync(log, 'w')
    const outFd = stdoutFile ? openSync(stdoutFile, 'w') : logFd
    try {
        const child = spawn(command, args, {
            cwd: repoRoot,
            stdio: ['ignore', outFd, logFd],
        })
        const done = new Promise<Exit>((resolve) => {
            child.once('error', (error) => {
                resolve({ code: null, signal: null, error })
            })
            child.once('close', (code, signal) => {
                resolve({ code, signal })
            })
        })
        return { name, child, done, log }
    } finally {
        closeSync(logFd)
        if (outFd !== logFd) closeSync(outFd)
    }
}

function describeExit (exit:Exit):string {
    return exit.error?.message ?? String(exit.code ?? exit.signal)
}

async function stop (running:Running):Promise<void> {
    const { child } = running
    if (child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 5_000)
    try {
        await running.done
    } finally {
        clearTimeout(timer)
    }
}

function ready (port:number, deadline:number):Promise<void> {
    const client = new grpc.Client(
        `127.0.0.1:${port}`, grpc.credentials.createInsecure())
    return new Promise((resolve, reject) => {
        client.waitForReady(deadline, (error) => {
            client.close()
            if (error) {
                reject(new Error(`Server on port ${port} never became ready ` +
                    `(${error.message})`))
            } else resolve()
        })
    })
}

// --- results -----------------------------------------------------------

interface CaseResult {
    actors:Record<string, string>
    encrypt_flag:boolean
    failed_step?:number
    error?:unknown
}

interface Case {
    id:string
    passed:boolean
    mixed:boolean
    error?:unknown
}

/**
 * `<scenario>/<script>/<suite>/<private|public>/<actor>=<client>,...`,
 * actors in name order, clients by the name each server reports.
 */
function caseId (
    scenario:string,
    script:string,
    suite:number,
    run:CaseResult,
):string {
    const actors = Object.keys(run.actors).sort()
        .map((a) => `${a}=${run.actors[a]}`)
        .join(',')
    const mode = run.encrypt_flag ? 'private' : 'public'
    return `${scenario}/${script}/${suite}/${mode}/${actors}`
}

function readCases (
    scenario:string,
    suite:number,
    output:string,
):Case[] {
    let report:{ scripts?:Record<string, CaseResult[]> }
    try {
        report = JSON.parse(readFileSync(output, 'utf8'))
    } catch (err) {
        throw new Error(`${output} is not a runner report (${err})`)
    }
    const scripts = Object.entries(report.scripts ?? {})
    if (scripts.length === 0) throw new Error(`${output} ran no scripts`)

    const cases:Case[] = []
    for (const [script, runs] of scripts) {
        if (runs.length === 0) {
            throw new Error(`${scenario}/${script}/${suite} ran no cases`)
        }
        // Every assignment of the two clients to the script's actors, in
        // both handshake modes: the runner's combination generator
        // aliases slices and silently drops some unless patched (see
        // RUNNER_COMBINATIONS_FIX).
        const actors = Object.keys(runs[0]!.actors).sort()
        const assignments = new Set(runs.map((run) => JSON.stringify(
            [run.encrypt_flag, actors.map((a) => run.actors[a])])))
        if (assignments.size !== 2 ** (actors.length + 1)) {
            throw new Error(`${scenario}/${script}/${suite} did not cover ` +
                'every actor assignment in both handshake modes')
        }
        for (const run of runs) {
            cases.push({
                id: caseId(scenario, script, suite, run),
                passed: run.failed_step === undefined &&
                    run.error === undefined,
                mixed: new Set(Object.values(run.actors)).size > 1,
                error: run.error,
            })
        }
    }
    return cases
}

interface KnownFailures {
    entries:{ reason:string; references:string[]; cases:string[] }[]
}

/**
 * The listed cases for one reference. Every entry names the references
 * it applies to, so a case that fails against only one of them is
 * expected to fail only in that one's run.
 */
function readKnownFailures (reference:ReferenceKey):Map<string, string> {
    const parsed = JSON.parse(
        readFileSync(knownFailuresPath, 'utf8')) as KnownFailures
    const known = new Map<string, string>()
    for (const { reason, references, cases } of parsed.entries) {
        if (!reason?.trim()) {
            throw new Error('Every known-failures entry needs a reason')
        }
        if (!Array.isArray(references) || references.length === 0 ||
            !references.every(isReferenceKey)) {
            throw new Error('Every known-failures entry needs references, ' +
                `a non-empty list of ${REFERENCE_KEYS.join(', ')}: ${reason}`)
        }
        if (!references.includes(reference)) continue
        for (const id of cases) {
            if (known.has(id)) {
                throw new Error(`Known failure listed twice: ${id}`)
            }
            known.set(id, reason)
        }
    }
    return known
}

/** Problems with the run as a whole, one line each; empty means pass. */
function judge (cases:Case[], known:Map<string, string>):string[] {
    const problems:string[] = []
    const seen = new Set<string>()
    for (const c of cases) {
        if (seen.has(c.id)) problems.push(`case ran twice: ${c.id}`)
        seen.add(c.id)
        const listed = known.has(c.id)
        if (!c.passed && !listed) {
            problems.push(`unexpected failure: ${c.id}\n    ${String(c.error)}`)
        }
        if (c.passed && listed) {
            problems.push(`listed as a known failure but passed: ${c.id}`)
        }
    }
    for (const id of known.keys()) {
        if (!seen.has(id)) {
            problems.push(`listed as a known failure but never ran: ${id}`)
        }
    }
    if (!cases.some((c) => c.mixed)) {
        problems.push(
            `no case paired ${IMPLEMENTATION_NAME} with the reference client`)
    }
    return problems
}

// --- main --------------------------------------------------------------

async function main ():Promise<number> {
    const args = process.argv.slice(2)
    // Builds the runner and the reference client and stops: CI caches
    // the binaries between this and the run, so a failing run does not
    // throw the builds away.
    const buildOnly = args.includes('--build-only')
    const scenarios = args.filter((a) => a !== '--build-only')
    for (const s of scenarios) {
        if (!/^[a-z_]+$/.test(s)) throw new Error(`Invalid scenario: ${s}`)
    }
    const reference = selectReference()
    if (buildOnly) {
        mkdirSync(workDir, { recursive: true })
        console.log(`Built ${buildRunner()}`)
        console.log(`Built ${reference.build()}`)
        return 0
    }
    if (!existsSync(fromRoot('dist/index.js'))) {
        throw new Error('dist/ is missing: run `npm run build` first')
    }
    const referencePort = reference.port
    if (referencePort === adapterPort) {
        throw new Error(`The ${reference.key} port and WEBCRYPTO_MLS_PORT ` +
            'must differ')
    }
    const known = readKnownFailures(reference.key)

    mkdirSync(workDir, { recursive: true })
    const runner = buildRunner()
    const referenceClient = reference.build()
    mkdirSync(resultsDir, { recursive: true })

    const processes:Running[] = []
    const interrupt = () => {
        for (const { child } of processes) child.kill('SIGTERM')
    }
    process.once('SIGINT', interrupt)
    process.once('SIGTERM', interrupt)
    try {
        const servers = [
            launch(reference.key, referenceClient,
                reference.args(referencePort)),
            launch(IMPLEMENTATION_NAME, process.execPath, [
                path.resolve(pkgDir, 'src/server.ts'),
                '-p', String(adapterPort),
            ]),
        ]
        processes.push(...servers)
        // Rejects as soon as either server exits, for the whole run.
        const serverExit = Promise.race(servers.map(async (server) => {
            const exit = await server.done
            throw new Error(`${server.name} server exited ` +
                `(${describeExit(exit)}); see ${server.log}`)
        }))
        serverExit.catch(() => {})

        const deadline = Date.now() + readyTimeoutMs
        await Promise.race([
            Promise.all([
                ready(referencePort, deadline),
                ready(adapterPort, deadline),
            ]),
            serverExit,
        ])

        const cases:Case[] = []
        const toRun = scenarios.length ? scenarios : reference.scenarios
        for (const scenario of toRun) {
            const config = path.resolve(configsDir, `${scenario}.json`)
            if (!existsSync(config)) throw new Error(`No config ${config}`)
            for (const suite of SUITES) {
                const name = `${scenario}-${suite}`
                const output = path.resolve(resultsDir, `${name}.json`)
                // No -fail-fast: every case runs, so each one's outcome
                // can be compared with the known-failures list.
                const test = launch(name, runner, [
                    '-client', `127.0.0.1:${referencePort}`,
                    '-client', `127.0.0.1:${adapterPort}`,
                    '-config', config,
                    '-suite', String(suite),
                ], output)
                processes.push(test)
                const timer = setTimeout(
                    () => test.child.kill('SIGTERM'), scenarioTimeoutMs)
                let exit:Exit
                try {
                    exit = await Promise.race([test.done, serverExit])
                } finally {
                    clearTimeout(timer)
                }
                // The runner exits non-zero when any case failed, and
                // still writes its report first; a missing or broken
                // report is what makes the exit fatal.
                if (exit.error || exit.signal) {
                    throw new Error(`${name} runner died ` +
                        `(${describeExit(exit)}); see ${test.log}`)
                }
                const found = readCases(scenario, suite, output)
                const failed = found.filter((c) => !c.passed).length
                const mixed = found.filter((c) => c.mixed).length
                console.log(`${name}: ${found.length} cases, ` +
                    `${failed} failed, ${mixed} mixed`)
                cases.push(...found)
            }
        }

        const problems = judge(cases, known)
        const passed = cases.filter((c) => c.passed).length
        console.log(`\n${cases.length} cases: ${passed} passed, ` +
            `${cases.length - passed} failed (${known.size} known). ` +
            `Results: ${resultsDir}`)
        if (problems.length === 0) {
            console.log('Interop run against ' + reference.key +
                ' matches known-failures.json.')
            return 0
        }
        console.error(`\n${problems.length} problem(s):`)
        for (const p of problems) console.error(`  ${p}`)
        return 1
    } finally {
        await Promise.all(processes.map(stop))
        process.removeListener('SIGINT', interrupt)
        process.removeListener('SIGTERM', interrupt)
    }
}

main().then(
    (code) => { process.exitCode = code },
    (err:unknown) => {
        console.error(err instanceof Error ? err.message : err)
        process.exitCode = 1
    },
)
