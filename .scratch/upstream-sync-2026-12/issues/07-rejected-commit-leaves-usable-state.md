# 07: A rejected private-message commit leaves a usable state

**What to build:** spec stories 8 and 9 (upstream `048ee25`, shaped
differently). Today `createCommit` discards the handshake ratchet it
advanced to encrypt a private-message commit, and documents the input
state as unusable afterwards. An application that keeps using the
input state after the delivery service rejects the commit encrypts its
next handshake message at the same generation, so the same key and
nonce protect two different messages.

`CreateCommitResult` gains two fields:

- `newStateOnReject`: the input state with the handshake ratchet the
  commit advanced. It keeps pending Update keys and unapplied
  proposals, since the epoch did not change. For a commit sent as a
  public message, its contents equal the input state's.
- `consumedOnReject`: the secrets the commit created for the new epoch
  that `newStateOnReject` does not hold.

`consumed` keeps its meaning for the accepted path. Its documentation
stops calling the input state unusable and points at
`newStateOnReject`. Every new secret field reached here goes through
the `consumedSecrets` walk, per the ownership rule. This changes a
public type, so note it as a minor-version change.

**Blocked by:** None (can start immediately)

**Touches:** `src/create-commit.ts` (`CreateCommitResult`,
`createCommit`, `protectCommit`), `src/consumed.ts`
(`consumedSecrets`), `src/index.ts` if a type export changes, the
README section on `consumed`; tests extend
`test/scenario/reject-incoming-message.ts`,
`test/validation/consumed-buffers.ts`,
`test/validation/prior-state-reuse.ts`; read
`docs/agents/tree-and-secrets.md` first

**Status:** done

- [x] alice commits as a private message and the commit is dropped
      (bob never processes it). alice continues from
      `newStateOnReject`, sends a proposal and an application message
      that bob processes, and then commits successfully with bob
      following.
- [x] Decrypting the sender data from the wire bytes with the epoch's
      sender data secret, through the exported helpers, shows that the
      rejected commit and alice's next handshake message carry
      different generations.
- [x] After every buffer in `consumedOnReject` is wiped,
      `newStateOnReject` still sends, receives and commits.
- [x] No buffer listed in `consumedOnReject` is reachable from
      `newStateOnReject`.
- [x] For a public-message commit, `newStateOnReject` behaves like the
      input state: the same follow-up proposal, message and commit
      succeed.
- [x] Every loop runs over `testCiphersuites()` with
      `testClientConfig`, `npm run typecheck` is clean, and
      `npm run test:fast` passes.
