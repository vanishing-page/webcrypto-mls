# Writing and debugging tests

Read before writing a test, debugging a failing, stalled or flaky run,
testing a demo component, or building a forged message for a
receive-side check. The always-on test rules are in the root
`AGENTS.md`.

## Ciphersuite fan-out

Loop over `testCiphersuites()` (`test/helpers/suite-filter.ts`):
`MLS_SUITES` narrows it, and CI relies on that to split the matrix
into four shards. A test whose cost is out of proportion to what a
second suite would tell it loops over `sampleCiphersuites()`, the
sample intersected with the current shard. `test/suite-filter.ts`
asserts the shards partition the matrix, so a ciphersuite added to
`src/` needs a line in that helper's cost table.

## Run completeness

Both runners require tapzero's closing plan and totals to agree, so a
run that stops early fails instead of passing green.

- Node: `scripts/run-tests.mjs` checks stdout with `tapRunOutcome`
  (`scripts/tap-outcome.ts`, covered by `test/tap-outcome.ts`). A test
  awaiting a promise that never settles empties the event loop, and
  node exits 0 with every later test unrun.
- Browser: `scripts/run-browser-tests.mjs` checks with
  `browserRunOutcome` (`scripts/browser-tap.ts`, covered by
  `test/browser-tap.ts`). tapout ends a run quiet for three seconds,
  so a step silent for longer reports progress.

The usual stall is a fixed sleep standing in for something that
*will* happen. To wait for an event, use `until`
(`test/example-realistic-demo/async-helpers.ts`), which polls and
fails loudly at a deadline; `longEnoughToHaveFinished` beside it is
only for asserting that something has *not* happened. A timing flake
does not show in one run: run the bundled file 32 times in parallel
and count outputs with no `1..N` line.

## Browser run gotchas

`npm run test:browser` bundles `test/index.ts` into headless Chromium.

- Install a replaced global with `Object.defineProperty`: in a browser
  `indexedDB` is a getter-only accessor on `Window.prototype`, so
  assignment throws and ends the run.
- Keep printed output clear of `Failed`, `FAIL` and `Error:`, which
  tapout reads as failure. A skipped ciphersuite (Chromium words it
  `Failed to execute 'importKey' on 'SubtleCrypto'`) routes its reason
  through `skipReason` in `test/helpers/skip.ts`.

## tapzero and bigints

`equal` and `notEqual` JSON-serialize the actual value on failure, and
a decoded message holds a bigint `epoch`, so a failing comparison
throws and ends the run. For decode-succeeds or decode-refused, assert
a boolean: `t.ok(decodeX(...) !== undefined)`.

## Demo components

Assert on components by calling them as plain functions and reading
the returned vnode; a component that calls a hook cannot be tested
that way, so the demos split each view into a presentational half and
a stateful half.

The attachments demo is one component holding an AudioContext and a
stream reader, so its logic lives in plain modules it calls:
`example/attachment-plan.ts` (seek window, range formatting and
slicing, status text, teardown) and `example/playback-loop.ts` (the
scheduling loop, driven by an injected `ChunkScheduler`). Neither
imports preact. New demo logic goes there and is tested directly;
`attachments-demo.ts` itself is untested.

`test/example/vnode.ts` holds the shared vnode helpers. `findByClass`
compares the whole `class` attribute by equality, so it finds nothing
on an element with two classes; `findByClassToken` matches one class
among several. The wrong one returns an empty array, so a present
element reads as absent.

## Forging peer input

A receive-side check needs an input the sending code already refuses,
so the input is forged. Mutating a result does not work: every leaf is
hashed into the tree, the GroupContext and the confirmation tag. Four
shapes:

- `forgeAddCommit` (`test/helpers/forge-commit.ts`, beside
  `withLeafKey`) builds an Add-only commit and its Welcome from the
  exported pieces (`createContentCommitSignature`, `nextEpochContext`,
  `initializeEpoch`, `createGroupInfoWithRatchetTree`,
  `encryptGroupSecrets`); with no path and no PSK, both secrets are
  all-zero. `forgePathlessCommit` beside it takes by-value Removes and
  Adds and returns only the commit, for a commit whose proposals need
  an UpdatePath it lacks; the Add-only form is its honest control.
- `withCommitLeafKey` (`test/validation/leaf-key-dishonest-committer.ts`)
  wraps a `CiphersuiteImpl` so `createCommit` itself emits a chosen
  UpdatePath leaf key, and every hash and signature agrees with it.
- `forgeWelcome` (`test/validation/join-tree-forgeries.ts`) wraps any
  ratchet tree in a Welcome a member signs, for a join-time rule; the
  joiner never sees a transcript, so the epoch secrets can be fresh.
  Replacing a leaf under a non-blank parent breaks that parent's hash,
  so put a forged leaf in a new slot.
- Re-signing a real public commit after editing its proposals
  (`test/scenario/custom-proposal-rejection.ts`) keeps the honest
  confirmation tag, so anything that gets past the check under test
  fails as a `CryptoVerificationError`. The confirmed transcript hash
  covers the signature, and ML-DSA signing is hedged, so the
  unchanged-commit control only passes when `sign` is made repeatable
  for the test (`withRepeatableSignatures`).
- `forgeCommit` (`test/scenario/update-path-ciphertext-count.ts`)
  edits a real commit's content and re-signs it. The confirmation tag
  covers the signature through the confirmed transcript hash, and
  ML-DSA signs non-deterministically, so keeping the original tag
  passes the control only on deterministic suites. It captures the
  commit secret by wrapping `kdf.extract` (the call salted with the
  committer's init secret) and recomputes the tag with
  `nextEpochContext`, `initializeEpoch` and `createConfirmationTag`.

A forgery that has drifted (a stale tree hash, a wrong transcript
input) is still refused, often as a `ValidationError`, so a refusal
that checks only the error class cannot tell the two apart. Every
forging helper therefore has an in-suite control, per ciphersuite,
that feeds it honest inputs and requires acceptance, as the first
test in `join-tree-forgeries.ts` does.

`Hash` has no `size`; use `kdf.size`. tsc says so, but an esbuild run
builds `new Uint8Array(hash.size)` as an empty array, which equals an
empty parent hash, so the "tampered" tree is accepted.

A test that forges a Welcome and then calls `joinGroup` passes
`initPrivateKey.slice()`: `joinGroup` zeroizes the buffer, so
decrypting the GroupSecrets afterwards (or joining twice) silently
uses a zero key. `test/validation/welcome-path-secret-required.ts`
shows the decrypt-edit-re-encrypt shape.

To have a peer deliver an invalid proposal, sign it with
`protectProposalPublic` or `protectExternalProposalPublic`
(`test/validation/proposal-validation.ts`); `createProposal` refuses
it. The proposer's own state does not hold a proposal signed that way,
so a control that commits it by reference has a third member receive
both the proposal and the commit. Every member holding a pending
proposal refuses to send application data, so a stored proposal's
control commits it rather than sending a message.

## KeyPackage lifetimes

`validateLifetimeOnReceive: false` turns off only the current-time
check on a peer's KeyPackage leaf. The `maximumTotalLifetime` cap and
`notAfter` not before `notBefore` apply on every path, joins included,
so a test that replays fixed KeyPackages with long windows (the RFC
passive-client vectors) also raises `maximumTotalLifetime`, as
`test/test-vectors/passive-client-scenarios.ts` does. To get a bad
lifetime past the sender, generate the KeyPackage with it
(`generateKeyPackage` does not check lifetimes) and add it through
`forgeAddCommit`.

## KeyPackage extensions and GREASE

To build a KeyPackage whose capabilities or own extensions break a
rule `generateKeyPackage` enforces, pass them to `sameSignerKeyPackage`
(`test/helpers/same-signer-key-package.ts`), which signs whatever it is
given; inside `proposal-validation.ts`, `resignKeyPackage` does the same.

`defaultCapabilities()` appends random GREASE values to every list, so
a test that needs a GREASE type to be unlisted filters it out of
`capabilities.extensions` explicitly, or it fails about one run in ten.

## Interop and benchmarks

`npm run test:interop` builds a Swift executable against swift-raae,
so it runs only on the `macos-15` CI job; see
[attachment/vectors-and-interop.md](attachment/vectors-and-interop.md)
for the debug-build requirement.

`npm run bench` (`scripts/bench.ts`) times `createCommit`,
`processMessage` and `joinGroup` at 64, 256 and 1024 members, by hand
only, in about twenty seconds. It imports only `src/index.ts` and
`test/helpers/`, so it measures what a consumer can call. Each task
reuses one input state per iteration, since states are values --
except `joinGroup`'s `initPrivateKey`, which it zeroizes, so each join
gets a `.slice()`.

To hold an operation to a cost, count digests rather than time it:
wrap `impl.hash` so `digest` counts its calls and pass
`{ ...impl, hash: wrapped }` to the call, as
`test/scenario/join-digest-count.ts` does for `joinGroup`. The count
does not depend on the suite, so it runs on `sampleCiphersuites()`. A
new `Hash` object starts with a cold tree-hash cache, so the count
covers the whole tree.
