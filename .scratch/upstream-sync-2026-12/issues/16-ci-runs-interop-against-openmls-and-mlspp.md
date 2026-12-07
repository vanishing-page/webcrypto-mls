# 16: CI runs interop against OpenMLS and MLS++

**What to build:** spec story 16, in CI. Add a job to the existing
workflow that runs ticket 14's runner on Ubuntu as a two-way matrix
(OpenMLS, MLS++). It runs after `npm run build`.

- Adopt upstream's MLS++ build files (the CMake wrapper and patch) and
  pinned MLS++ revision, with attribution, and extend the runner
  script to build and start MLS++.
- Cache the reference binaries by pinned revision and build files, as
  upstream does.
- Upload results only on failure.
- Run the adapter's tsconfig typecheck in CI beside the existing
  typecheck step, and add it to AGENTS.md's Commands section and to
  its "all typechecks exit 0" line.
- MLS++ may fail cases that OpenMLS passes. Each one goes on the
  known-failures list with its reason, scoped to MLS++ if the file
  format allows it, so the list stays exact per implementation.

The job cannot be run end to end on a developer Mac. The acceptance
criteria below can all be checked locally. The first CI run after
merge is the real check.

**Blocked by:** 14

**Touches:** `.github/workflows/nodejs.yml` (new job), the runner
script and build files under `interop/mls-client/`, the known-failures
file, `AGENTS.md` (Commands and typecheck lines)

**Status:** done

- [x] The workflow file parses (`actionlint` or an equivalent YAML and
      schema check passes), and the new job declares the two-way
      matrix, the cache keyed on pinned revisions and build files, the
      build step before the run, and an upload step conditioned on
      failure.
- [x] The runner script, invoked with the MLS++ target on this
      machine, builds MLS++ at its pinned revision and completes a run
      that exits 0 against the known-failures list.
- [x] The OpenMLS target still exits 0 locally.
- [x] The adapter typecheck step uses the same command that AGENTS.md
      lists.
