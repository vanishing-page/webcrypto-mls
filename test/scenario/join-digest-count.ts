import { test } from '@substrate-system/tapzero'
import { skipReason } from '../helpers/skip.js'
import {
    type ClientState,
    type KeyPackage,
    type PrivateKeyPackage,
    type Proposal,
    type Welcome,
    acceptAll,
    createCommit,
    createGroup,
    createGroupInfoWithExternalPub,
    defaultCapabilities,
    defaultLifetime,
    emptyPskIndex,
    generateKeyPackage,
    getCipherSuite,
    getCiphersuiteFromName,
    joinGroup,
    joinGroupExternal,
    processMessage,
} from '../../src/index.js'
import type {
    CiphersuiteImpl,
    CiphersuiteName,
} from '../../src/crypto/ciphersuite.js'
import type { Hash } from '../../src/crypto/hash.js'
import type { MLSMessage } from '../../src/message.js'
import { sampleCiphersuites } from '../helpers/suite-filter.js'
import { testClientConfig } from '../helpers/client-config.js'

// Upstream #964: once parent nodes hold unmerged leaves, verifying the
// parent hashes of a joined tree rehashed a sibling subtree per such
// parent and per key-package leaf below it, without the cache. A join
// should cost about one tree hash, however the tree was built.
const SIZE = 64

// A 64-leaf tree has 127 nodes. Digests counted per join, measured
// before and after the change (the count does not depend on the suite):
//   shape (a): 4224 before, 129 after
//   shape (b): 1408 before, 229 after
// The bound is 4x the node count, 508: twice the larger cost today,
// and under 40% of the smaller cost before.
const NODES = 2 * SIZE - 1
const BOUND = 4 * NODES

type Keys = { publicPackage:KeyPackage, privatePackage:PrivateKeyPackage }

type Built = {
    impl:CiphersuiteImpl
    // the creator, after the commit adding the joiner
    creator:ClientState
    joiner:Keys
    welcome:Welcome
}

for (const cs of sampleCiphersuites()) {
    test('a join into a tree built in two halves around a path commit ' +
        'costs about one tree hash - ' + cs, async (t) => {
        const built = await orSkip(t, cs, halves)
        if (built === undefined) return
        await joinCounted(t, built)
    })

    test('a join into a tree built in batches, each ending in a path ' +
        'commit, costs about one tree hash - ' + cs, async (t) => {
        const built = await orSkip(t, cs, batches)
        if (built === undefined) return
        await joinCounted(t, built)
    })

    test('an external join into a tree built in two halves around a ' +
        'path commit agrees with the group - ' + cs, async (t) => {
        const built = await orSkip(t, cs, halves)
        if (built === undefined) return

        const groupInfo = await createGroupInfoWithExternalPub(
            built.creator, [], built.impl)
        const outsider = await member('outsider', built.impl)
        const joined = await joinGroupExternal(
            groupInfo,
            outsider.publicPackage,
            outsider.privatePackage,
            false,
            built.impl,
            built.creator.ratchetTree,
            testClientConfig,
        )
        const creator = await processed(
            {
                version: 'mls10',
                wireformat: 'mls_public_message',
                publicMessage: joined.publicMessage,
            },
            built.creator,
            built.impl,
        )
        t.ok(bytesEqual(joined.newState.keySchedule.epochAuthenticator,
            creator.keySchedule.epochAuthenticator),
        'the external joiner agrees with the group')
    })
}

async function joinCounted (t:any, built:Built) {
    const counter = countingHash(built.impl.hash)
    const joined = await joinGroup(
        built.welcome,
        built.joiner.publicPackage,
        built.joiner.privatePackage,
        emptyPskIndex,
        { ...built.impl, hash: counter.hash },
        undefined,
        undefined,
        testClientConfig,
    )

    t.ok(bytesEqual(joined.keySchedule.epochAuthenticator,
        built.creator.keySchedule.epochAuthenticator),
    'the joiner agrees with the group')
    t.comment(`digests during the join: ${counter.count()}`)
    t.ok(counter.count() < BOUND,
        `the join costs fewer than ${BOUND} digests`)
}

function countingHash (inner:Hash):{ hash:Hash, count:() => number } {
    let calls = 0
    return {
        hash: {
            digest: (data) => {
                calls++
                return inner.digest(data)
            },
            mac: (key, data) => inner.mac(key, data),
            verifyMac: (key, mac, data) => inner.verifyMac(key, mac, data),
        },
        count: () => calls,
    }
}

async function orSkip (
    t:any,
    cs:CiphersuiteName,
    build:(impl:CiphersuiteImpl) => Promise<Built>,
):Promise<Built | undefined> {
    try {
        return await build(await getCipherSuite(getCiphersuiteFromName(cs)))
    } catch (error:any) {
        if (error?.name === 'NotSupportedError' ||
            error?.name === 'DependencyError') {
            t.comment(`Skipping ${cs}: ${skipReason(error)}`)
            return undefined
        }
        throw error
    }
}

/**
 * Shape (a): the creator adds half the group, a member in the other
 * half of the tree commits with a path, and the creator adds the rest,
 * the joiner last. Every leaf added after the path commit is unmerged
 * at each parent that commit set.
 */
async function halves (impl:CiphersuiteImpl):Promise<Built> {
    const others = await members(impl)
    let creator = await created(impl)

    const half = others.slice(0, SIZE / 2)
    const first = await added(creator, half, impl)
    creator = first.newState

    // leaf SIZE / 2, the first leaf in the right half of the tree
    const pathCommitter = await joined(half[half.length - 1]!,
        first.welcome, impl)
    const pathCommit = await createCommit(
        { state: pathCommitter, cipherSuite: impl })
    creator = await processed(pathCommit.commit, creator, impl)

    const rest = others.slice(SIZE / 2)
    const last = await added(creator, rest, impl)
    return finish(impl, last, rest)
}

/**
 * Shape (b): members are added in batches of 8, and the last member of
 * each batch commits with a path. The last batch holds the joiner.
 */
async function batches (impl:CiphersuiteImpl):Promise<Built> {
    const others = await members(impl)
    let creator = await created(impl)

    for (let start = 0; start < others.length; start += 8) {
        const batch = others.slice(start, start + 8)
        const result = await added(creator, batch, impl)
        if (start + 8 >= others.length) return finish(impl, result, batch)

        const committer = await joined(batch[batch.length - 1]!,
            result.welcome, impl)
        const pathCommit = await createCommit(
            { state: committer, cipherSuite: impl })
        creator = await processed(pathCommit.commit, result.newState, impl)
    }
    throw new Error('unreachable')
}

function finish (
    impl:CiphersuiteImpl,
    last:{ newState:ClientState, welcome:Welcome },
    batch:Keys[],
):Built {
    return {
        impl,
        creator: last.newState,
        joiner: batch[batch.length - 1]!,
        welcome: last.welcome,
    }
}

/** Every member but the creator; the last one is the joiner. */
function members (impl:CiphersuiteImpl):Promise<Keys[]> {
    return Promise.all(Array.from({ length: SIZE - 1 },
        (_, i) => member(`m-${i}`, impl)))
}

async function created (impl:CiphersuiteImpl):Promise<ClientState> {
    const creator = await member('creator', impl)
    return createGroup(
        new TextEncoder().encode('join-digest-count'),
        creator.publicPackage,
        creator.privatePackage,
        [],
        impl,
        testClientConfig,
    )
}

async function added (
    state:ClientState,
    keys:Keys[],
    impl:CiphersuiteImpl,
):Promise<{ newState:ClientState, welcome:Welcome }> {
    const result = await createCommit(
        { state, cipherSuite: impl },
        { extraProposals: keys.map(addOf), ratchetTreeExtension: true },
    )
    if (result.welcome === undefined) throw new Error('expected a Welcome')
    return { newState: result.newState, welcome: result.welcome }
}

function joined (
    keys:Keys,
    welcome:Welcome,
    impl:CiphersuiteImpl,
):Promise<ClientState> {
    return joinGroup(
        welcome,
        keys.publicPackage,
        keys.privatePackage,
        emptyPskIndex,
        impl,
        undefined,
        undefined,
        testClientConfig,
    )
}

async function processed (
    message:MLSMessage,
    state:ClientState,
    impl:CiphersuiteImpl,
):Promise<ClientState> {
    if (message.wireformat !== 'mls_private_message' &&
        message.wireformat !== 'mls_public_message') {
        throw new Error('expected a framed commit')
    }
    const result = await processMessage(
        message, state, emptyPskIndex, acceptAll, impl)
    if (result.kind !== 'newState') throw new Error('expected a new state')
    return result.newState
}

function member (name:string, impl:CiphersuiteImpl):Promise<Keys> {
    return generateKeyPackage(
        { credentialType: 'basic', identity: new TextEncoder().encode(name) },
        defaultCapabilities(),
        defaultLifetime(),
        [],
        impl,
    )
}

function addOf (keys:Keys):Proposal {
    return { proposalType: 'add', add: { keyPackage: keys.publicPackage } }
}

function bytesEqual (a:Uint8Array, b:Uint8Array):boolean {
    return a.length === b.length && a.every((byte, i) => byte === b[i])
}
