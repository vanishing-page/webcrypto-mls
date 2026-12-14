# webcrypto-mls

`src/` is the library, an RFC 9420 MLS implementation. Everything else
in the repository demonstrates or tests it.

## Layout

- `example/` is the feature demo: many MLS clients in one page, driven
  by buttons, showing what each operation does to the tree.
- `example-realistic-demo/` is a Worker and a client: one MLS client
  per browser profile, talking to a Durable Object room over a socket.
  Start from its own `AGENTS.md`.
- `example-shared/` is what both demos import, so an edit there is an
  edit to both: check both callers first. A module moves there once
  the second demo needs it. It has its own `AGENTS.md`.
- `interop/mls-client/` runs this package against OpenMLS and MLS++
  through the working group's interop runner, as its own npm package. It has its
  own `AGENTS.md`.
- `src/attachment/` is the opt-in half of the library: random-access
  encrypted attachments, reached only through the package's `./*`
  subpath export and never from `src/index.ts`. Start from its own
  `AGENTS.md`.

Neither demo is published: `tsconfig.build.json` excludes them, so the
shipped types are `src/` only.

## Demo globals are dev-only

Both demo entry points (`example/index.ts`,
`example-realistic-demo/client/index.ts`) expose `window.state` and
set the `DEBUG` key inside `if (import.meta.env.DEV)`, and anything
new a demo puts in the global scope goes inside that same gate:
`state` holds live group secrets. Gate on `import.meta.env.DEV` alone.
Vite replaces it with a literal `false` in every build, while
`MODE !== 'production'` is true in `npm run build-example`, which runs
`--mode staging` and deploys the live demo.

Verify against the built artifact: after `npm run build-example`,
`grep -o 'window\.state=' public/assets/*.js` finds nothing, and the
same holds for `npm run build:realistic` and
`example-realistic-demo/public/assets/`. Grep with the `=`: the bare
string is in the bundle either way, in the `DevTools` panel's copy.

## Commands

```sh
npm run typecheck                  # root and scripts configs
npx tsc -p example-realistic-demo/tsconfig.json --noEmit   # the Worker
npx tsc -p interop/mls-client/tsconfig.json   # the interop adapter
npm run test:fast                  # representative sample, ~1 minute
npm run test:unit                  # the non-matrix half, ~30 seconds
npm run test:matrix -- shard:1/4   # one shard of the matrix
npm test                           # everything, several minutes
npm run test:browser               # the same suite in headless Chromium
npm run check:style                # 80 columns, no em dash; local only
npm run build && npm run check:package   # the built dist/ as a consumer
npm run build && npm run interop:openmls  # live interop; see below
npm run build && npm run interop:mlspp    # the same against MLS++
```

`npm run interop:openmls` runs the MLS working group's interop runner
against OpenMLS through the adapter in `interop/mls-client/` (start
from its own `AGENTS.md`), and `npm run interop:mlspp` against MLS++.
They need Go and `protoc`, plus Rust for OpenMLS and a C++ toolchain
with gRPC for MLS++, and are not part of `npm test`; CI runs both. The
adapter typecheck needs `npm run build` and
`npm ci --prefix interop/mls-client` first.

One test file:

```sh
npx esbuild test/<file>.ts --bundle --platform=node --format=cjs \
  --loader:.json=json --keep-names --outfile=.tmp.cjs && \
  node .tmp.cjs; rm .tmp.cjs
```

All four typechecks exit 0 today, so any error is yours. esbuild only
strips types and `npm run typecheck` is the only check that reads
`test/` and `scripts/`, so run both the tests and the typecheck.

## Rules for every change

Tests:

- A file under `test/` registers itself as a side effect, so it runs
  only once imported from `test/matrix.ts` (it fans out over
  ciphersuites) or `test/unit.ts` (everything else).
- Loop over `testCiphersuites()` from `test/helpers/suite-filter.ts`;
  CI shards the matrix through it.
- Pass `testClientConfig` (`test/helpers/client-config.ts`) to any test
  that builds or joins a group. `defaultClientConfig` fails closed on
  credentials and dies at the first Add.
- `generateKeyPackage` throws `UsageError` on an extension type its
  capabilities do not list. A test that needs such a KeyPackage builds
  it with `test/helpers/same-signer-key-package.ts` and its `options`.
- Assert on components by calling them and reading the returned vnode;
  rendered HTML text stays unasserted.

Library:

- `InternalError` means a bug in this library; anything a peer can
  trigger by sending a message is a `ValidationError`.
- `fill(0)` only a buffer the current call allocated: states share
  nodes and the caller still holds its input state.
- Tree index arithmetic goes through `src/treemath.ts`.
- A ratchet tree can reach `validateRatchetTree` without the decoder
  (built by the application, or structured-cloned), so validation
  repeats every decoder bound that index arithmetic relies on, before
  that arithmetic runs.
- Write only into tree arrays this call allocated, and never write a
  node after a cached tree hash covers it.
- Read records keyed by a peer-chosen string through `Object.hasOwn`.
- A promise started ahead of the code that awaits it (as
  `validateRatchetTree` starts leaf signature checks) gets a no-op
  `.catch` when created, so one never awaited after an earlier failure
  is not an unhandled rejection. Only the crypto runs ahead: the
  `AuthenticationService` is called one leaf at a time, in leaf order.
- `ResumptionOptions` picks fields from `CreateCommitOptions`, but
  `branchGroup` and `reinitCreateNewGroup` copy them into `createCommit`
  one by one: a field added to the pick needs a line in both calls, or
  it typechecks and is ignored.
- A retention trimmer returns empty for `max <= 0` before its
  `slice(-max)`, since `slice(-0)` keeps everything.

Style and process:

- TypeScript lines stay within 80 columns. Markdown and comments use
  `--` and `->`.
- Frontend state is `@preact/signals`: sequential writes go inside
  `batch()`, component-local state is `useSignal`.
- htm strips whitespace-only text around a newline, so a marker element
  beside a value carries its separating space inside its own text;
  margin and padding do not reach the accessible text.
- A fenced code block inside a bullet is indented to the bullet's text
  column. Run `npm run toc` after adding or renaming a README heading.
- A dependency change lands with its regenerated `package-lock.json`.
  Runtime dependencies are only `@hpke/*` and `@noble/*`, and
  `npm audit --omit=dev` stays at 0.

## Read before editing

These hold the details behind the rules above. Each one is short
enough to read whole when its trigger applies.

- `docs/agents/tree-and-secrets.md`: before writing into a
  ratchet-tree array, adding an epoch transition or a `ClientState`
  field, or wiping, storing or deriving a secret (tree-hash cache write
  sites, `consumed`, pending update keys, `encryptionSecret`, AEAD
  wipes).
- `docs/agents/validation.md`: before adding or changing a check on
  peer input, a join path, a receive path or result branch, a
  signature or KEM provider, or a ciphersuite (the three proposal
  validation passes, credential and GCE rules, decoders, code points).
- `docs/agents/testing.md`: before writing a test, debugging a
  failing, stalled or flaky run, testing a demo component, or forging
  a message for a receive-side check.
- `docs/agents/tooling.md`: before adding a structural check or
  changing a build script, tsconfig, dependency or `.gitignore`
  pattern, or acting on `npm audit`.

## Agent skills

Issues are tracked as local markdown files under `.scratch/` (see
`docs/agents/issue-tracker.md`). Triage uses the default label
vocabulary (`docs/agents/triage-labels.md`). Domain docs use the
single-context layout (`docs/agents/domain.md`).

<!-- redeye:start -->
## Agent skills

### Issue tracker

Issues are tracked as local markdown files under `.scratch/`.
See `docs/agents/issue-tracker.md`.

### Triage labels

Default label vocabulary. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout. See `docs/agents/domain.md`.
<!-- redeye:end -->

