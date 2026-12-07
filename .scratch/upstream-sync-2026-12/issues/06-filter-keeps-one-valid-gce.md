# 06: The commit-time filter keeps at most one valid GCE proposal

**What to build:** spec story 6. Today a member holding a pending
GroupContextExtensions proposal can be stopped from committing: every
`createCommit` throws until the application discards it, when the
proposal names an extension some member does not support, requires a
capability some member lacks, or is the second such proposal in the
epoch.

`filterPendingProposals` keeps at most one GroupContextExtensions
proposal: the first pending one in arrival order, and none at all if
`extraProposals` carries one by value. It then drops the kept one if
the commit-time rule would refuse it against the tree that the kept
Removes and Updates leave, that is, if it names an extension some
remaining member does not list, or a required capability some
remaining member lacks. The existing rule that holds Adds and Updates
to the requirement this commit sets then runs against the surviving
proposal, as it does today (`extensionsAfterCommit`).

**Blocked by:** 04 (same filter; the spec orders it after the
custom-proposal filter)

**Touches:** `src/create-commit.ts` (`filterPendingProposals`,
`extensionsAfterCommit`), `src/client-state.ts` (the commit-time
GroupContextExtensions rule and `summarizeLeaves`, to reuse rather
than duplicate); tests extend
`test/scenario/gce-applies-before-add.ts` and
`test/scenario/commit-filters-pending-proposals.ts`

**Status:** done

- [x] A member holding one pending GroupContextExtensions proposal that
      names an extension some member does not support commits
      successfully, the commit carries no GroupContextExtensions
      proposal, and every member reaches the next epoch.
- [x] A member holding two differing pending GroupContextExtensions
      proposals commits successfully carrying the first, and the new
      group context has its extensions.
- [x] A pending proposal requiring a capability that only charlie
      lacks, together with a kept Remove(charlie), is kept, and the
      remaining members reach the new epoch with the new requirement.
- [x] With a GroupContextExtensions proposal in `extraProposals` by
      value, no pending one is carried.
- [x] Every loop runs over `testCiphersuites()` with
      `testClientConfig`, `npm run typecheck` is clean, and
      `npm run test:fast` passes.
