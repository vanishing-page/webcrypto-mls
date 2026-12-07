# 10: Branch and reinit take a leaf patch, and branch takes new extensions

**What to build:** spec story 12 (upstream `56a3234`). `branchGroup`
and `reinitCreateNewGroup` cannot change the member's own leaf, and
`branchGroup` cannot give the new group different extensions.

`ResumptionOptions` gains `leafNodePatch`, for both `branchGroup` and
`reinitCreateNewGroup`, with the same meaning as in
`CreateCommitOptions`. `branchGroup` also takes the new group's
extensions, defaulting to the current group's. A patch that rotates
the signature key does not pass this package's branch continuity check
(leaves are matched by signature key unless the application supplies
`compareLeafNodes`). Say so in the option's documentation; do not
relax the check.

Interop: if `.scratch/upstream-sync-2026-12` ticket 15 has landed, its
known-failures file lists branch-with-new-extensions cases that point
at this ticket. Remove those entries in this change, and the interop
run passes locally against OpenMLS.

**Blocked by:** None (can start immediately)

**Touches:** `src/resumption.ts` (`ResumptionOptions`,
`branchGroup`, `reinitCreateNewGroup`), `src/leaf-node-patch.ts`,
`src/index.ts` if exports change; tests extend
`test/scenario/resumption.ts`, `test/scenario/reinit.ts`,
`test/scenario/leaf-node-patch-commit.ts`; the interop known-failures
file if it exists

**Status:** done

- [x] A branch whose commit patches the brancher's capabilities is
      joined by every member, and the new group's leaf for the brancher
      carries the patch.
- [x] A branch with new extensions is joined by every member, and the
      new group's context carries those extensions.
- [x] A branch with no extensions given carries the current group's
      extensions.
- [x] A reinit whose commit patches the leaf is joined by every member,
      and the new group carries the patch.
- [x] Every loop runs over `testCiphersuites()` with
      `testClientConfig`, `npm run typecheck` is clean, and
      `npm run test:fast` passes.
