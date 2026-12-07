# 14: The interop runner works locally against OpenMLS

**What to build:** spec stories 16 and 17, first half. Nothing tests
this package against another MLS implementation: every scenario test
runs it against itself, so a defect both copies share stays invisible.
This ticket stands up the MLS working group's interop test runner with
this package on one side and OpenMLS on the other, runnable on a
developer machine. The adapter covers the core of
`mls_client.proto`: create group, key packages, Add / Update / Remove
proposals, commit, Welcome join, protect / unprotect and state
inspection. Ticket 15 adds the rest.

- **Adapter.** A gRPC server implementing `mls_client.proto`, written
  against this package's public API and consuming the built `dist/`
  by package name, so it tests what ships. Upstream's adapter calls
  ts-mls 2.x internals and a different API shape; use its state store
  and conversions as a reference for structure only.
- **Harness.** Adopt upstream's runner script, scenario configs,
  pinned revisions (the test runner, OpenMLS 0.8.0) and OpenMLS build
  files (the lockfile), with attribution under ts-mls's license. Run
  both handshake modes and every actor assignment, starting from
  ciphersuites 1, 2 and 3.
- **Packaging.** Under the existing `interop/` directory beside
  `seal-cli/`, with its own `package.json`, committed
  `package-lock.json` and `tsconfig`, so the gRPC dependencies never
  enter the root dependency set or its `npm audit` baseline. Install
  it with `npm ci`, not pnpm. The existing `test:interop` script keeps
  its meaning; the new run gets its own npm script name.
- **Known failures.** One committed file lists the cases this package
  is expected to fail, each with a reason that points at a spec item,
  a deliberate difference or ticket 15 (for RPCs not yet
  implemented). The run fails on any failure not listed and on any
  listed case that now passes.

No unit tests of the adapter: the runner exercises it end to end.

**Blocked by:** None (can start immediately)

**Touches:** new `interop/mls-client/` (adapter, `package.json`,
`package-lock.json`, `tsconfig.json`, runner script, configs,
known-failures file, attribution notice), root `package.json` (one new
script), `.gitignore` for build outputs and cloned reference sources;
read `docs/agents/tooling.md` first

**Status:** done

- [x] After `npm run build`, the new npm script builds OpenMLS's
      reference client at its pinned revision, starts the adapter, and
      runs the working group's runner against both.
- [x] The run exits 0 when every case not on the known-failures list
      passes and every listed case fails.
- [x] Removing an entry for a still-failing case makes the run exit
      non-zero, and so does adding an entry for a passing case.
- [x] A run in which no case pairs this package with OpenMLS exits
      non-zero, as does a run in which a server never becomes ready.
- [x] The adapter's tsconfig typechecks with no errors.
- [x] The root `npm audit --omit=dev` stays at 0, and no gRPC package
      appears in the root `package-lock.json`.
