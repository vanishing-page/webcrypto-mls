# mls-client

A gRPC server implementing the MLS working group's `mls_client.proto`
over this package, and a script that runs the working group's interop
test runner with it on one side and a reference implementation's
interop client on the other: OpenMLS or MLS++. It is the only place
this package meets another MLS implementation.

The adapter imports `@vanishing.page/webcrypto-mls` through a `file:`
link to the repository root, so it runs against the built `dist/`, the
code that ships.

## Run

Needs Node 22.18 or later (the sources run through Node's type
stripping), Go and `protoc`, plus Rust for OpenMLS or CMake and a C++
toolchain for MLS++. Set `PROTOC` when the `protoc` on the path is not
the one to use.

```sh
npm run build
npm run interop:openmls
npm run interop:mlspp
```

The first run clones the runner and the reference implementation at
the revisions pinned in `src/pins.ts` and builds both under
`node_modules/.cache/` at the repository root, patching the runner's
actor-assignment generator, which otherwise skips assignments in
scripts with four or more actors. Later runs reuse the builds until
`src/pins.ts`, `openmls.Cargo.lock` or a file in `mlspp/` changes. A
root `npm ci` wipes that cache. Pass `--build-only` to `src/run.ts` to
build and stop, as CI does before caching the binaries.

Both references run every script in `configs/ci.json`,
`configs/branch.json` and `configs/reinit.json`. MLS++ also runs
`configs/extended.json` (ts-mls's own reinit, branch, external signer
and group context extension scripts), most of whose RPCs OpenMLS's
interop client leaves unimplemented. Each script runs under
ciphersuites 1, 2 and 3, with handshake messages both public and
private, and with every assignment of the two clients to the script's
actors. Each case's outcome is compared with `known-failures.json`.
The run exits non-zero when a case not on that list fails, when a
listed case passes or never runs, when no case paired this package
with the reference, or when either server fails to start. Reports and
server logs are written to `results/`.

### MLS++

MLS++ builds through the CMake wrapper in `mlspp/`, adopted from
ts-mls, which compiles its interop client against system gRPC,
protobuf, gflags, ICU, OpenSSL and nlohmann-json and the runner's
pinned `mls_client.proto`. `mlspp/branch-tree.patch` fixes the client's
own Branch RPC, which reads the ratchet tree after moving the state
away; it changes no protocol processing. On Ubuntu 24.04 the
dependencies are the packages CI installs (see
`.github/workflows/nodejs.yml`). Elsewhere, point CMake at them through
the environment, for example `CMAKE_PREFIX_PATH`, `OPENSSL_ROOT_DIR`
and `ICU_ROOT`; set `CMAKE_GENERATOR=Ninja` to build with Ninja.

Environment overrides, all optional:

- `INTEROP_REFERENCE`: `openmls` (the default) or `mlspp`. The npm
  scripts set it.
- `MLS_INTEROP_RUNNER`, `OPENMLS_INTEROP_CLIENT`,
  `MLSPP_INTEROP_CLIENT`: prebuilt binaries, which skip the build.
- `INTEROP_WORK_DIR`, `INTEROP_RESULTS_DIR`, `MLS_INTEROP_CONFIGS`,
  `INTEROP_KNOWN_FAILURES`: where clones, results, configs and the
  known-failures list live. Relative paths are from the repository
  root.
- `OPENMLS_PORT` (50051), `MLSPP_PORT` (50052), `WEBCRYPTO_MLS_PORT`
  (50053),
  `INTEROP_READY_TIMEOUT_MS`, `INTEROP_SCENARIO_TIMEOUT_MS`.

Arguments name scenario configs in `configs/` without `.json`, for
example `node interop/mls-client/src/run.ts ci`.

OpenMLS 0.8.0's interop client implements neither branch nor ReInit,
so in `branch` and `reinit` only the cases that put this package in
every role can pass; the rest are on the known-failures list.

## Known failures

`known-failures.json` groups case ids under the reason they fail, and
each group names the references it applies to in `references`
(`openmls`, `mlspp` or both). A run against one reference expects
exactly that reference's groups to fail, so a case only MLS++ fails is
listed for `mlspp` alone. A
case id is `<config>/<script>/<suite>/<private|public>/<actors>`, the
actors in name order with the client each one ran on, for example
`ci/commit_empty/1/private/alice=OpenMLS,bob=webcrypto-mls`. Every
reason points at the ticket or deliberate difference behind it. When a
change makes a listed case pass, the run fails until the entry is
removed.

Typecheck the adapter with `npm run typecheck` from this directory.
