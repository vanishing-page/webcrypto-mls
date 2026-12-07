# The wire contract (`protocol.ts`)

The message types, narrowing predicates and bounds shared by the
Worker and the client, in `example-realistic-demo/protocol.ts`.

## Adding an error reason

Three edits, and a missing one fails silently:

1. `ErrorReason` in `protocol.ts`.
2. The `ERROR_REASONS` array just below it; the narrowing predicate
   reads the array, not the type.
3. A case in `test/example-realistic-demo/protocol.ts` for both
   `isErrorReason` and `isRoomMessage`.

A new refusal of an `mls` write also carries the write's `ref` (see
`room.md`, "Log writes are volume-limited too"), or the client settles
it by hand (see `commits.md`, "A commit counts once the room echoes
it").

## Adding a wire field that carries a string

Every string on this socket is length-bounded, and the bound lives with
the narrowing predicate in `protocol.ts`, not in the handler. Use
`isIdentity` for a signature public key and `isPayload` for base64 the
room forwards without decoding. Reach for the raw `isStr` only for a
field neither describes, and then give it its own exported `MAX_*`
constant. A field added with a bare `isStr` is unbounded, and nothing
fails to warn you.

The frame wall in `index.ts` (`MAX_WIRE_MESSAGE_LENGTH`, checked before
`JSON.parse`) stays above `MAX_PAYLOAD_LENGTH`, or a legal
maximum-size payload can never fit inside a legal frame.

A join request's key package is bounded twice on purpose: loosely in
`protocol.ts` and tightly by `MAX_KEY_PACKAGE_LENGTH` in
`room-logic.ts`. Tightening the structural bound to match would turn
`key-package-too-large` into a bare `bad-message` and break probe check
24.

A field a socket sends beside another is checked for whether anything
binds the two; see `commits.md`, "Nothing binds the two halves of a
join request".

## The signed identity proof

The bytes `create` and `hello` sign are `identityProofMessage` in
`protocol.ts`, shared by both sides. `scripts/probe.mjs` cannot import
TypeScript and carries a copy; change the two together.
