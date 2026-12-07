# Testing the realistic demo

Three layers check different halves, and none substitutes for another:

- The Node suite, `test/example-realistic-demo/`, imported from
  `test/unit.ts`: every pure module, plus `state.ts`, `mls-actions.ts`
  and `delivery-client.ts`.
- `example-realistic-demo/scripts/probe.mjs`: the Worker over raw
  sockets with opaque payloads and no browser. It is the room's only
  verification.
- Four Playwright harnesses in the same directory, driving the pages.

The hidden `scripts/.us023-mutate.mjs` verifies nothing on its own: it
is the mutation harness that proves a probe check load bearing.

Which acceptance criterion is covered by which test, probe check or
browser check is written down once, in
`docs/implementation-plans/2026-07-27-realistic-demo/ac-coverage.md`,
including the three not fully covered and why. Check it before assuming
something is tested, and add a row when you add a criterion or a check.
`docs/test-plans/2026-07-28-realistic-demo.md` is the standing record
of what no harness reaches: the alarm handler, a real clipboard paste,
the deployed origin, and the wording of the page's disclosures.

## The Node suite

`state.ts` imports `@preact/signals`, which bundles and runs under
`--platform=node` without a DOM, so a derived-view test needs no
browser. Views are tested as plain functions (`views.md`).

`delivery-client.ts` is the I/O side and is still unit tested: Node
gets a fake `WebSocket` constructor and a fake `location` on
`globalThis`, in the same shape as `installFakeIndexedDB`.

- The fake's `close()` fires its close event from a microtask.
  `connect()` closes the previous socket before it adopts the new one,
  so a synchronous close runs the old socket's listener while that
  socket is still current: the retirement check cannot see it, a
  deliberate replacement reads as a dropped connection, and the test
  passes against code that reconnect-loops in a real browser.
- The reconnect backoff runs on the real clock. Poll for the outcome
  against a deadline derived from `RECONNECT_BASE_MS`, and return the
  predicate rather than throwing, so a reconnect that never arrives
  fails an assertion instead of passing as a timeout.
- Close the client in a `finally` in every test: a leaked keepalive
  interval or reconnect timer keeps the bundled suite's process alive
  past its last assertion.

A value the test itself asserts is present is read through a ternary
guard, not a `!`. `decoded![0]` throws when the assertion above it has
just failed, and the throw aborts the rest of the file rather than
failing one assertion; this once masked a mutation.

`approvals.ts` has its own simulated room; see `commits.md`, "Testing
approvals".

## The probe

```sh
npm run build:realistic
npm run worker:realistic        # wrangler, :8787
node example-realistic-demo/scripts/probe.mjs [origin]
```

Build first: the last check fetches the page, which wrangler serves
from the gitignored `example-realistic-demo/public/`, so on a fresh
tree that check fails for a reason unrelated to the room.

- Assert both polarities of a rule: who is refused, and who still gets
  through. A refusal-only check passes against a gate that refuses
  everyone.
- Assert the refusal's effect, not only its reply: "no entry reached a
  peer" and "no error came back" are different failures.
- After `ws.close()`, `await waitForClose(ws)`. A closing socket still
  appears in `getWebSockets()`, so a later check's Welcome or roster
  can be answered by the previous check's corpse.
- Every name is a real Ed25519 key from the `I` table, and `hello`,
  `create` and `joinRequest` sign over the socket's own challenge. A
  check that needs an unproven socket sends the frame by hand, as
  checks 18 and 29 do.
- A check that writes `mls` twice from one socket paces its writes
  through `sendPaced`, or it fails as `rate-limited`.

## The browser harnesses

These need `npm run dev:realistic` as well as the Worker.

- `verify-phase7.mjs`: the join choreography end to end -- join,
  approve, welcome, membership, liveness, removal, replay.
- `verify-phase8-chat.mjs`: Phase 8 Task 6 steps 2, 3 and most of 7.
- `verify-phase8-gone.mjs`: steps 9 and 10.
- `verify-phase8-e2e.mjs`: steps 4, 5, 6, 7.5 and 8.

Before writing another, read the headers: each says what it declines to
check and which script has it. Read `verify-phase7.mjs` first whatever
you are extending; how it drops a socket, and why it filters sockets by
URL, are load bearing and explained only there. Each client is its own
`chromium.launchPersistentContext` directory, because a second tab of
one browser shares the database and every persistence check would pass
for the wrong reason. Selectors for the form controls target inner
elements (`views.md`, "The controls are web components that rewrite
themselves").

## Two origins to run the pages on

`npm run dev:realistic` (Vite, :1234) proxies `/api` to
`npm run worker:realistic` (wrangler, :8787) and is what the harnesses
default to. It puts an HMR WebSocket on the page, which any
socket-level check filters out by URL, and it serves the client from
source rather than from the Worker.

The other way is `npm run build:realistic`, then
`npm run worker:realistic` alone, browsing :8787. Wrangler serves the
build itself, so the page and the room socket share one origin and the
SPA fallback under test is the Worker's own `not_found_handling`. Use
this for anything about origins, routing, headers or the
unmatched-path fallback, and for hand testing, which is what the test
plan above prescribes.
