# The room (Worker)

The Durable Object room in `example-realistic-demo/index.ts` and its
pure rules in `room-logic.ts`. The wire contract (`protocol.ts`) is in
`wire.md`; the `fetch` exit and its headers are in `serving.md`. The
Worker's `DurableObject` and server-side `WebSocket` code have no unit
coverage by design: a change to `index.ts` needs a probe check (see
`testing.md`).

## Rules as pure functions, refusals as `requireX`

A new authorization or ordering rule is a pure function in
`room-logic.ts`, applied by a small `requireX` helper in `index.ts`
that sends the refusal. `mayWriteLog` and `requireMember` are the
shape.

Guard order inside a handler is behavior. `requireRoom` runs before
`requireMember`, because an expired room's ledger is empty and the
reverse order would tell a member they are not one.

## Expiry leaves a tombstone

An expired room is a different state from an id that never held one.
The alarm deletes every row of group data and writes a one-row
`tombstone`, and `create` asks `mayCreateRoom` with the state
`roomState()` reads (`absent`, `live`, `tombstoned`). Every other read
goes through `readMeta()` and sees no room either way, so `hello` and
the GET probe answer `no-room` and 404 identically.

A new table of group data is emptied by the alarm. A new table that
outlives expiry holds no group data.

## A socket is attached only once it proves an identity

The room challenges every socket as soon as it accepts it, and `create`
and `hello` carry a signature over that challenge, checked by
`verifyIdentityProof` (the client half is in `client-pipeline.md`).
`SocketState.proven` is written by `attach`, which runs only after
`requireProof`, and `readAttachment` returns null for an attachment
without it. So "attached" and "proven" are one fact, and every handler
that reads `identity` through `readAttachment` sees a signed one. A
missing proof is refused like a bad one.

Anything that sends to more than one socket skips a peer
`readAttachment` reads as null, as `onMls` and `broadcastRoster` do; a
new broadcast takes the same line, or an unproven socket hears the
room. Socket replacement is `mayReplaceSocket`: only a proof of the
same identity replaces a live socket, whoever it belongs to.

The room learns its own id from the socket URL in `Room.fetch` and
keeps it in the attachment's `handshake` beside the challenge, because
a Durable Object has no other way to know the name it was reached by.
Before `hello`, `handshake` is the whole attachment, so
`readAttachment` reads the socket as unattached and `readHandshake`
reads it raw.

`attach` rewrites the attachment, so it carries forward every field
that has to survive a rewrite: `handshake` and the two per-socket
throttles, `lastJoinRequestAt` and `lastMlsAt`. Without that, `hello`
clears a throttle and one `hello` per request is the reset. A future
field with that property gets the same treatment.

## The ledger

Two rows per identity at most, `admitted` and `removed`, keyed
together. It reads like history but is consumed as current status:
approving an identity deletes its `removed` row. Anything that
subtracts removed from admitted -- the roster's `known` set,
`mayWriteLog` -- depends on that delete, so a code path that adds a
status clears its opposite in the same write, or the undo case breaks
silently.

## A join request is the one write a stranger can cause

`onJoinRequest` asks only that the room exist and that the socket
proved, at `hello`, the identity it is asking for: the join flow is
open to any key, just not to a claim. That makes it the one handler
whose limits are about volume rather than authority. They live in
`classifyJoinRequest`: a size ceiling on the key package, a cap on
distinct pending identities, and a per-socket interval. A refusal
writes nothing, the throttle included, so a refused request can never
be the storage growth the limits exist to stop.

The throttle is socket-scoped and rides `SocketState`, not a table.
Identities are free to mint, so a per-identity limit throttles nobody;
opening a socket is the cost a flooder actually pays.

The cap counts rows, not requests: `pending` is keyed by identity, so a
repeat request from an identity already queued replaces its own row and
is allowed through a full queue. Probe checks 24 and 25 prove the
Worker consults the rule; the cap itself is proved in Node.

The room stores `keyPackage` verbatim and cannot check it against
`identity`; the creator does (`commits.md`, "Nothing binds the two
halves of a join request").

## Log writes are volume-limited too

`onMls` applies `classifyMlsWrite` last, through `requireLogRoom`,
after the membership guard and the commit-kind guard (`mayWriteKind`,
see `client-pipeline.md`). Same shape as the join request: a
per-socket interval on `lastMlsAt`, and room caps on log rows and
payload characters read from storage with a `COUNT`/`SUM` over `log`
rather than a counter. A refusal writes nothing, the throttle
included.

An `mls` write may carry an optional `ref` (bounded by
`MAX_REF_LENGTH`), and every `error` that refuses it carries the same
`ref` back -- the only way a client can tell which of its writes was
refused. So every `require*` guard `onMls` calls takes the `ref` and
puts it on its refusal, and a new guard there does too. `ref` never
reaches `entryFromMls`, so it is neither stored nor broadcast;
acceptance is still the echoed entry, matched by payload.

`MLS_WRITE_INTERVAL_MS` is short because the creator commits back to
back while approving a pending list and each refusal is a wait; an
approval retries a `rate-limited` commit after the interval
(`commits.md`). `scripts/probe.mjs` carries a copy of the constant;
change the two together.

## The room echoes every entry to its sender

`onMls` broadcasts to every socket, the sender's included, as a
consequence of the cursor rule. A cursor advances by exactly one and
never skips a gap, so a client never told the `seq` of its own write is
stuck below it for good: the next entry from anybody else reads as a
gap, which stops the queue for a `commit` and is dropped for an
`application`. Withholding the sender's copy wedges every client that
writes. Probe check 6 fails if the `if (peer === ws) continue` it
replaced comes back. The room hands back the stored payload byte for
byte (probe check 5), which is what the client's own-message match
relies on (`client-pipeline.md`).

## The replay is paged

The room sends one `log` page per request, chosen by `replayPage`
against `REPLAY_PAGE_BUDGET`, and sets `more` when entries remain. The
client's `log` case answers with `replay` from the last seq on the
page, not from the cursor, which the queue may not have reached yet.
`onHello` sends the first page, so the post-`welcome-you` replay is
paged by the same path, and skips that page when it is empty.

Every handler sends the tail one page at a time: past 1 MiB, `send`
fails on an open socket and the client believes it is caught up. The
budget is copied into `scripts/probe.mjs` check 37; change the two
together.

## The room registry

`RoomRegistry` in `index.ts` is one Durable Object (named `rooms`)
listing each id as `live` or `expired`. `route` reads it before a GET
names a room, and `roomInfoDecision` turns the listing into an answer,
so a GET for an unused id is 404 without instantiating anything. It is
a Durable Object and not Workers KV because it has to be
read-after-write consistent: KV can serve a cached miss for up to a
minute, and an invitee opening a link seconds after creation would be
told the room is gone.

`onCreate` lists the id *before* writing `meta` and before sending
`created`, so a live room is always listed. The alarm marks it expired
last, after the tombstone, so a failed registry call retries the whole
idempotent alarm. A room object is not told its own name, so
`onCreate` stores it in the `name` table for the alarm to read before
`deleteAll`. The room's tombstone, not the registry, is the authority
on `create`. A room created before the registry existed is unlisted and
reads as 404 until it expires.

## Socket upgrade limit

Socket upgrades are limited per `CF-Connecting-IP` by the
`UPGRADE_LIMITER` rate-limiting binding, before the room is named. Its
numbers live in `wrangler.jsonc` and are copied as `UPGRADE_LIMIT` and
`UPGRADE_PERIOD_SECONDS` in `room-logic.ts`, where a Node test holds
them against `reconnectDelay`; change them together. Local
`wrangler dev` passes a client-supplied `CF-Connecting-IP` through, so
probe check 35 spends a made-up address and leaves every other check's
budget alone: a probe that exhausted `127.0.0.1` would fail whatever
runs after it for a minute.
