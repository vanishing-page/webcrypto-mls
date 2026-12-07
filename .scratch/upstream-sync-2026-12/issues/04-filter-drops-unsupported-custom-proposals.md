# 04: The commit-time filter drops custom proposals no commit could carry

**What to build:** spec story 5. Today, when a peer sends a
by-reference custom proposal that a member does not support, the
member stores it and its commit-time filter keeps it. Every
`createCommit` that member attempts then throws until the application
discards the proposal by hand.

`filterPendingProposals` drops a pending custom proposal when either
of these holds:

- the committer's own configuration does not support its type, or
- some member left after the kept Removes does not list the type in
  its current leaf.

GREASE values never count as listed. Use the same rule ticket 03 added
for the commit check, so the filter and the receivers cannot disagree.
By-value `extraProposals` bypass the filter and still throw, as today.

The spec orders this before ticket 06, which edits the same filter.

**Blocked by:** 03

**Touches:** `src/create-commit.ts` (`filterPendingProposals`), the
rule from ticket 03 in `src/client-state.ts`; tests extend
`test/scenario/commit-filters-pending-proposals.ts` and
`test/validation/pending-proposals.ts`

**Status:** done

- [x] bob holds a by-reference custom proposal that charlie's leaf does
      not list. bob's `createCommit` succeeds without it, and every
      member reaches the next epoch.
- [x] bob holds a by-reference custom proposal of a type bob's own
      configuration does not support. bob's `createCommit` succeeds
      without it.
- [x] bob holds the proposal and also a pending Remove(charlie), the
      only non-supporting member. The proposal is kept, the commit
      carries it, and every remaining member accepts.
- [x] The same unsupported custom proposal passed by value in
      `extraProposals` still makes `createCommit` throw.
- [x] Every loop runs over `testCiphersuites()` with
      `testClientConfig`, `npm run typecheck` is clean, and
      `npm run test:fast` passes.
