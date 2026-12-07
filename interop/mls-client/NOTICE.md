# Notice

Parts of this directory are adopted from ts-mls
(https://github.com/LukaJCB/ts-mls), commit `eff835d`, its `interop/`
directory. ts-mls is Copyright (c) Luka Jacobowitz and licensed under
the MIT License; the full notice is `LICENSE_MIT` at the repository
root.

Adopted verbatim:

- `configs/ci.json` and `configs/extended.json`, the scenario configs.
- `openmls.Cargo.lock`, the lockfile OpenMLS's interop client is built
  with.
- `mlspp/CMakeLists.txt` and `mlspp/branch-tree.patch`, the CMake
  wrapper and client patch MLS++'s interop client is built with.

Adapted:

- `src/run.ts`, from `interop/src/run.ts`: the server launch, readiness
  probe, actor-assignment check and reference selection. The
  known-failures comparison and the builds are new; ts-mls builds in
  CI.
- `src/pins.ts`, the pinned revisions of the MLS working group runner,
  OpenMLS 0.8.0 and MLS++, from ts-mls's `.github/workflows/ci.yml`.
- The `mls-interop` job in `.github/workflows/nodejs.yml`, from
  ts-mls's `test-interop` job: the two-way matrix, the binary cache and
  its key, and the MLS++ build and runtime packages.
- `src/server.ts`, `src/state.ts` and `src/service.ts` follow the
  structure of their namesakes, rewritten against this package's API.

`configs/branch.json` and `configs/reinit.json` are the MLS working
group's scenario configs, copied verbatim from
https://github.com/mlswg/mls-implementations at the runner revision
pinned in `src/pins.ts`, `cfd4502`, directory `interop/configs/`.

`proto/mls_client.proto` is the MLS working group's interop protocol,
copied from https://github.com/mlswg/mls-implementations at the runner
revision pinned in `src/pins.ts`, `cfd4502`.
