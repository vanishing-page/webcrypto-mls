# 08: KeyPackage lifetime bounds apply with the receive-time clock check off

**What to build:** spec story 10 (upstream `3302f41`). With
`validateLifetimeOnReceive` false, a received KeyPackage leaf is
currently not checked against `maximumTotalLifetime`, nor for
`notAfter` before `notBefore`. Neither check depends on the clock,
which is the only reason the option exists.

For a KeyPackage leaf, apply the `maximumTotalLifetime` bound and the
rule that `notAfter` is not before `notBefore` always, on send and on
receipt. Only the current-time window stays behind
`sentByClient || validateLifetimeOnReceive`. Update the
`LifetimeConfig` documentation to say so.

**Blocked by:** None (can start immediately)

**Touches:** `src/client-state.ts` (`validateLeafNodeKeyPackage`, the
`maximumTotalLifetime` check), `src/lifetime-config.ts` (docs),
`src/lifetime.ts`; tests extend
`test/validation/lifetime-on-receive.ts` and
`test/validation/lifetime-validation.ts`

**Status:** done

- [x] With `validateLifetimeOnReceive` false, an Add of a KeyPackage
      whose lifetime exceeds `maximumTotalLifetime` is refused with a
      `ValidationError`.
- [x] With `validateLifetimeOnReceive` false, an Add of a KeyPackage
      whose `notAfter` precedes `notBefore` is refused with a
      `ValidationError`.
- [x] With `validateLifetimeOnReceive` false, an Add of an expired but
      otherwise well-formed KeyPackage is accepted.
- [x] Every forging helper has an honest-input control per ciphersuite,
      every loop runs over `testCiphersuites()` with
      `testClientConfig`, `npm run typecheck` is clean, and
      `npm run test:fast` passes.
