# 05: GroupContextExtensions refused on receipt only when unrepairable

**What to build:** spec story 7. Today a pending GroupContextExtensions
proposal is not checked when it arrives. Add a GroupContextExtensions
arm to the receipt check (`validateProposalOnReceipt`) that refuses
with a `ValidationError` only what no commit could make valid:

- an extension body that does not decode, for `required_capabilities`
  and `external_senders`, and
- an external sender that the `AuthenticationService` refuses (reuse
  `validateExternalSenders`).

Whether members support the extensions or the required capabilities
is a commit-time question, because a Remove in the same commit can
change the answer. That part belongs to ticket 06 and is not refused
here. This follows AGENTS.md's receipt rule: a receipt check may refuse
only what no commit in the epoch could make valid. Upstream refuses
more on arrival; this package deliberately does not.

**Blocked by:** None (can start immediately)

**Touches:** `src/client-state.ts` (`validateProposalOnReceipt`,
`validateExternalSenders`), `src/required-capabilities.ts` and
`src/external-sender.ts` (decoders); tests extend
`test/validation/proposal-validation.ts` and
`test/scenario/receipt-follows-new-requirement.ts`; read
`docs/agents/validation.md` first

**Status:** done

- [x] A by-reference GroupContextExtensions proposal whose
      `required_capabilities` body does not decode is refused on
      receipt with a `ValidationError`.
- [x] The same is true for an undecodable `external_senders` body.
- [x] The same is true for an `external_senders` entry whose credential
      the receiver's `AuthenticationService` refuses.
- [x] A proposal requiring a capability that some member lacks is
      stored on receipt.
- [x] Every forging helper has an honest-input control per ciphersuite,
      every loop runs over `testCiphersuites()` with
      `testClientConfig`, `npm run typecheck` is clean, and
      `npm run test:fast` passes.
