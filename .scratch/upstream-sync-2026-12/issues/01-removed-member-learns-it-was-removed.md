# 01: A removed member learns it was removed

**What to build:** spec story 1 (upstream `3ca8de1`). A member removed
by a commit reaches the `removedFromGroup` state whatever else the
commit does. Today the receiver decides "was I removed" by reading its
own leaf in the tree after the commit's proposals are applied. Adds run
after Removes and fill the leftmost blank leaf, so in a commit that
holds Remove(bob) and Add(dave), dave can land in bob's old leaf. Bob
then fails on the UpdatePath with an error that says nothing about
removal, and keeps acting as a member of the old epoch.

The receiver is removed exactly when the commit's Remove proposals,
whether by value or by reference, name its leaf index. Stop reading the
mutated tree to decide this. Keep the existing order: a commit that is
missing a required UpdatePath is still refused before the removal
outcome, so a removed member still refuses a commit that needed a path.

**Blocked by:** None (can start immediately)

**Touches:** `src/client-state.ts` (the `selfRemoved` computation in
the commit-apply path, near the `mutatedTree[...] === undefined`
read), `src/process-messages.ts` (consumes `selfRemoved`); tests
extend `test/validation/removed-from-group.ts` and
`test/scenario/remove.ts`

**Status:** done

- [x] alice commits Remove(bob) and Add(dave) by value, dave lands in
      bob's old leaf, and bob processing the commit reaches the
      `removedFromGroup` state.
- [x] The same commit with Remove(bob) by reference reaches the same
      outcome for bob.
- [x] A commit that removes bob and adds two members reaches the same
      outcome for bob.
- [x] In each variant, dave and the remaining members exchange
      application messages in the new epoch.
- [x] A commit that removes bob but omits a required UpdatePath is
      still refused by bob with a `ValidationError` (existing order).
- [x] Every loop runs over `testCiphersuites()` with
      `testClientConfig`, `npm run typecheck` is clean, and
      `npm run test:fast` passes.
