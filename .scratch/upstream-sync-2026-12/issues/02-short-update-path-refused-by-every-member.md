# 02: A short UpdatePath is refused by every member

**What to build:** spec story 2 (upstream `5d0456d`). Today the
receiver checks that an UpdatePath node carries one encrypted path
secret per node of its copath resolution only at the one node it
decrypts from. If a committer sends too few ciphertexts for one copath
subtree, the members in that subtree refuse the commit and everyone
else accepts it, so the group forks.

When the receiver applies an UpdatePath, check every node on the
sender's filtered direct path. Each must carry exactly one encrypted
path secret per node of its copath resolution, not counting the leaves
this commit adds (the same `filterNewLeaves` exclusion the sender
applies). A mismatch at any node is a `ValidationError`, raised before
any state changes. The check goes where the receiver walks the whole
path, not where it decrypts its own node, so members in different
subtrees reach the same verdict. The existing per-node check in
`applyUpdatePathSecret` stays.

**Blocked by:** None (can start immediately)

**Touches:** `src/create-commit.ts` (`applyUpdatePathSecret`, existing
per-node check), `src/update-path.ts` (`filterNewLeaves`, the
filtered-direct-path walk), the receive-side commit path in
`src/client-state.ts` that calls them; tests extend
`test/scenario/update-path-ciphertext-count.ts`

**Status:** done

- [x] Set up a group with two receivers in different copath subtrees
      of the committer. A commit that is one ciphertext short in the
      first receiver's subtree is refused by both receivers, each with
      a `ValidationError`.
- [x] After that refusal, neither receiver's state has moved: each
      still processes an honest commit for the same epoch.
- [x] Control: in the same suite, the forging helper fed honest inputs
      produces a commit that both receivers accept, per ciphersuite.
- [x] The receiver inside the short subtree is still refused, as the
      existing test covers.
- [x] Every loop runs over `testCiphersuites()` with
      `testClientConfig`, `npm run typecheck` is clean, and
      `npm run test:fast` passes.
