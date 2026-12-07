# Commits, approvals and the group

How the realistic demo's client changes its MLS group:
`mls-actions.ts`, `approvals.ts`, `pending-commit.ts`, `chat.ts`,
`group-lock.ts` and `membership.ts`, under
`example-realistic-demo/client/`. Only the creator commits in this
demo.

## `mls-actions.ts` is the one caller of the library

Every MLS library call in the client goes through `mls-actions.ts`.
Base64 is split: the two encoders come from `../../src/index.js`, and
the decoders `base64ToBytes`/`base64urlToBytes` come from
`../../src/util/byte-array.js`, which `index.js` does not re-export.
Those four are the whole set; reuse them.

## Every commit is a PrivateMessage

Every commit the demo sends is framed with `wireAsPublicMessage:
false`, and a new commit path is too. The explainer promises the room
never sees the creator's name, and a commit with an UpdatePath (a
Remove, or any forced path) carries the committer's leaf, credential
and all; framed publicly, that is the name in the room's log.
`test/example-realistic-demo/mls-actions.ts` checks it by searching the
base64-decoded payload for the name's bytes, and a new commit path gets
the same test.

## One lock over `state.group`

`chat.ts`, `approvals.ts` and `apply-entry.ts` each read `state.group`,
await an MLS call, and assign what it returned. Two of them overlapping
throws one write away. A lost commit leaves this client permanently at
an epoch nobody else is at, after the room was told about the new one;
a lost send makes a spent generation live again, and the next message
encrypts a second plaintext under the same key and nonce.

So the ordering belongs to no one module. `createGroupLock()` is built
on the page and passed to all three; each module's own serialisation
(the chain in `approvals.ts`, the serial drain in `entry-queue.ts`)
orders only its own work. A new module that reads the group and writes
it back takes the same lock, with the read *inside* the job: a read
taken before `lock.run` sees the state from before whatever the lock is
holding writes to it.

The lock's tail never rejects, on purpose. Chaining onto a rejected
promise would skip every job behind a failure, and one refused send
would silence the page for the rest of the session.

## Membership comes from the tree

`membership.ts` derives the member list from the client's own
`RatchetTree`. The room never parses a commit, so it cannot know the
roster; its `roster` message supplies only connected and disconnected
marks, joined against this list by `identity`. `identity` is the
base64url of the leaf's `signaturePublicKey`, which is what the room
uses on the wire. The credential name is a display label and is not
unique.

A chat message is credited to the leaf MLS authenticated. The `sender`
the room wrote beside it is a routing hint, and a disagreement is
flagged on the timeline item. `apply-entry.ts` turns the leaf index
into an identity when the message is decrypted, against the tree it was
processed under: `processEntry` returns that tree, which for a
past-epoch message is the one kept for that epoch. A leaf blanked by a
Remove is reused by the next Add, so resolving at render time, or
against the current tree, names the wrong person.

The list keeps every leaf position. A removed member's leaf is blanked
and the survivors keep their original leaf indices, because a leaf
index is what a later Remove proposal names; renumbering would retarget
a removal at the wrong person.

## Approving is serial, and its send order is a rule

`approvals.ts` owns letting someone in, outside both the page and the
view, because its ordering rules are the behavior worth testing in
Node.

Three frames go out per approval, in this order: the commit, the
Welcome, the `approve`. The commit goes first so it is already in the
log when the room stamps the Welcome's cursor at the current high-water
seq; the `approve` goes last so the ledger records only an admission
that happened. The sends are chained with `&&`.

Approvals are committed one at a time, through a promise chain. Two
Adds committed from the same group state are both at the same epoch;
everyone else applies the first and rejects the second, and the second
joiner is welcomed into a group nobody is in. A pending list is walked
with `await` inside the loop. The dispatcher does not await one control
message before handing over the next, so two lists really can overlap.

A re-broadcast pending list still holds a row whose approval is in
flight. The in-flight set, by identity, stops a second Add for a key
package already in the tree; without it the creator is shown a failure
for somebody who was in fact let in.

Only `pre-approved` commits unprompted. `stranger` and
`previously-removed` always wait for a decision, and the view calls out
the second: re-admitting someone you removed is the choice that should
never be automatic.

A request from an identity already in the ratchet tree is answered with
a bare `approve` and no commit. A joiner whose socket drops before its
Welcome arrives still has no group, so its next `hello` re-publishes
the request, and the room, which admitted that identity already, calls
the second ask `pre-approved`. The library refuses an Add for a leaf
that is already there, so committing anyway leaves the creator with a
permanent row and a `ValidationError`, retried on every re-broadcast.
The lone `approve` is what deletes the pending row.

## A commit counts once the room echoes it

`send` returning true means the socket was open, not that the room took
the write; an `mls` write can still be refused (the interval, a full
log). So `approvals.ts` sends a commit through
`ApprovalDeps.submitCommit` (`createPendingCommits` in
`pending-commit.ts`, pure), and sends what follows the commit (the
Welcome and `approve` for an Add, `removed` for a Remove) and writes
`state.group` only once it settles as accepted. A send that returns
false throws rather than advancing the local group: a creator at an
epoch nobody else reached is worse than an approval made twice.

Both kinds go through `commitAndConfirm`, which takes a builder so a
retry can rebuild the commit from a group that moved, and so does a new
kind of commit. Accepted is this client's own `entry` echoed with the
same payload; refused is an `error` carrying the commit's `ref`.
`connection.ts` feeds every live entry, every entry of a replayed `log`
page and every `error` to `observeCommit` at dispatch time, not from
the entry queue: the approval waits inside the group lock, and the
queue cannot apply anything until that lock is free, so an echo routed
through the queue would never arrive. At most one commit is pending;
`submit` throws on a second.

Every answer the room can give an `mls` write settles the pending
commit, or the creator holds the group lock until the socket happens to
drop. Two answers carry no `ref` and are handled on the client:
`no-room` refuses whatever is pending (it is forwarded to
`observeCommit` too), and a frame the room would refuse before parsing
it (over `MAX_WIRE_MESSAGE_LENGTH`, or failing `isClientMessage`) is
refused by `submit` and never sent. A new room refusal for `mls` writes
either carries the write's `ref` or gets the same treatment.

A Welcome that does not get out after an accepted Add is held in
`approvals.ts` and sent before anything else is committed. The room
stamps a Welcome's cursor at the log's end when the Welcome arrives, so
one sent after a later commit has its joiner skip that commit.

A dropped socket leaves the commit pending, and the replay on the next
socket settles it. `connection.ts` reports every `onOpen` as
`reconnected` (a new socket orphans the old one's answer, whatever
`isReconnect` says) and every `log` page with `more` false as
`replay-end`, after that page's entries. Only a `replay-end` after a
`reconnected` settles the commit as `lost`; on a live socket, a paged
replay still running when the commit went out ends without it and
proves nothing. The room skips the page after `hello` when it is empty,
so that page may never come: `room-state` (sent from `hello` once the
socket is attached) is where the client asks for a `replay` itself,
when `commitAwaitsReplay` says one is owed. A `replay` sent before that
races `hello`'s async proof and is refused.

### Testing approvals

`test/example-realistic-demo/approvals.ts` simulates the room inside
its fake `send`: the production `classifyMlsWrite` against a clock the
test moves, a log, the echo or the `error`, and Welcomes joined by real
`mls-actions` states that catch up from that log. `ApprovalDeps.wait`
is how the retry's interval passes on that clock rather than a timer. A
new refusal path is tested there. Each `mls` write after the first
lands inside the interval unless the test advances `room.now`, so a
test counting frames after an earlier commit sees a refused first try
unless it lets the interval pass. Compare `ClientState`s with
`t.ok(a === b)`: a failing tapzero `t.equal` on one crashes the run on
a BigInt.

## Nothing binds the two halves of a join request

A `join-request` carries `identity` and `keyPackage` as separate
fields. The room checks `identity` against the one the socket proved
and stores `keyPackage` verbatim, as an opaque string. The creator is
the only party that decodes one, so the creator is the only party that
can check they agree: `keyPackageBelongsTo` in `mls-actions.ts`.
Committing a request whose halves disagree adds a leaf nobody who asked
can open, addresses the Welcome to somebody who cannot read it, and has
the room record the claimant as admitted, which is what `mayWriteLog`
reads to let an identity write to the log.

The check is applied in three places on purpose:

- `approvals.commit` throws, because it is the only path that commits.
- `onPending` skips the request *silently*, because that list is
  re-broadcast and a refusal written to `state.status` there would be
  rewritten on every broadcast.
- `requestItem` disables Approve and renders a `.mismatch-warning`,
  because a control nobody can use needs a reason beside it.

Any new field a socket sends alongside another gets the same question:
who binds these two?
