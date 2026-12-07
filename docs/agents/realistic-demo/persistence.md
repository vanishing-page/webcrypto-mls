# Persistence and restore

The realistic demo's opt-in session record: `client/session.ts`,
`client/timeline.ts`, and the shared store in
`example-shared/persistence-storage.ts` (read
`example-shared/AGENTS.md` before editing that one; both demos use
it).

## A preference plus an effect

`session.ts` decides *when* a record is written; the record's shape and
its pure helpers are `createSessionStore` in
`example-shared/persistence-storage.ts`. Turning the toggle on writes
whatever exists at that moment, including nothing at all. The control
is offered before there is a user, so "no user yet" is a normal state
that records the preference and writes as soon as there is something
to write.

`watch()` keeps the record current, and it is an `effect`, so what it
re-saves on is exactly the set of signals `sessionInputFrom` reads.
Read them all before any early return; a field read only behind a
guard stops triggering a re-save. That also makes the explicit save
inside `setPersist(true)` redundant end to end while `watch()` runs --
the browser harness cannot distinguish it, and the Node test for
`setPersist` is what covers it.

`createSessionStore` holds one connection and closes it in
`deleteDatabase`. An IndexedDB delete is *blocked*, not failed, while
any connection is open, and a blocked delete resolves nothing, so a
store that opened a connection per operation would have the Delete
control report success and remove nothing until the tab closed. Only a
browser shows this; no Node fake models `blocked`.

## What a restore derives rather than reads

A record holds the `ClientState` and the room-level facts, and nothing
else. Every other signal the page reads is *derived* from those on the
way back in. `state.removed` is the one that bites:
`groupActiveState.kind === 'removedFromGroup'` is in the stored state,
`state.removed` is not, so restoring the group alone brings a removed
client back as a member of a group it is not in, and the first replayed
entry past the removal throws in `processEntry` and reads as a fatal
commit. `restore` derives it, and `restoreSession` opens no socket for
a removed client, since a `hello` would put it back on the roster the
removal took it off. `partitionRestorableRecords` in the member store
treats a non-active record the same way, for the same reason.

`storedRoomIsWanted` takes the whole `Route`, not a room id. As a
`string|null`, the bare origin and an id that cannot name a room arrive
identically, and a mistyped invitation drew the gone view and then had
it replaced, address bar included, by whatever room the browser had a
session for.

## A restored client's history is empty, by design

Persistence stores the cursor but not the log and not the plaintexts,
so a client that reloads resumes above everything it already saw and is
never re-sent it. After a reload the page shows what arrives *next*: no
history, and no placeholder standing in for it, because
`state.entries` never held those entries. The place a client's own
entry is genuinely re-delivered is the room's echo of a live send,
where the plaintext recorded by `chat.ts` is observably what renders. A
check written as "reload and confirm the old messages are still there"
tests something this design does not do.

## Placeholders for what this client cannot read

`client/timeline.ts` renders the log and is pure for the same reason
`delivery-cursor.ts` is. An entry this client cannot read is a counted
placeholder, never an error: forward secrecy means an absent member
cannot read some of what they missed, and `retainKeysForEpochs` is 4,
so this happens to members who were present at the time too. Two rules
there:

- The count of what came before the join is the room's, from
  `countApplicationsAtOrBelow`, because the client is never sent those
  entries.
- An entry the client sent itself renders from the plaintext it
  recorded at send time, so its own past messages are not a wall of
  placeholders on replay.
