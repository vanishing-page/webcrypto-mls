# 03: Custom proposal types are checked against every continuing member

**What to build:** spec stories 3 and 4 (upstream `f873d3d`, shaped
differently). Today a commit carrying a custom (non-default) proposal
type is checked only against the receiver's own
`supportedCustomProposalTypes`. Members with different configurations
disagree about the commit, and the group forks.

A commit carrying a custom proposal type is refused, by the committer
and by every receiver, unless every continuing member's *current* leaf
lists that type in its proposal capabilities and the type is not a
GREASE value. A continuing member is one this commit does not remove.
An Update in the same commit does not count: the member must already
support the type. Do this as one of the commit-time checks that read
the whole tree. Go through the existing per-tree leaf summary
(`summarizeLeaves` / `LeafSummary`), extending it if needed, rather
than scanning the tree once per proposal. The receiver's own
`supportedCustomProposalTypes` check stays.

An external commit carrying any custom proposal is refused.

The receipt check does not change: a by-reference custom proposal is
still stored whatever its type, because a commit that removes the
non-supporting member could make it valid. Ticket 04 builds on this
rule for the commit-time filter, so expose the "listed by every
remaining member" test in a form the filter can call.

**Blocked by:** None (can start immediately)

**Touches:** `src/client-state.ts` (`validateProposals`,
`summarizeLeaves` / `LeafSummary`, the external-commit branch near
`isExternalInit`), `src/grease.ts` (GREASE recognition); tests extend
`test/scenario/custom-proposal-rejection.ts`,
`test/scenario/custom-proposal.ts`, `test/scenario/grease.ts`

**Status:** done

- [x] A commit carrying a custom type that one member's leaf does not
      list is refused with a `ValidationError` by every receiver,
      including those whose own configuration supports the type.
- [x] The same is true when the type appears in that member's leaf only
      as a GREASE value.
- [x] The same commit is accepted by every remaining member when it
      also removes the non-supporting member.
- [x] An Update in the same commit that adds the type to the
      non-supporting member's capabilities does not make the commit
      valid.
- [x] An external commit carrying a custom proposal is refused with a
      `ValidationError`.
- [x] A by-reference custom proposal that some member does not list is
      still stored on receipt (no new refusal on arrival).
- [x] Every forging helper has an honest-input control per ciphersuite,
      every loop runs over `testCiphersuites()` with
      `testClientConfig`, `npm run typecheck` is clean, and
      `npm run test:fast` passes.
