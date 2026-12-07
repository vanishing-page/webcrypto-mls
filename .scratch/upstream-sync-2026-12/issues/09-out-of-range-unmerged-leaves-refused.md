# 09: Ratchet-tree validation refuses out-of-range unmerged leaves

**What to build:** spec story 11 (upstream `f9a284b`). A ratchet tree
can reach `joinGroup` or `joinGroupExternal` without going through the
decoder, either built by the application or restored by structured
clone. Such a tree is not checked for unmerged-leaf indexes out of
range before tree arithmetic runs on them.

Ratchet-tree validation checks that every unmerged-leaf index is an
in-range leaf index, and does so before parent hashes or any other
tree arithmetic runs. A failure returns a `ValidationError`. The
decoder keeps its own check.

**Blocked by:** None (can start immediately)

**Touches:** `src/client-state.ts` (`validateRatchetTree`,
`validateUnmergedLeaves`), `src/treemath.ts` for the leaf-count bound;
tests extend `test/validation/unmerged-leaves-validation.ts` and
`test/validation/join-tree-forgeries.ts`

**Status:** done

- [x] `joinGroup` given a tree object (not decoded from bytes) whose
      parent lists an unmerged leaf past the end of the tree refuses
      with a `ValidationError`.
- [x] `joinGroupExternal` given the same kind of tree refuses with a
      `ValidationError`.
- [x] Control: the same helper fed the honest tree joins successfully,
      per ciphersuite.
- [x] Every loop runs over `testCiphersuites()` with
      `testClientConfig`, `npm run typecheck` is clean, and
      `npm run test:fast` passes.
