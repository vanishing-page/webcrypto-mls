# Attachment errors, guards and padding

The error contract of `src/attachment/`, the guards that enforce it,
and how to write a test that actually pins one of them.

## One error type, on purpose

Every failure here throws `AttachmentError`, which carries no
detail and always the same message. A commitment mismatch, an AEAD
reject, a snapshot mismatch and a malformed reference must be
indistinguishable to the caller. Throw the bare error: no `cause`, no
code, no subclass. The library's `ValidationError` / `InternalError`
split (root `AGENTS.md`) is informative by design and this one is not.

The seal path is the exception: it does not wrap. `encryptAttachment`
and `encryptAttachmentForGroup` throw `AttachmentError` from their own
guards, but an error raised by the supplied ciphersuite (an
`hpke.encryptAead` that rejects, say) propagates untouched. The opacity
rule exists so a reader cannot tell one integrity failure from another;
a writer's own crypto blowing up is no integrity signal about anyone's
data, and hiding its cause only makes it harder to debug. A test that
injects a write-side failure pins the throw by identity, not with
`instanceof AttachmentError`.

## A caller-supplied CEK is checked for length, once

`assertCekLength` lives in `keys.ts` next to `CEK_LENGTH`. `sealObject`,
`openObject`, `decryptAttachmentStream` (synchronously, since it
returns its stream synchronously) and `openAttachmentRange` call it
before anything else. A new entry point that takes a CEK calls it
first too. `encryptAttachment` inherits the check through `sealObject`
and has no guard of its own: a second copy would be dead code no
mutation test could reach.

The check matters more on the open path than it looks. HKDF takes
keying material of any length, so a short CEK seals happily with less
entropy than the design assumes; that half is pinned by the absence of
a throw. On open, a wrong-length CEK would be rejected anyway by the
commitment several derivations later, so a test that only asserts
`AttachmentError` passes with the guard deleted.
`test/attachment/cek-length.ts` wraps the KDF in a call counter and
asserts zero derivations; the stream entry point is pinned the same way
with a source that counts its pulls.

## Which layer a guard can be pinned at

One opaque error type means a guard standing behind another guard is
indistinguishable from it: delete the inner one and the outer one
throws the identical `AttachmentError`. Several checks here are depth
rather than sole defence, and a test that names one has to be written
at the layer where it is the only thing that can throw.

The guards known to be shadowed, and where their tests live:

- `segmentKey`'s index guard sits in front of an identical one in
  `segmentAad`, so `sealSegment` and `openSegment` cannot pin it. It is
  pinned by calling `segmentKey` directly in
  `test/attachment/seal-validation.ts`. Its `index < 0n` half is
  shadowed further by `uint64be` and is not pinnable at all.
- `openSegment`'s tag-length guard is shadowed by the AEAD, which also
  rejects a short tag. Its test wraps `aead.decrypt` in a counter and
  asserts zero calls, pinning the guard by the AEAD never running.
- `openBlock`'s leaf comparison cannot be reached first through the
  stream or range API: a tampered metadata leaf changes its epoch head,
  so `verifyEpochRun` rejects first, and tampering ciphertext or tag is
  the AEAD's job. `test/attachment/reader-header.ts` pins it by calling
  `openBlock` on a `HeaderContext` whose leaf digest half was corrupted
  after `verifyHeader` returned. The stream-level test there is a
  reachability smoke test and says so.
- `range.ts`'s `!blockData` guard is unreachable while the per-stream
  length comparison above it stands, because the sparse view is keyed
  by the same ranges the decrypt loop walks. It stays as commented
  depth; the length comparison is pinned by an over-long range stream,
  where nothing else objects.
- The commitment gate in `startOpen` is shadowed on every public read
  path: delete its compare and `openObject`, `decryptAttachmentStream`
  and `openAttachmentRange` still reject a wrong CEK or objectId,
  because the snapshot root check also derives from the CEK and fires
  first. `test/attachment/seal-core.ts` pins the gate by calling
  `startOpen` directly and asserting it rejects before touching the
  AEAD. `test/attachment/commitment-gate.ts` is the reachability half:
  every entry point reaches a rejection, all with the identical opaque
  error. It is deliberately not mutation-sensitive to the gate.

When adding a guard, work out which kind it is and say so in a comment
next to it. A test titled after a guard that another guard shadows is
worse than no test: it reports coverage that is not there.

## The zero-padding invariant

`layout()` rounds the first segment offset up to the next `segmentMax`
boundary (64 KiB). The gap between the header and the first segment
depends only on plaintext length and ciphersuite, so the
segment-aligned offset is computable from those two values alone,
which makes HTTP Range requests possible without a manifest. The writer
leaves the gap zero implicitly: `sealObject` allocates a
zero-initialised buffer and never writes that region.

Why the check exists: without it, two byte-different stored objects
verify as the same attachment, which breaks any content-addressed
locator. All three read paths reject a non-zero gap with
`AttachmentError`:

- `openObject` calls `isZeroRegion` on the gap right after its length
  check.
- `decryptAttachmentStream` checks each span as the gap-skipping loop
  in `start()` trims it, rejecting at the first non-zero byte.
- `range.ts` checks it in `decryptRangeStream`'s `start()`, after the
  per-range length checks and before `parsePrefix`, so nothing is
  decrypted and no plaintext is emitted on a bad gap.

The range path can check only because `rangesFor()` fetches the gap:
it emits `[headerSize, firstBlockOffset)` as its own range whenever
that interval is non-empty, purely for this check. Keep that range.
Coalescing usually merges it with the metadata runs on one side and the
first fetched block on the other, so it rarely appears as a distinct
entry in `ranges`. The cost was accepted deliberately: the gap is up to
`segmentMax - 1` bytes, so a one-byte range read fetches just under
64 KiB extra, and parity across the three paths was judged worth it.

The gap is empty only when `headerSize` lands exactly on a `segmentMax`
boundary; `rangesFor` then emits no zero-length range, and
`decryptRangeStream` skips the check under the same
`firstBlockOffset > headerSize` guard. The first real sizes where that
happens are around 85 MiB at nh=32, too large to seal in the suite, so
the empty-gap branch is pinned by the synthetic `rangesFor` test in
`test/attachment/layout.ts` rather than by a round-trip.
