# 11: An external joiner can attach PSKs to its external commit

**What to build:** spec story 13 (upstream `c2ef5a0`). The receiving
side already accepts PreSharedKey proposals in an external commit, so
this package receives them from other implementations but cannot send
them.

`joinGroupExternal` accepts PSK ids and the external PSK secrets they
need, as one new trailing optional parameter in the existing
positional style. Before anything is built, check each id for a nonce
of length KDF.Nh and for duplicates, reusing the existing helpers
(`validatePskNonce`, `validateNoDuplicatePskIds`). Fold the PSK secret
into the key schedule and put the PreSharedKey proposals into the
external commit. Refuse resumption PSKs with a `UsageError`, since a
joiner holds no prior state of the group. The change is additive.

Interop: if ticket 15 has landed, its known-failures file lists
external-join-with-PSK cases that point at this ticket. Remove those
entries in this change, and the interop run passes locally against
OpenMLS.

**Blocked by:** None (can start immediately)

**Touches:** `src/create-commit.ts` (`joinGroupExternal`),
`src/client-state.ts` (`validatePskNonce`,
`validateNoDuplicatePskIds`, export if needed), `src/presharedkey.ts`,
`src/psk-index.ts`, `src/key-schedule.ts`; tests extend
`test/scenario/external-psk-join.ts` and
`test/scenario/external-join.ts`; the interop known-failures file if
it exists

**Status:** done

- [x] An external join carrying an external PSK that both sides hold is
      accepted by the group, and the joiner and the members reach the
      same epoch authenticator.
- [x] An external PSK id with a nonce of the wrong length is refused
      before anything is sent.
- [x] A duplicated PSK id is refused before anything is sent.
- [x] A resumption PSK id is refused before anything is sent.
- [x] Every loop runs over `testCiphersuites()` with
      `testClientConfig`, `npm run typecheck` is clean, and
      `npm run test:fast` passes.
