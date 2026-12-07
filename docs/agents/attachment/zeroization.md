# Attachment zeroization

Who owns each secret in `src/attachment/`, where it is wiped, and the
gaps that remain. The general rule is the root `AGENTS.md`'s: `fill(0)`
only a buffer the current call allocated.

## The CEK and the SealState

The three `...ForGroup` wrappers derive a fresh CEK and pass it into
the encryption or decryption machinery. The CEK is the wrapper's to
wipe, on every exit path:

- Successful operation (writer only). `encryptAttachmentForGroup`
  wipes in a `finally`, so its throw path is covered by the same line.
  The two stream wrappers have no success path to wipe on, because the
  CEK outlives the call; they pass `{ ownedCek: cek }` so the stream
  owns and wipes it.
- Stream construction throws (reader and range only).
- Stream operations throw or error.
- The stream or read is cancelled.
- `close()` is called on a range read (seek-then-abandon only).

`SealState` (`payloadKey`, `snapKey`, `nonceBase`, the epoch key cache)
is wiped on the same list.

## Stream wipe machinery in reader.ts and range.ts

Both files use the same two-latch `doWipe`: one latch for the state,
one for the CEK. A cancel that lands while `start()` is parked on an
await finds `ctx` still null, so that call must leave the state latch
unset -- otherwise the later `doWipe`, once `ctx` exists, is swallowed
and the schedule stays live. In the reader the state exists before
`ctx` does, so `doWipe` latches on a separate `state` variable rather
than on `ctx.state`.

The latches only help if something calls `doWipe` later. When the whole
object arrives in the first chunk, nothing after the commitment gate
reads the cancelled source again, so a cancel during the gate's last
derivation could let startup finish with a live schedule and no pull to
wipe it (audit 2026-10 F4). So:

- The reader has a third flag, `cancelled`, set only by `cancel()`, and
  `start()` checks it as soon as `openCommitment` returns: if set, it
  wipes and returns. Any new await in `start()` that hands back a
  `SealState` needs the same check right after it.
- `range.ts`'s `start()` drains the caller's range streams and then does
  the whole decryption, and a cancel does not stop those awaits from
  resuming. It sets `cancelled` in `cancel()` and re-checks it after
  every await in `start()`: after each drain, after `verifyRoot`
  (`throwIfCancelled`), after each `verifyEpochRun`, and before each
  `openBlock`. Throwing there routes the wipe through `start()`'s
  catch, which by then has a `ctx`, and stops the read from decrypting
  a window nobody will consume. Erroring an already-cancelled stream is
  a spec no-op, so the throw does not surface.

The reader's `start()` takes `ciphertext.getReader()` inside its own
`try`. An already-locked input stream makes that call throw a raw
`TypeError`, which outside the try escaped with the owned CEK still
live. Put everything that can fail in `start()` inside the try; the
catch converts the failure into `AttachmentError` and wipes.

Tests:

- `test/attachment/cancel-schedule-wipe.ts` pins all three stream entry
  points at each schedule label, using `pauseAt` and `pureKdfSuite` from
  `test/attachment/kdf-recorder.ts`. With a JavaScript HKDF and a fully
  buffered source, everything after the gate is released is a
  microtask, so `settle()` is a queue flush, not a timing wait. Keep
  every derivation label out of a fixture's objectId: the commitment
  frames the objectId into its info, and the recorder matches labels by
  substring.
- The 'range null-ctx cancel' test in `test/attachment/cek-wipe.ts`
  pins both halves of the range path's cancel handling.

## Failed derivations wipe what they derived

- `startOpen` derives the whole schedule before it can recompute the
  commitment, so when the gate rejects, the keys already exist. It
  calls `wipeSealState` before throwing. The thrown error stays a bare
  `AttachmentError`. A throwing `startOpen` never returns a state, so
  no caller holds one.
- `deriveSchedule` keeps every buffer it has derived and zeroes them
  all if a later derivation rejects, then rethrows the original error,
  so the seal path still propagates a crypto failure untouched.
- `verifyRoot` owns the state from `openCommitment` until it returns
  it and wipes it on any rejection of `checkRoot`, not only a mismatch.
  `checkRoot` itself leaves the state alone: its other caller, the
  sequential reader, has already stored it where `doWipe` reaches it.

A new step between "derived" and "handed to someone who can wipe it"
needs the same catch. `recordingSuite` in
`test/attachment/kdf-recorder.ts` keeps every `kdf.expand` output by
label and can reject at a label; `test/attachment/failed-derivation-wipe.ts`
asserts on those buffers rather than on a `SealState`.

## KDF scratch buffers

`sealKdf` zeroes its extract input and PRK in a `finally`, and `encode`
zeroes the parts `frame()` built once they are concatenated, so wiping
the CEK leaves no copies in `kdf.ts`. Neither touches the caller's
`ikm` or the returned output. A test that inspects KDF buffers must
snapshot them when they are handed over: the live extract input is
zero by the time the call returns (the L10 tests in
`test/attachment/cek-wipe.ts`).

## The epoch key cache

`segmentKey` derives from the payload key and the epoch index alone,
so all 2^`epochLength` segments of an epoch share one key. `SealState`
carries an `epochKeys` map keyed by epoch index; `segmentKey` fills it
on the first segment of each epoch and later segments are a lookup.

- **The returned key is the state's.** `segmentKey` hands back the
  cached array, not a copy. Treat it as read-only: zeroing it would
  poison every remaining segment of the epoch, which is why
  `sealSegment` and `openSegment` leave it alone.
- **`wipeSealState` owns the cache.** It zeroes each buffer and then
  clears the map. Clearing alone would hand live epoch keys to the
  garbage collector, so both halves matter; both are pinned by
  `test/attachment/epoch-key-cache.ts`.
- **A wiped state stays wiped.** `wipeSealState` sets `SealState.wiped`,
  and `segmentKey` checks it after the `sealKdf` await: a cancel can
  land while a derivation is in flight, and caching its result would
  put a live key back into a wiped state. On a wiped state `segmentKey`
  zeroes the key it just derived and throws, so the reader's `pull` and
  the range path's `start()` stop before any AEAD call. That throw lands
  on an already-cancelled stream, so the caller never sees it as
  tampering. Any new `await` before a write to `SealState` needs the
  same check. A test that gates a derivation must also assert after
  releasing the gate, or it never sees the resumed step;
  `test/attachment/cancel-epoch-key.ts` is the pattern.

Nothing in `src/` serializes a `SealState`. Anything that adds
serialization must exclude `epochKeys`, which is recoverable from
`payloadKey` and cheaper to re-derive than to transport.

## The exporter tree

`safeExportSecret` walks 16 levels from `applicationExportSecret` to
the component secret. Every node it derives is wiped as soon as its
child exists, and the node in hand is wiped on the throw path too. The
root belongs to the caller's `KeySchedule`, which outlives the
derivation, so the walk compares each node against it by identity and
leaves it intact.

`attachmentCek` wipes the component secret in a `finally`. That secret
derives the CEK for every objectId in the epoch, so it is worth more
than any one CEK, and on the throw path nothing else holds a reference
to clear it.

`safeExportSecret` is exported, and its return value belongs to the
caller once it returns, so it is not wiped there. `attachmentCek` is
the only caller in `src/` and it owns that buffer.

Covered by `test/attachment/exporter-tree-wipe.ts`, which records
`kdf.expand` outputs and can make a chosen expand throw.

## Residual gaps

1. **Reader stream constructed, never read, never cancelled.** A
   `decryptAttachmentStream` whose stream is never touched leaks its
   CEK, its `SealState`, **and one buffered segment of decrypted
   plaintext** (the auto-pull at `highWaterMark: 1`). A bare
   `ReadableStream` has no disposal hook; closing this gap needs a
   breaking API change that returns a closeable object. Recorded as a
   known limitation in
   `docs/design-plans/2026-08-19-random-access-attachments.md`.
2. **Range read constructed, never read, never closed.** A range read
   whose `decrypt` is never called leaks its CEK. `close()` wipes it
   only when this layer owns the key, i.e. when the read was opened
   with `opts.ownedCek`: `wipeCek` is `opts?.ownedCek?.fill(0)`. `close`
   is a required member of `AttachmentRangeRead`, so `if (read.close)`
   always passes and says nothing about whether a key gets wiped.
   `openAttachmentRangeForGroup` passes `ownedCek`, so its read is
   single-use: after any stream ends or `close()` is called, a later
   `decrypt` errors when it verifies the commitment against zeros.
   `openAttachmentRange` called directly with the caller's own CEK and
   no `opts` gives a `close()` that deliberately wipes nothing -- the
   key is the caller's -- and the read is reusable. The caller wipes
   its own key.

The third known gap, the sequential reader holding the whole metadata
region, is a memory bound rather than a secret; see
`docs/agents/attachment/reader-streams.md`.
