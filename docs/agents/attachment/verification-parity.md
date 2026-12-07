# Verification parity across the three read paths

`openObject`, the streaming reader `decryptAttachmentStream` and the
range path (`openAttachmentRange`) verify the same sealed object
independently, on purpose. Read this before refactoring any of them
toward shared code, and before deleting a check that looks redundant.

## Same algorithm, separate code

All three recompute each leaf as `segmentLeaf(ciphertext, tag)`, fold
leaves into an epoch head with `epochHead`, fold heads into a root with
`epochTreeRoot`, and compare the root against the reference snapshot.

They share no verification logic because their shapes differ.
`openObject` has the whole object buffered and verifies it
synchronously before decrypting. The streaming reader splits the work
across `parsePrefix`, `verifyRoot`, `verifyEpochRun` and `openBlock` so
`range.ts` can call just the pieces a seek needs. Merging them would
force streaming state machinery and lazy verification onto
`openObject` without removing the risk that two paths diverge.

The safeguard against silent divergence is the differential test in
`test/attachment/parity.ts`. It mutates a sealed object at a
deterministic list of offsets, one or two per layout region -- salt,
commitment, stored snapshot, epoch head, both halves of a metadata
leaf, the padding gap, segment ciphertext -- and asserts all three
paths return the same verdict at each. The range path runs a one-byte
window at plaintext offset 0, whose fetched ranges cover every offset
in the sweep; the one header region it does not fetch is the second
epoch's metadata run, and no offset lands there. It probes every
region, not every byte; weigh it accordingly before concluding a
refactor is safe.

## Deliberate asymmetries

These remain after verification is complete. They follow from the
different input types and operation shapes; they are not bugs to fix
by unifying the paths.

### Which heads the root is computed from

`openObject` folds the **recomputed** epoch heads into the root. The
streaming reader's `checkRoot` (which `verifyRoot` composes for the
range path) folds the **stored** heads. Both bind the stored heads
before releasing plaintext, at different points: `openObject` with an
explicit constant-time comparison of each recomputed head against its
stored counterpart, the reader transitively, because a tampered stored
head changes the root it computes.

They are security-equivalent today, and the differential test agrees
at every epoch-head offset. The load is carried differently: in the
reader the stored-head binding is enforced twice over; in `openObject`
it rests entirely on the head comparison. That comparison is sole
defence, so keep it. Disabling it makes `openObject` accept a tampered
stored head the streaming path still rejects -- a divergence, which the
differential test's epoch-head offsets catch.

### Lazy leaf-run verification

`openObject` verifies every leaf and every epoch head before
decrypting anything: its loop recomputes all leaves and stores all
heads before calling `openSegment`.

The range path checks the root against the stored heads upfront in
`verifyRoot`, then verifies only the leaf runs of the epochs its window
touches, via `verifyEpochRun`. That is safe because the stored heads
are already bound to the root, so laziness defers only the
leaf-run-to-head binding, and only for data the consumer never
receives. A read that returns no bytes from epoch 5 owes no guarantee
about epoch 5's leaf run: the head covering it was checked and no
epoch-5 plaintext was handed over. The sequential reader is not lazy --
it must buffer every run before block 0 anyway
(`docs/agents/attachment/reader-streams.md`), so it verifies each run
as it arrives in `start()` -- but the same argument would make a lazy
reader safe.

The argument holds only where the root is folded from stored heads;
`openObject` folds recomputed ones, so it does not carry over there.

### Emission before detection

For a mutation inside segment N, the streaming reader emits segments 0
through N-1 and then errors. `openObject` detects everything before
decrypting and emits nothing. Both reject the object; they differ in
what the consumer saw first.

Partial emission is safe: the stream validates the root and the whole
header before emitting any plaintext, so header mutations are caught
first. A mutation inside a segment changes only that segment's leaf,
and the segments already emitted belong to a validated epoch. So a
test asserting "no plaintext emitted" applies only to mutations
detectable from the header; a mutation inside a segment carries no
such assertion for the streaming path.

### Ref version checking

`openObject` takes a structural `{ snapshot:Uint8Array,
plaintextLength:number }`, not an `AttachmentRef`, so it has no version
field to check. `decryptAttachmentStream` receives a real
`AttachmentRef` and calls `validateAttachmentRef`, which enforces
`version` per `reference.ts`. `openObject` validates `objectId` and
`plaintextLength` the same way the reader does; only the `version`
check lacks a counterpart, and adding one means changing `openObject`'s
signature, which is out of scope.

### Snapshot length

`validateAttachmentRef` checks the snapshot length and takes an
optional `kdfSize`. A ref carries no ciphersuite, so a caller with no
crypto in hand can only check membership in `SNAPSHOT_LENGTHS` (32,
48, 64 -- the KDF output sizes of the supported suites).
`decryptAttachmentStream` and `openAttachmentRange` have a
`SealCrypto`, so they pass `crypto.kdf.size` and pin the one length
that can be right. `openObject` has no ref and so no such check, but it
is not exposed: `constantTimeEqual` returns false for unequal lengths
before comparing anything, so a wrong-length snapshot fails the root
gate. Each layer has its own test (`test/attachment/ref-snapshot-length.ts`
and `test/util/constant-time-compare.ts`); keep both, since neither
covers the other's layer.
