# example-realistic-demo

The realistic demo: one MLS client per browser profile (`client/`),
talking over a WebSocket to a Durable Object room in a Cloudflare
Worker (`index.ts`, `room-logic.ts`, `protocol.ts`). The room stores
and forwards payloads it cannot read and never parses a commit; every
MLS decision is the client's.

## Where a decision belongs

A rule that touches no storage, no globals and no network is a pure
function, unit tested in Node from `test/example-realistic-demo/`
(registered in `test/unit.ts`). The I/O around it stays thin.

- Worker: rules in `room-logic.ts`; storage and sockets in `index.ts`,
  which applies each rule through a small `requireX` helper.
- Client: ordering and routing rules in pure modules
  (`delivery-cursor.ts`, `entry-queue.ts`, `pending-commit.ts`,
  `routing.ts`, `timeline.ts`: no DOM, no `WebSocket`, no signals);
  the socket in `delivery-client.ts`; inbound dispatch only in
  `connection.ts`; every MLS library call in `mls-actions.ts`.
- Views: a hook-free presentational half beside a stateful half;
  `client/index.ts` is wiring only.

Anything that needs a browser to run belongs on the I/O side of that
line, or it stops being testable.

## Commands

```sh
npm run start:realistic   # Worker (:8787) and Vite (:1234) together
npm run worker:realistic  # the Worker alone (wrangler dev)
npm run dev:realistic     # the client from source, proxying /api
npm run build:realistic   # the client into public/, served by wrangler
npm run types:realistic   # regenerate worker-configuration.d.ts
npm run test:unit         # includes this demo's Node suite
node example-realistic-demo/scripts/probe.mjs   # the room, on :8787
```

The root config typechecks `client/`; this directory's `tsconfig.json`
names only the Worker's four files, so it checks nothing of a client
change. Run both:

```sh
npm run typecheck
npx tsc -p example-realistic-demo/tsconfig.json --noEmit
```

## Rules for every change here

- A change to `index.ts` gets a probe check: the Durable Object and its
  sockets have no unit coverage, and the probe is their only check.
- A change to how the client renders is loaded once in a browser; the
  CSP, the web components and live regions fail nowhere else.
- After a `wrangler.jsonc` edit, run `npm run types:realistic` and
  commit `worker-configuration.d.ts`, or the new binding does not exist
  to the Worker typecheck.
- Before changing a constant or a signed format in `room-logic.ts` or
  `protocol.ts`, grep `scripts/probe.mjs` and `wrangler.jsonc` for it;
  the probe cannot import TypeScript and keeps copies.
- Guard order is behavior, in a Worker handler and in the client's
  `view` computed alike; place a new guard by the reason given for the
  existing order (`room.md`, `views.md`).

## Topic docs

Each file under `docs/agents/realistic-demo/` keeps one area's rules,
reasons and caveats together. Open the matching file before making
the change.

- `room.md` -- the Durable Object: guard order, the expiry tombstone,
  proven sockets, the ledger, join-request and log-write limits, the
  echo to the sender, the paged replay, the room registry, the upgrade
  limiter. Open it before changing a handler or rule in `index.ts` or
  `room-logic.ts`, or adding a table, a broadcast, a `require*` guard
  or a `SocketState` field.
- `wire.md` -- `protocol.ts`: error reasons, string bounds, the frame
  wall, the signed identity proof. Open it before adding an error
  reason, a message type or a field, or changing a bound.
- `client-pipeline.md` -- inbound entries: the `connection.ts`
  dispatcher, `introduce`, the entry queue, what `applyEntry` turns
  away, malformed entries against real desyncs, matching this client's
  own messages, connection status. Open it before touching
  `connection.ts`, `delivery-client.ts`, `entry-queue.ts` or
  `apply-entry.ts`, or adding a connection state or a status notice.
- `commits.md` -- the outbound side: `mls-actions.ts`, PrivateMessage
  commits, the group lock, membership from the tree, approvals and
  their send order, commits confirmed by the echo, binding a join
  request's two halves. Open it before adding a commit path or any
  module that writes `state.group`, or changing approvals, the member
  list or how a message is credited.
- `views.md` -- the `view` computed, routing, hook-free halves, copy as
  a claim, `data-` marks, live regions, the web-component controls and
  their DOM rewrites. Open it before adding a screen or view, writing
  copy, styling, or selecting a form control from a test or harness.
- `persistence.md` -- the session record, what a restore derives, why
  restored history is empty, timeline placeholders. Open it before
  changing `session.ts` or `timeline.ts`, storing a new field, or
  writing a check that reloads.
- `testing.md` -- the three test layers, the Node fakes, probe-check
  rules, the browser harnesses, the coverage map, which origin to run.
  Open it before writing a test, a probe check or a harness here.
- `serving.md` -- the Worker's single `fetch` exit, security headers,
  the CSP. Open it before adding an HTTP reply, changing the `assets`
  block, or adding an inline script or `style=` attribute.
