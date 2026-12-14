# interop/mls-client

The gRPC adapter and run script for the MLS working group's interop
runner. `README.md` says how to run it and what the known-failures
file holds.

- It is its own npm package with its own `package-lock.json`, so gRPC
  never enters the root dependency set or its `npm audit` baseline.
  Install it with `npm ci --prefix interop/mls-client`; change its
  dependencies from this directory, never from the root.
- That lockfile copies the root `package.json` into its `../..` entry,
  so a root dependency or version change goes stale here too. Run
  `npm install --package-lock-only` in this directory in the same
  change.
- The adapter imports the package by name through a `file:../..`
  link, which resolves through `exports` to the built `dist/`. Run
  `npm run build` at the root before typechecking or running it, and
  after any change to `src/` you want it to see. Only the root export
  and the `./*` subpaths are reachable, exactly as for a consumer.
- Sources are `.ts` run by Node's type stripping, so relative imports
  carry the `.ts` extension and only erasable syntax is allowed (no
  enums, namespaces or parameter properties); `tsconfig.json` enforces
  both.
- Cloned reference sources and builds go under the root's
  `node_modules/.cache/`. Anywhere else in the tree, `npm run lint`
  walks into them: eslint does not read `.gitignore`.
- A case that fails for a reason other than a missing RPC goes on
  `known-failures.json` under its own reason, pointing at the ticket or
  deliberate difference behind it. Never list a case to quiet a
  failure you have not explained. The run fails on any listed case
  that passes, so remove entries in the change that fixes them.
- Every known-failures entry names its `references` (`openmls`,
  `mlspp`). A run checks only its own reference's entries, so a case
  that now passes against one reference comes off that reference's
  entry alone. Mixed-case ids carry the reference's Name (`OpenMLS`,
  `mlspp`), so ids are not shared across references; the all-adapter
  ids are, and each reference's entry lists them separately.
- Pins live in `src/pins.ts` and nowhere else: CI's binary cache key
  hashes that file, so a pin elsewhere would not rebuild the cache.
- The default ports (50051-50053) collide with an interop run in
  another worktree; set `WEBCRYPTO_MLS_PORT` and the reference's port
  when one is running. Never run the two npm scripts at once: each
  starts with `npm ci --prefix interop/mls-client`, and the second
  wipes the first's `node_modules` mid-run.
- MLS++ needs C++ gRPC, protobuf, gflags, ICU, OpenSSL and
  nlohmann-json. On macOS, Homebrew's gRPC and protobuf may not match
  (or protoc may not even start); building gRPC from source with its
  bundled protobuf and abseil into a prefix under `node_modules/.cache/`
  and pointing `CMAKE_PREFIX_PATH`, `OPENSSL_ROOT_DIR`, `ICU_ROOT` and
  `PROTOC` at it works. Its bundled zlib does not compile against
  recent macOS SDKs; pass `-DgRPC_ZLIB_PROVIDER=package`. CMake 4
  refuses gRPC 1.71's bundled c-ares without
  `-DCMAKE_POLICY_VERSION_MINIMUM=3.5`, and gflags ships a `BUILD`
  file that a `build/` directory collides with on macOS's
  case-insensitive filesystem, so give its build directory another
  name. Homebrew has no nlohmann-json config package; install its
  headers into the same prefix. `CMAKE_PREFIX_PATH` in the environment
  is colon-separated, not semicolon-separated.
- Debug a failing case from `results/<config>-<suite>.json` (the
  runner's transcript of every RPC) and `results/webcrypto-mls.log`
  (the adapter's stderr, which logs every INTERNAL error with its
  stack).
- The runner is built from its pinned revision; `protoc` from Homebrew
  can be broken by an abseil upgrade, in which case point `PROTOC` at
  a standalone release binary.
- The adapter's `ClientConfig` matches a branch's members to the old
  group's by basic-credential identity (`compareLeafNodes`), not
  signature key: the runner has every branch member create a fresh key
  package. A resync `ExternalJoin` still reuses the signature keys of
  the joiner's prior state in that group, because this package's
  receiver accepts an external commit's Remove only of a leaf with the
  joiner's own signature key.
- Proposals the runner forwards are processed with an accept-all
  `IncomingMessageCallback`: the library's default refuses every
  `new_member_proposal`, and the runner commits a joiner's self-signed
  Add by reference. An external signer is a key package's signature
  pair; `proposeExternal` finds its index by key, so the runner's
  `signer_index` goes unread.
- The runner hands every member, the committer included, the proposals
  a commit references; a member's own proposals are skipped by the
  bytes it sent this epoch (`ownMessages`). External PSKs are stored per
  state id or transaction id, so a joiner keeps the ones installed on
  its key package.
- OpenMLS's interop client at the pinned revision has no branch or
  ReInit, so those configs pass only with this package in every role.
  To tell an adapter bug from a library defect, rerun with a one-line
  change to `src/` and `npm run build` (the adapter reads `dist/`),
  then revert: a defect found this way is listed with its reason, not
  fixed in the adapter's change.
