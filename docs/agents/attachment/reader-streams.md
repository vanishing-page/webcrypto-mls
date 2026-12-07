# Attachment reader input, cost and limits

How `reader.ts` and `range.ts` consume caller streams, the cost bounds
they hold, and the one memory limit that stays open.

## The reader gates on the prefix, then reads the header in runs

The sequential reader's `start()` takes the first 32 + nh bytes (salt
and stored commitment) and calls `openCommitment` before reading
further. It then takes the stored snapshot and epoch heads for
`parsePrefix` and `checkRoot`, and only then reads the metadata, one
epoch's run at a time, each checked by `verifyEpochRun` before the
next is read. `verifyRoot` is `parsePrefix` and `checkRoot` composed,
kept for `range.ts`, which has the whole header in hand anyway.

The byte bound -- a commitment rejection lands after the prefix plus
one chunk, with the source cancelled -- is pinned by the L11 tests in
`test/attachment/commitment-gate.ts` with a counting source. They pin
the ordering, not the compare.

## Zero-length chunks are legal input

A caller's `ReadableStream` (a `TransformStream`, a socket adapter, a
`fetch` body) can enqueue a zero-length `Uint8Array` at any point,
including on the read just before `done`. Every loop in `reader.ts`
that consumes the source decides "is there data here" by
`value.length`; an empty `Uint8Array` is truthy, so `value` alone
answers the wrong question.

The end-of-stream check in `pull` is the easy place to get wrong,
because it is the only loop that wants to see nothing. It reads until
`done`, accumulating lengths, and breaks once it has seen a single byte
so a large trailing garbage stream is not drained. Reading once and
testing `result.value` reports a legal trailing empty chunk as trailing
ciphertext, which surfaces as an `AttachmentError` on a good object.
`test/attachment/streams.ts` pins this with `chunkedWithEmpties` from
`test/attachment/stream-helpers.ts`, beside the trailing-bytes and
truncation cases that must still reject.

## The reader's chunk queue stays O(1) per byte

A source may emit one byte per chunk, so the number of buffered chunks
is bounded only by the block size -- 65536 for a full segment. Anything
done per `read()` that touches every buffered chunk is quadratic in
the chunk count (summing with `reduce`, consuming with `Array.shift`).

`reader.ts` keeps `bufferedBytes` as a running total updated by
`pushChunk` and `consumeFront`, and a `bufferHead` index instead of
shifting. Read and consume the buffer only through those helpers, or
the totals and the queue drift apart. On a 132096-byte object from a
1-byte-chunk source this is the difference between 44 s and 104 ms;
`test/attachment/small-chunks.ts` pins it with a wall-clock budget.

## The sequential reader holds the whole metadata region

A known residual limit. Every segment's leaf and tag sit in the header
ahead of block 0, and `openBlock` needs a segment's stored leaf and tag
when its block arrives, so by block 0 the reader holds all of them --
O(nSeg), about 48 bytes per 64 KiB segment at nh=32, for the life of
the stream. What is bounded is the number of copies: `start()` reads
each run straight into one `metadata` buffer through `takeInto`, so the
region is held once rather than in the chunk queue, a reassembled
header and a slice of it. Bounding it to one epoch would need a layout
that interleaves metadata with the blocks, which is a wire format
change.

## Range drains are bounded by the source

`drainStream` in `range.ts` (unrelated to the test helper of the same
name) takes its range's length and cancels and throws as soon as it has
received more, so an oversized or endless body costs at most one chunk
past the range. A failure or a consumer cancel runs `cancelSources`,
which cancels the reader mid-drain and every later stream.
`test/attachment/range-drain.ts` pins both with `highWaterMark: 0`
counting sources, so `pulled` is exactly what the drain asked for; a
source that must stay open parks its `pull` on its own cancel promise
rather than on a timer.

## Reaching a second epoch costs a 64 MiB object

`ATTACHMENT_EPOCH_LENGTH` is 10, so segment 1024 is the first keyed
from epoch 1, and `SEGMENT_MAX` is 65536, so the smallest object with
a whole segment past the first epoch is 1025 * 65536 = 67,174,400
octets of plaintext. `reader.ts` and `range.ts` read both constants
from `schedule.js` rather than from a parameter, so a synthetic
`LayoutParams` with a tiny `segmentMax` pins `layout.ts` arithmetic but
cannot reach either read path.

`test/attachment/multi-epoch-fixture.ts` therefore seals that object
once per run behind a cached promise and hands the same
`MultiEpochFixture` to every caller. A test that needs a second epoch
awaits `multiEpochFixture()` and treats the result as read-only;
sealing another costs the suite about half a second each.
