# src/attachment

Last verified: 2026-08-22

Random-access encrypted attachments. The RA-AE / SEAL construction
(draft-sullivan-cfrg-raae-02, draft-sullivan-seal-concrete-00) lives in
`schedule.ts`, `snapshot.ts`, `layout.ts`, `object.ts`, `kdf.ts` and
`crypto.ts`; CEK derivation and the wire reference
(draft-sullivan-mls-attachments-01, over the exporter tree of
draft-ietf-mls-extensions-09) in `keys.ts` and `reference.ts`.
`writer.ts`, `reader.ts` and `range.ts` are the caller's entry points:
seal a whole object, stream it back, read a byte range from the middle.

The drafts are drafts. `ATTACHMENT_COMPONENT_ID` is a private-use
placeholder for an unallocated IANA value and `ATTACHMENT_REF_VERSION`
is ours, so nothing here is a stable wire format yet.

## Enforced invariants

The subsystem is opt-in: consumers reach it through the package's `./*`
subpath export, so applications using the library for MLS alone never
bundle SEAL. `scripts/check-attachment-invariants.mjs` runs in
`npm run test:checks` and enforces:

1. `src/index.ts` never contains the string `attachment`.
2. `reader.ts` never pulls in `range.ts`. `range.ts` imports
   `parsePrefix`, `verifyRoot`, `verifyEpochRun` and `openBlock` from
   `reader.ts`, and the reverse edge would make a cycle.
3. `keys.ts` pulls in no SEAL module, for a different reason: CEK
   derivation is separable, so a caller can key a foreign scheme from
   an MLS group. Define a constant `keys.ts` needs in `keys.ts`
   rather than importing it from `crypto.ts` or `schedule.ts`.
4. No file here calls `getRandomValues`. The one value needing entropy,
   the 32-byte object salt, comes from `crypto.rng.randomBytes(32)` in
   `sealObject`. `rng` is a required field of `SealCrypto`:
   `sealCryptoFromCiphersuite` carries the ciphersuite's,
   `sealCryptoFromIds` takes one as an optional trailing argument
   defaulting to `defaultRng`, and a hand-built `SealCrypto` supplies
   its own.
5. `reader.ts`, `range.ts` and `object.ts` each call `wipeSealState`.
6. `writer.ts` wipes its CEK with `.fill(0)`; the reader and range
   `...ForGroup` wrappers pass `{ ownedCek: cek }`.
7. Every vendored SEAL vector is imported, with the counts and
   byte-identity the vectors README claims.

Checks 2 and 3 bundle with esbuild and read the metafile, so a
type-only import passes and a value import anywhere in the transitive
graph fails. Checks 5 to 7 prove presence, not reachability on every
path; the behavioural proofs are tests.

## The one dependency outside this directory

`attachmentCek` reads `KeySchedule.applicationExportSecret`, derived in
`src/key-schedule.ts` from the epoch secret with label
`application_export`. `addHistoricalReceiverData`
(`src/client-state.ts`) deliberately leaves it out of
`EpochReceiverData`, so a receiver that has advanced an epoch cannot
derive the CEK for an attachment sealed in the previous one. That is an
open decision: read "Known Limitations" in
`docs/design-plans/2026-08-19-random-access-attachments.md` before
building anything that assumes attachments survive a commit.

## Rules for every change here

- **Opaque errors.** Every failure throws a bare `AttachmentError`,
  identical for every cause; the seal path alone lets a ciphersuite's
  own error propagate untouched.
- **Ownership.** Wipe only buffers this call allocated or was handed
  as owned. Every `await` before a write to `SealState`, and every
  await in a stream's `start()` that yields one, is followed by a
  `wiped` / `cancelled` check.
- **Shadowed guards.** A guard behind another guard throws the same
  error, so a test pins it at the layer where it alone can throw, and
  a comment beside the guard says which kind it is.
- **CEK length.** A new entry point that takes a CEK calls
  `assertCekLength` before anything else.
- **Parity.** `openObject`, `decryptAttachmentStream` and the range
  path stay separate implementations of one verification and must
  agree; `test/attachment/parity.ts` is the differential check.
- **JSDoc is the contract.** `sealObject`, `openObject`,
  `encryptAttachment`, `decryptAttachmentStream`,
  `openAttachmentRange`, `EncryptedAttachment`, `SealCrypto`,
  `encodeAttachmentRef` and `validateAttachmentRef` each document what
  they throw, what memory they own and wipe, and what they deliberately
  do not own. That is the only place a consumer learns it, because
  `AttachmentError` is bare and ownership is invisible in the types.
  When a change moves a guard, adds a throw, or changes who wipes a
  key, update that JSDoc in the same commit. A wrong ownership sentence
  is worse than none: a caller who believes an entry point wipes their
  CEK will not wipe it themselves.

## Topic files

Each holds the detail, the reasons and the pinning tests for one area.
Open the file before touching what its line names.

- `docs/agents/attachment/zeroization.md` -- CEK and `SealState`
  ownership, the stream `doWipe` latches and `cancelled` flags, wipes on
  failed derivations, KDF scratch buffers, the epoch key cache, the
  exporter-tree walk, and the residual leak gaps. Open it before adding
  an await, an exit path, a cancel path or a new secret buffer, before
  changing `segmentKey`, `wipeSealState`, `safeExportSecret` or
  `attachmentCek`, or before serializing a `SealState`.
- `docs/agents/attachment/errors-and-guards.md` -- the opaque
  `AttachmentError` contract and its write-side exception, the CEK
  length check, the list of shadowed guards and where each is pinned,
  and the zero-padding gap check on all three read paths. Open it
  before adding or moving a guard or a throw, before writing a test
  that names a guard, or before changing `layout()` or `rangesFor()`.
- `docs/agents/attachment/verification-parity.md` -- why the three
  read paths share an algorithm but not code, what the differential
  test probes, and the deliberate asymmetries (recomputed vs stored
  heads, lazy leaf runs, emission before detection, ref version,
  snapshot length). Open it before refactoring verification toward
  shared code or deleting a check that looks redundant.
- `docs/agents/attachment/vectors-and-interop.md` -- the vendored and
  self-generated SEAL vectors and their gates, the `opts.salt` seam
  and its nonce-reuse hazard, and the Swift interop run: why it is a
  debug build, why the runner is macos-15 with Swift 6, and the
  `snap_id 0x0003` gap. Open it before adding or regenerating a
  vector, before using `opts.salt`, or before touching `interop/` or
  its CI job.
- `docs/agents/attachment/reader-streams.md` -- how the readers
  consume caller streams: the prefix-first gate order, zero-length
  chunks, the O(1) chunk queue, the metadata region held whole, the
  bounded range drains, and the 64 MiB multi-epoch fixture. Open it
  before changing a loop that reads a source, the reader's buffering,
  or `drainStream`, or before writing a test that needs a second epoch.
