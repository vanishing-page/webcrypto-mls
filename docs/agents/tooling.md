# Checks, build, typecheck, and dependencies

Read before adding or changing a structural check, a build or
packaging script, a tsconfig, a dependency, or a `.gitignore` pattern,
or before acting on `npm audit`.

## Structural checks

`npm run test:checks` chains the structural gates, `test:node` runs it
first, and CI runs it as its own `checks` job. Add a new gate to that
npm script, not to `test:node`, or CI will not run it. Each script's
header says what it enforces. One of them constrains edits elsewhere:

- `scripts/check-readme-attachments.mjs` requires every code block in
  the README's "Encrypted attachments" section to be a verbatim excerpt
  of `example/attachment-end-to-end.ts`. Editing that example means
  re-copying the affected block into the README.

A gate that reads a document goes in the same change that deletes the
document.

## Local-only checks

`npm run check:style` (`scripts/check-house-style.mjs`) enforces 80
columns and no em dash or arrow over the branch's own work. It diffs
against the base branch with full history, and CI checks out shallow,
so it stays local. The character rule covers every line of every
changed file; the length rule covers the files in `WHOLE_FILE` end to
end and only added lines elsewhere. Its exemptions are for lines that
*cannot* wrap (URLs, a bare long path, a markdown table row, a fenced
code block, the generated table of contents), each argued in the
header; add to that list only with the same kind of argument.

`npm run check:package` (`scripts/check-package-consumer.mjs`) consumes
the built `dist/` by package name from CommonJS and ESM, so it needs
`npm run build` first; CI runs it in the `build` job. It is the only
test that sees a defect existing only in `dist/`. Its `ROOT_EXPORTS`
list pins the error classes and byte helpers the root must export: a
new `MlsError` subclass goes in `src/index.ts` and that list together.

## The CommonJS build

esbuild renames CommonJS outputs to `.cjs` but leaves relative
`require`s pointing at `.js`, the ESM build, so
`scripts/cjs-specifiers.mjs` is chained after each `build-cjs*` step.
`scripts/cts.mjs` writes a `.d.cts` beside every `.d.ts` with relative
specifiers rewritten to `.cjs`. A clean `tsc` run does not prove that
rewrite happened (under `NodeNext` a CommonJS declaration may import an
ESM one without error), so the consumer check fails on any
`dist/**/*.d.ts` in the CommonJS program's `--listFiles`.

## Typecheck configurations

- Root `tsconfig.json`: `src`, `test`, `example`, `example-shared`,
  `example-realistic-demo/client`. It narrows `types` to vite's so a
  node import in `src/` or `test/` is a type error.
- `tsconfig.scripts.json`: `scripts`, with node's `types`. It sets
  `declarationDir` to `null` beside `declaration: false`, the only
  combination tsc accepts when extending the root.
- `example-realistic-demo/tsconfig.json`: the Worker's explicit
  four-file `include`, against Cloudflare globals rather than the DOM.
  CI does not run it yet.
- `interop/mls-client/tsconfig.json`: the interop adapter, against
  the built `dist/` through its own `node_modules`, so it needs
  `npm run build` and `npm ci --prefix interop/mls-client` first.

`npm run typecheck` is the only check that reads `test/` and
`scripts/`: `tsconfig.build.json` excludes them and esbuild only strips
types. Use `--listFiles false` or grep for `error TS` with a bare
`tsc -p`, which prints its whole file list. Leave
`--declaration false` off every invocation: it conflicts with
`declarationDir` and emits two TS5069 errors.

The root config maps the package's own name onto the source
(`@vanishing.page/webcrypto-mls` to `src/index.ts`, `/*` to
`src/*.ts`) so an example imports itself the way a consumer does and
still typechecks against `src/`. tsc and esbuild read `paths`; Vite
does not, so a file using the subpath form stays out of the demo's
import graph.

## Dependencies

`package-lock.json` is committed and CI installs with `npm ci`, so a
dependency change lands with its regenerated lockfile (`npm install`,
or `npm install --package-lock-only`; never hand-edit it). Every
dependency is a dev dependency except the runtime set (`@hpke/*`,
`@noble/*`). The `build` job runs
`npm audit --omit=dev --audit-level=high`, which must stay at 0: a
finding there is a release blocker. `.github/workflows/auto-dependabot.yml`
runs `npm install` deliberately, to resolve newer versions.

`interop/mls-client/` has its own `package.json` and lockfile, so its
gRPC dependencies stay out of the root lockfile and the root audit;
change them from that directory.

Plain `npm audit` is not clean and CI does not run it. The known
baseline is two chains that cannot move without replacing a tool:

- `markdown-toc` (the `npm run toc` tool, run by hand on the README)
  pins `gray-matter` 2, which pins a vulnerable `toml`.
- `wrangler` pins `miniflare`, which pins `undici` exactly. This chain
  clears when a `wrangler` within the `package.json` range ships a
  `miniflare` with a fixed `undici`; `npm update wrangler --dry-run`
  shows whether one exists, and taking it is its own lockfile change.

`npm audit fix` misreports both: its "fix" for the first chain is a
downgrade (one proposal pulled in `remarkable` 1.7.3, whose `argparse`
0.1 brings a critical `underscore.string`), and `--force` once offered
a `wrangler` outside the requested range. Read
`npm audit fix --dry-run` first and never pass `--force`. Clear
tooling findings with `npm update <name>` for each package the report
marks fixable, then diff the lockfile to confirm nothing was
downgraded and no `@hpke/*` or `@noble/*` version moved, and check it
installs under `npm ci`.

## Ignored secret files

The secret-file patterns in `.gitignore` (the env-file glob with its
`.env.example` negation, `.dev.vars*`, the key-material globs) were
once lost in a squash merge; verify them with `git check-ignore`.
`git ls-files -ci --exclude-standard` already lists `PROMPT.md` and
`ralph_claude.sh`, tracked despite older patterns. Compare against
that list when checking that a new pattern matches no tracked file.
