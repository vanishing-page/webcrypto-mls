# The client's inbound pipeline

How an entry gets from the room's socket into `state.group`:
`delivery-client.ts` (the socket), `connection.ts` (the dispatcher),
`entry-queue.ts` and `delivery-cursor.ts` (pure ordering rules), and
`apply-entry.ts` (processing), all under
`example-realistic-demo/client/`.

The entry queue takes its apply function as an argument so that "a
live entry arriving mid-replay is applied after the batch" is a Node
test rather than a browser step. Keep new ordering rules on that pure
side.

## `connection.ts` is the only dispatcher

`connection.ts` is the one dispatcher for inbound `RoomMessage`s and
the one owner of the open hook. Extend behavior through `applyEntry`
and `onControl` in `ConnectionDeps`, inside its single switch over
`msg.type`, and call `deps.onControl` once per message.

The cursor moves in exactly two places: in `connection.ts` after a
successful apply, and in `delivery-client.ts`'s `onError` for an entry
it skips (undecryptable `application`, malformed, or a commit the
verdict skips). A control message never moves it.

The `log` case answers a page with `replay` from the page's last seq;
the paging rules are in `room.md`, "The replay is paged".

## Introducing a socket

Everything the client says on a fresh socket goes in `introduce` in
`connection.ts`, run by the dispatcher's `challenge` case, because the
room challenges every socket as soon as it accepts it and `create` and
`hello` carry a signature over that challenge (`proveIdentity` in
`mls-actions.ts`). Nothing can be said before the challenge arrives.
`onOpen` resets the queue and forgets the last challenge, and does
nothing else.

Every socket gets its own challenge, so what `introduce` sends is
re-sent on every reconnect for free; that is what makes a join request
outlive a dropped connection. Signing is async: `introduce` drops a
proof whose challenge is no longer the current socket's, since the new
socket would only refuse it. The page supplies the *decision* through
`ConnectionDeps` -- `isCreating()`, `joinRequest()`, `prove()` -- and
`introduce` owns the order the messages go in. `hello` comes first
either way: the room attaches a socket to an identity there, and an
unattached socket has nobody to answer.

## Entries that arrive before a group

`pushEntries` has three states: group present (queue it), a Welcome in
flight (hold, then flush when the join resolves), and neither (drop,
because the post-`welcome-you` replay re-delivers it). Keep the middle
state. A plain null check in its place throws away the entire replay of
a joiner who was offline when approved -- the demo's headline scenario
-- and nothing re-requests it, because the keepalive prevents the
reconnect.

## The entry queue's drain lets nothing escape

`push()` starts `drain()` and never awaits it. A throw inside the drain
is an unhandled rejection that leaves `draining` stuck at `true`, and
every later push is swallowed because `push` believes a drain is
running: a wedge with no symptom. The `apply` call is guarded, and so
is the `onError` handler, which writes signals and can therefore throw.
A handler that fails is treated as `'stop'`, since an entry whose
failure nobody handled is exactly the case where advancing past it
would corrupt the epoch. A new call inside `drain` gets the same guard.

## What `applyEntry` turns away before processing

A throw out of `applyEntry` is what the queue reads as a failed commit:
the queue stops and writes "Reload to resynchronise" over the page. Two
guards keep entries that are nobody's fault from reaching that path.

The first line of `applyEntry`, before the group check, is the guard
for a terminal client state. Being removed closes the socket, but the
queue still holds whatever was pushed before the close and the creator
can commit again immediately, so `applyEntry` gets entries this client
has no key for. Any future state in which this client can no longer
process entries goes in that same guard.

Then `applyEntry` skips anything that is not a `commit`. A joiner's
replay includes application messages sent before it joined, encrypted
at epochs it holds no keys for, and this client's own entries arrive
both live and on replay. Testing that guard needs a payload the client
*cannot* decrypt: one it can decrypt leaves `state.group` alone either
way, because `processMessage` returns an application message's
plaintext without a `newState`.

## A failed entry is two different failures

`onError` in `delivery-client.ts` decides between them, and the room's
survival depends on it. An entry whose payload is not an MLS message at
all is skipped: the cursor advances and the queue carries on, because
no group state could have moved. An entry that decodes and then fails
to process stops the queue, because an epoch really did pass that this
client could not follow.

Nothing on `LogEntry` tells them apart. `kind` is asserted by the
sender and stored verbatim beside an opaque payload, so any admitted
member can write `{kind:'commit', payload:'AAAA'}`. Read as a failed
commit, it stops every other member's queue at that seq permanently:
`hello` resends the same cursor, the replay serves the same entry, and
it fails identically for ever.

The answer is `MalformedEntryError` in `malformed-entry.ts`, thrown by
`processEntry` from the decode step only and recognised by
`isMalformedEntry`. Keep it narrow: widening where it is thrown --
wrapping the `processMessage` call, say -- turns a real desync into a
silent skip, the more dangerous of the two mistakes. The base64 decode
is inside the decode step deliberately: `atob` throws on non-base64 in
a browser while node's `Buffer` quietly drops the bad characters, so a
catch that looks unreachable in the Node suite is the path a browser
actually takes.

`processMessage` (`src/process-messages.ts`) refuses nothing on your
behalf: it treats every wireformat other than `mls_public_message` as
private and reads `.privateMessage` off it, so a Welcome or a key
package fails as a `TypeError` from inside the library. `processEntry`
checks the wireformat itself before calling in. A test of a refusal
asserts which error arrives, since the crash throws too.

A commit that decodes and then fails is not always a desync either: a
replayed old commit, or one from a member who is not the creator,
fails for ever in the same way. So `processEntry` wraps its
`processMessage` call in `EntryProcessingError`, carrying the group id
and epoch the message was framed for (cleartext in both wire formats),
and `onError` hands that to `commitFailureVerdict` in
`commit-verdict.ts`. Only a commit framed for this group, at this
client's epoch, whose `entry.sender` is the identity at leaf 0 of the
client's own tree (`creatorOf` in `membership.ts`) stops the queue;
anything else advances the cursor. A failure carrying no framing still
stops, because it is the unknown case. The room's half is
`mayWriteKind` in `room-logic.ts`, which refuses a `commit` from anyone
but the creator (probe check 28). It reads the sender's claimed `kind`,
so it supplements the client's verdict and cannot replace it.

## Matching this client's own messages

MLS cannot decrypt a message its own sender produced, so `chat.ts`
records the plaintext at send time and `recordOwn` in `apply-entry.ts`
matches it to the room's echo (`room.md`). The match is **on the
ciphertext**: `state.outbound` holds `{ payload, text }` pairs, and
`recordOwn` finds the pair whose `payload` equals the echoed entry's.
Two sends never share a payload, because each reads a fresh generation
out of the sender's secret tree.

A positional FIFO looks equivalent and is not. `send()` returning true
means only that the socket was open; a frame handed to a socket that
dies before it flushes is discarded, and nothing tells the page. The
list can hold a send the room never logged, and a positional match
would file that message's text against the next echo's seq for the rest
of the session. `test/example-realistic-demo/apply-entry.ts` fails if
the match becomes positional.

No match at all is the ordinary case after a reload: nothing persists
the plaintexts, so those messages render as placeholders.

## Connection status is two signals

`state.connection` is the machine-readable state
(`connecting`/`open`/`reconnecting`/`closed`) and `state.status` is the
human sentence. A state transition writes both, in one `batch()`;
updating one alone renders as a contradiction ("Connection: open" over
"Connection lost. Reconnecting...").

A notice announcing a wait is owed a retirement. Whoever writes an
in-flight sentence (`index.ts` writes "Opening room ...",
`delivery-client.ts` writes "Connection lost.") does not handle the
message that ends the wait; the `connection.ts` dispatcher does. So a
new message that ends a wait clears the sentence that announced it, or
the notice stays for the life of the page.

## A terminal state is written, not awaited

`state.connection` advances on events, which breaks down where no event
will come. A deliberate `close()` while a reconnect is pending has no
socket left to emit a close event, so leaving `'closed'` to the handler
leaves the page reading `reconnecting` for good. Where the event that
would report a transition may already have fired, write the state at
the point of decision as well; the handler setting the same value again
is harmless.

The reconnect timer is the other half. `connect()` and `close()` both
make a pending attempt redundant, and a timer nobody cancels fires later
into a state it was not written for, replacing a socket that is already
open. Every path that opens or retires a socket cancels the timer first.
