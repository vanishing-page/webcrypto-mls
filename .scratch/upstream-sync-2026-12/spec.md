# Upstream sync 2026-12: ts-mls 2.0.0

**Status:** ready-for-agent
**Source:** the upstream comparison of 2026-12-05, which read every
LukaJCB/ts-mls commit from `b2e85a4` (the October comparison point) to
`eff835d` (main after the v2.0.0 tag, `2d8d5db`) against this package.
**Previous spec:** `upstream-sync-2026-10`, whose decisions still hold:
post-quantum code points follow ts-mls 2.x, and the tree-hash cache
lives outside `ClientState`.

This spec covers three areas, each tested at its own seam: the core
library (group behavior through the public `ClientState` operations),
the crypto provider (the signature implementation and the ciphersuite
tables), and live interop (the MLS working group's test runner against
OpenMLS and MLS++). Every section below is split the same way.

Upstream commit ids are given in parentheses so an implementer can
read upstream's version. Upstream's code is a reference for intent
only. The two trees share no history, and several items here are
deliberately shaped differently from upstream to keep this package's
own rules (AGENTS.md), most often the rule that a receipt check may
refuse only what no commit in the epoch could make valid.

About two thirds of upstream's changes in this range are already in
this package in another shape, or do not apply. They are listed under
Out of Scope so the next comparison does not re-examine them.

## Problem Statement

### Core library

A member who is removed by a commit that also adds someone is not told
it was removed (`3ca8de1`). The receiver decides "was I removed" from
the tree after the commit's changes are applied. Adds run after
Removes and fill the leftmost blank leaf, so an ordinary "replace a
member" commit can put the new member in the removed member's leaf.
The removed member then fails on the UpdatePath with an error that
says nothing about removal, never reaches the removed-from-group
state, and keeps acting as a member of the old epoch. Any committer
causes this, honest or not.

A malicious member can split the group with one commit (`5d0456d`).
The receiver checks that an UpdatePath node carries one encrypted path
secret per node of the copath resolution only at the one node it
decrypts from. A committer that sends too few ciphertexts for a single
copath subtree is rejected by the members in that subtree and accepted
by everyone else, so the group forks instead of refusing the commit
together.

Custom proposal types are checked only against the receiving client's
own configuration, never against what the other members' leaves
advertise (`f873d3d`). Two harms follow. A committer can use a type
one member does not support: members decide by their own
configuration, some accept, some reject, and the group forks. And a
peer can send a by-reference custom proposal a member does not
support: the member stores it, its own commit-time filter keeps it,
and every `createCommit` that member attempts throws until the
application discards the proposal by hand. External commits may also
carry custom proposals, which RFC 9420 does not allow.

A pending GroupContextExtensions proposal is not checked when it
arrives, and the commit-time filter does not drop an invalid one. An
honest member holding such a proposal cannot commit: one that names an
extension a member does not support, one whose required capabilities a
member lacks, or a second GroupContextExtensions proposal in the same
epoch makes every `createCommit` throw, again until the application
discards it. Any member, or any allowed external sender, can do this.
Upstream checks GroupContextExtensions proposals on receipt.

When a commit sent as a private message is rejected by the delivery
service, the application has no correct state to fall back to
(`048ee25`). `createCommit` discards the handshake ratchet it advanced
to encrypt the commit, and documents the input state as unusable
afterwards. An application that keeps using the input state anyway
encrypts its next handshake message at the same generation, so the
same key and nonce protect two different messages, separated only by
the random reuse guard. There is also no list of the new epoch's
secrets to wipe once the commit is known to be rejected.

Smaller gaps, none of which a peer can exploit under the default
configuration:

- With `validateLifetimeOnReceive` turned off, a received KeyPackage
  leaf is not checked against `maximumTotalLifetime`, nor for
  `notAfter` before `notBefore` (`3302f41`). Neither check depends on
  the clock, which is the only reason the option exists.
- A ratchet tree that reaches `joinGroup` or `joinGroupExternal`
  without going through the decoder (built by the application, or
  restored by structured clone) is not checked for unmerged-leaf
  indexes out of range before tree arithmetic runs on them
  (`f9a284b`). The decoder checks them; validation does not.
- `branchGroup` and `reinitCreateNewGroup` cannot change the member's
  own leaf, and `branchGroup` cannot give the new group different
  extensions (`56a3234`).
- An external joiner cannot attach PreSharedKey proposals to its
  external commit (`c2ef5a0`). The receiving side already accepts
  them, so this package receives them from other implementations but
  cannot send them.

### Crypto provider

A peer can make the package throw a raw `RangeError` instead of a
`ValidationError` (`57f583e`, shaped differently here). The noble
signature providers pass peer-supplied keys and signatures straight to
noble, and noble throws for a wrong length under Ed448 and ML-DSA-87,
and by the same code path probably Ed25519. A KeyPackage, leaf node
or framed message with a truncated key or signature in a group using
one of those algorithms breaks the package's error contract: anything
a peer can trigger is a `ValidationError`.

Six post-quantum ciphersuites ts-mls 2.0.0 added (`b597ad7`) have no
code point here, and ML-DSA-44 and ML-DSA-65 are not supported as
signature algorithms. A post-quantum group created by ts-mls under one
of them cannot be joined by this package, which the previous spec's
decision to interoperate with ts-mls 2.x on post-quantum suites
requires.

### Live interop

Nothing tests this package against another MLS implementation. The
RFC 9420 test vectors pin individual functions, and every scenario
test runs this package against itself, so a defect that both copies
share is invisible. The October comparison found exactly such a
defect (`external_pub` framing). Upstream now runs the MLS working
group's interop test runner against OpenMLS and MLS++ in CI (`a21388f`,
`9e83551`), about 1,200 cases. This package has drifted far enough
from upstream that upstream's interop results say nothing about it.

## Solution

### Core library

A member removed by a commit learns it was removed, whatever else the
commit does. A commit whose UpdatePath is short anywhere is refused by
every member. Custom proposal types and GroupContextExtensions
proposals are checked against every member that continues into the
next epoch, so a commit is accepted or refused by all members
together. A pending proposal no commit could carry is dropped by the
commit-time filter instead of blocking the member who holds it. An
application whose private-message commit is rejected gets a state to
continue the current epoch with and a list of secrets to wipe. The
lifetime, unmerged-leaf and resumption gaps close, and an external
joiner can send PSKs.

### Crypto provider

Every signature provider answers `false` for a key or signature of
the wrong length rather than throwing, so the existing paths turn it
into a `ValidationError`. ML-DSA-44 and ML-DSA-65 are supported, and
the six suites carry ts-mls 2.x's code points.

### Live interop

A CI job runs the MLS working group's test runner with this package
on one side and OpenMLS or MLS++ on the other, through a gRPC adapter
written against this package's API. The cases this package cannot run
yet are listed in one committed file, each with its reason, and that
list shrinks as this spec's other items land.

## User Stories

### Core library

1. As a member removed by a commit that also adds a new member, I want
   to learn that I was removed, so that my application stops treating
   me as a member.
2. As a group member, I want a commit whose UpdatePath is short
   anywhere to be refused by everyone, so that one malicious member
   cannot split the group.
3. As a group member, I want a commit carrying a custom proposal type
   to be refused unless every continuing member supports it, so that
   members never disagree about the next epoch.
4. As a group member, I want an external commit carrying a custom
   proposal refused, so that I follow RFC 9420.
5. As a member holding a pending custom proposal that some member
   does not support, I want my commit to leave it out, so that a peer
   cannot stop me from committing.
6. As a member holding an invalid or second GroupContextExtensions
   proposal, I want my commit to leave it out, so that a peer cannot
   stop me from committing.
7. As a member, I want a GroupContextExtensions proposal refused on
   arrival when no commit could ever make it valid, so that I do not
   store junk.
8. As an application whose private-message commit was rejected, I
   want a state that continues the current epoch without reusing a
   handshake key and nonce, so that I can retry safely.
9. As that application, I want the list of new-epoch secrets the
   rejected commit created, so that I can wipe them.
10. As an application that turned off lifetime checks on receipt, I
    want a received KeyPackage's lifetime still bounded and ordered,
    so that I only gave up the clock check.
11. As an application that passes its own ratchet tree to a join, I
    want out-of-range unmerged leaves refused with a
    `ValidationError`, so that a stored tree cannot crash the join.
12. As a member branching or reinitializing a group, I want to change
    my own leaf in the commit that starts the new group, and when
    branching, to choose the new group's extensions.
13. As an external joiner, I want to attach PSKs to my external
    commit, so that I can bind the join to a secret I share with the
    group.

### Crypto provider

14. As a group member, I want a truncated key or signature from a
    peer refused with a `ValidationError` under every signature
    algorithm and both providers, so that peer input never escapes as
    a raw dependency error.
15. As an application using a post-quantum suite, I want the six
    ts-mls 2.0.0 suites, ML-DSA-44 and ML-DSA-65 among them, under
    ts-mls's code points, so that my groups interoperate with ts-mls.

### Live interop

16. As a maintainer, I want CI to run this package against OpenMLS and
    MLS++, so that a defect this package shares with itself shows up.
17. As a maintainer, I want the cases this package cannot run yet
    listed in one place with reasons, so that a new failure is not
    hidden among known ones.

## Implementation Decisions

### Core library

- **Removal.** A receiver is removed exactly when the commit's
  Remove proposals name its leaf index. The decision no longer reads
  the tree after mutation. The existing order holds: a commit missing
  a required UpdatePath is still refused before the removal outcome,
  so a removed member still refuses a commit that needed a path.
- **UpdatePath ciphertext count.** When the receiver applies an
  UpdatePath, every node on the sender's filtered direct path must
  carry exactly one encrypted path secret per node of its copath
  resolution, net of the leaves this commit adds. A mismatch at any
  node is a `ValidationError`, raised before any state changes. The
  check sits where the receiver walks the whole path, not where it
  decrypts its one node, so members in different subtrees reach the
  same verdict. The existing per-node check at the decryption point
  stays.
- **Custom proposal types at commit.** A commit carrying a custom
  (non-default) proposal type is refused unless every continuing
  member's *current* leaf lists that type in its proposal
  capabilities, and the type is not a GREASE value. Continuing means
  not removed by this commit. An Update in the same commit does not
  count: the member must already support the type. The check joins
  the commit-time checks that read the whole tree, through the
  existing per-tree leaf summary rather than a new scan per proposal.
  The receiver's own `supportedCustomProposalTypes` check stays.
- **Custom proposal types in external commits.** An external commit
  carrying any custom proposal is refused.
- **Custom proposal types on receipt.** Unchanged: the receipt check
  still stores a custom proposal whatever its type, because a commit
  that removes the non-supporting member could make it valid.
  Upstream refuses on arrival; this package does not, by the receipt
  rule.
- **Custom proposal types in the commit-time filter.** The filter
  drops a pending custom proposal whose type the committer's own
  configuration does not support, or that some member left after the
  kept Removes does not list (GREASE excluded). By-value
  `extraProposals` bypass the filter and throw, as today.
- **GroupContextExtensions on receipt.** The receipt check gains a
  GroupContextExtensions arm that refuses only what no commit could
  repair: an extension body that does not decode
  (`required_capabilities`, `external_senders`), and an external
  sender the `AuthenticationService` refuses. Whether members support
  the extensions or the required capabilities is a commit-time
  question, since a Remove in the same commit can change the answer.
- **GroupContextExtensions in the commit-time filter.** The filter
  keeps at most one GroupContextExtensions proposal, the first
  pending one in arrival order, and none if `extraProposals` carries
  one by value. It drops the kept one if the commit-time rule would
  refuse it against the tree the kept Removes and Updates leave: an
  extension some remaining member does not list, or a required
  capability some remaining member lacks. The existing rule that
  holds Adds and Updates to the requirement this commit sets then
  runs against the surviving GroupContextExtensions proposal, as
  today.
- **Commit rejection.** `CreateCommitResult` gains
  `newStateOnReject`, the input state with the handshake ratchet the
  commit advanced, and `consumedOnReject`, the secrets the commit
  created for the new epoch that `newStateOnReject` does not hold.
  For a commit sent as a public message, `newStateOnReject` equals
  the input state's contents. `consumed` keeps its meaning for the
  accepted path; its documentation stops calling the input state
  unusable and points at `newStateOnReject` instead. Every new
  secret field reached here goes through the `consumedSecrets` walk,
  per the ownership rule. Pending Update keys and unapplied proposals
  are kept in `newStateOnReject`, since the epoch did not change.
- **Lifetime.** For a KeyPackage leaf, the `maximumTotalLifetime`
  bound and the `notAfter` not before `notBefore` rule always apply,
  on send and on receipt. Only the current-time window stays behind
  `sentByClient || validateLifetimeOnReceive`. The `LifetimeConfig`
  documentation changes to say so.
- **Unmerged leaves.** Ratchet-tree validation checks that every
  unmerged-leaf index is an in-range leaf index before parent hashes
  or any other tree arithmetic runs, and returns a `ValidationError`.
  The decoder keeps its own check.
- **Resumption options.** `ResumptionOptions` gains `leafNodePatch`,
  for both `branchGroup` and `reinitCreateNewGroup`, with the same
  meaning as in `CreateCommitOptions`. `branchGroup` also takes the
  new group's extensions, defaulting to the current group's. A patch
  that rotates the signature key does not pass this package's branch
  continuity check (leaves are matched by signature key unless the
  application supplies `compareLeafNodes`); the option's
  documentation says so rather than the check being relaxed.
- **PSKs in external joins.** `joinGroupExternal` accepts PSK ids and
  the external PSK secrets they need, as one new trailing optional
  parameter in the existing positional style. Each id is checked for
  a nonce of length KDF.Nh and for duplicates before anything is
  built, reusing the existing helpers. The PSK secret is folded into
  the key schedule and the PreSharedKey proposals go into the
  external commit. Resumption PSKs are refused, since a joiner holds
  no prior state of the group.

### Crypto provider

- **Verify never throws on peer bytes.** Every signature provider's
  `verify`, in both the WebCrypto and the noble provider, returns
  `false` for a public key or signature whose length is wrong for its
  algorithm, checked before the dependency is called. Algorithms with
  variable-length encodings (the DER-encoded P-curve signatures) rely
  on the dependency returning `false`, which a test pins. There is no
  catch-all that turns any exception into `false`: that would hide a
  bug in this package as a failed signature.
- **ML-DSA-44 and ML-DSA-65.** Added as signature algorithms beside
  ML-DSA-87 in the shared noble signer, with the same length checks.
- **Six suites.** Added under ts-mls 2.0.0's names and code points,
  verbatim, in both ciphersuite tables:
  - `0xf013` `MLS_256_XWING_AES128GCM_SHA256_Ed25519`
  - `0xf014` `MLS_256_XWING_CHACHA20POLY1305_SHA256_Ed25519`
  - `0xf015` `MLS_256_XWING_AES128GCM_SHA256_MLDSA44`
  - `0xf016` `MLS_256_XWING_CHACHA20POLY1305_SHA256_MLDSA44`
  - `0xf017` `MLS_256_XWING_AES256GCM_SHA256_MLDSA65`
  - `0xf018` `MLS_256_XWING_CHACHA20POLY1305_SHA256_MLDSA65`

  All six use X-Wing, HKDF-SHA256 and SHA-256. `0xf017` pairs
  AES-256-GCM with HKDF-SHA256, which is unusual and is copied as
  upstream wrote it. Each suite also needs a line in the code-point
  pin and in the suite cost table, or the existing tests fail.

### Live interop

- **Adapter.** A gRPC server implementing the MLS working group's
  `mls_client.proto`, written against this package's public API. It
  consumes the built `dist/` by package name, so it tests what ships.
  Upstream's adapter cannot be reused as is: it calls ts-mls 2.x
  internals and a different API shape. Its state store and
  conversions are a reference for structure only.
- **Harness.** Upstream's runner script, scenario configs, pinned
  revisions (the test runner, OpenMLS 0.8.0, MLS++) and build files
  (the OpenMLS lockfile, the MLS++ CMake wrapper and patch) are
  adopted with attribution under ts-mls's license. Both handshake
  modes and every actor assignment run, as upstream's do, and a run
  with no mixed-implementation case fails.
- **Packaging.** The adapter lives under the existing `interop/`
  directory beside the Swift attachment harness, with its own
  `package.json`, committed `package-lock.json` and `tsconfig`, so
  the gRPC dependencies never enter the root dependency set or its
  audit baseline. It installs with `npm ci`, not pnpm. The existing
  `test:interop` script keeps its meaning; the new one gets its own
  name.
- **Typecheck.** The adapter's tsconfig is run in CI beside the
  existing typecheck. AGENTS.md's typecheck section gains it.
- **CI.** A new job on Ubuntu, a two-way matrix (OpenMLS, MLS++), with
  the reference binaries cached by pinned revision and build files,
  as upstream does. It runs after `npm run build`. It uploads results
  only on failure.
- **Known failures.** One committed file lists the cases this package
  is expected to fail, each with a reason that points at a spec item
  or at a deliberate difference. The run fails on any failure not
  listed and on any listed case that now passes, so the list cannot
  go stale. External joins with PSKs and branches with new
  extensions are expected entries until their items above land.
- **Ciphersuites.** The runs start from ciphersuites 1, 2 and 3, as
  upstream's do.

## Testing Decisions

A good test here drives the package the way an application does and
asserts on what the application can observe: whether an operation
succeeds or throws which error class, the group-active state and the
epoch a member reaches, whether members can still exchange messages,
and the bytes on the wire. It does not assert on internal data
structures, call counts or error message text. Every test that loops
over ciphersuites uses `testCiphersuites()`, or `sampleCiphersuites()`
where a second suite adds nothing; every test that builds a group
passes `testClientConfig`. Each new test file is imported from
`test/unit.ts` or `test/matrix.ts`, or it does not run. Every forging
helper gets an in-suite control, per ciphersuite, that feeds it honest
inputs and requires the result to be accepted.

### Core library

The seam is the public `ClientState` operations: `createGroup`,
`generateKeyPackage`, `createProposal`, `createCommit`,
`processMessage`, `joinGroup`, `joinGroupExternal`, `branchGroup` and
`reinitCreateNewGroup`. Peer-sent invalid input that this package's
own sender refuses is forged, as AGENTS.md describes.

- Removal: alice commits Remove(bob) and Add(dave) together, and dave
  lands in bob's old leaf; bob processing the commit reaches the
  removed-from-group state, and dave and the remaining members
  exchange messages in the new epoch. Variants: by value and by
  reference; a commit that removes bob and adds two members. Prior
  art: `test/validation/removed-from-group.ts`,
  `test/scenario/remove.ts`.
- UpdatePath count: in a group where two members sit in different
  copath subtrees of the committer, a commit short one ciphertext in
  the subtree of the first is refused by *both*, each with a
  `ValidationError`, and neither state moves. An honest control in
  the same suite is accepted by both. Prior art: the re-signing shape
  of `test/scenario/update-path-ciphertext-count.ts`, which today
  covers only the receiver in the short subtree.
- Custom proposals at commit: a commit carrying a custom type that one
  member's leaf does not list is refused by every member, including
  those whose own configuration supports it; the same with the type
  listed only as a GREASE value; the same commit is accepted when the
  non-supporting member is removed by it. An external commit carrying
  a custom proposal is refused. Prior art:
  `test/scenario/custom-proposal-rejection.ts`,
  `test/scenario/custom-proposal.ts`, `test/scenario/grease.ts`.
- Custom proposals in the filter: bob holds a by-reference custom
  proposal that charlie's leaf does not list; bob's `createCommit`
  succeeds without it and every member reaches the next epoch. Prior
  art: `test/scenario/commit-filters-pending-proposals.ts`,
  `test/validation/pending-proposals.ts`.
- GroupContextExtensions: on receipt, a proposal with an undecodable
  `required_capabilities` body is refused with a `ValidationError`; a
  proposal requiring a capability some member lacks is stored. In
  the filter, a member holding one GroupContextExtensions proposal
  that names an extension a member does not support, or two
  differing ones, commits successfully, carrying none or the first
  respectively; a pending one that becomes valid because a kept
  Remove takes out the member who lacked the capability is kept.
  Prior art: `test/scenario/gce-applies-before-add.ts`,
  `test/scenario/receipt-follows-new-requirement.ts`,
  `test/validation/proposal-validation.ts`.
- Commit rejection: alice commits as a private message and the commit
  is dropped; alice continues from `newStateOnReject`, sends a
  proposal and an application message that bob processes, and then
  commits successfully. The rejected commit and the next handshake
  message alice sends carry different generations in their sender
  data, decrypted from the wire bytes with the epoch's sender data
  secret through the exported helpers; today they carry the same
  one. Bob must not process the rejected commit, which would move
  him to its epoch. After every buffer in `consumedOnReject`
  is wiped, `newStateOnReject` still sends, receives and commits; no
  listed buffer is reachable from it. Prior art:
  `test/scenario/reject-incoming-message.ts`,
  `test/validation/consumed-buffers.ts`,
  `test/validation/prior-state-reuse.ts`.
- Lifetime: with `validateLifetimeOnReceive` false, a received
  KeyPackage whose lifetime exceeds `maximumTotalLifetime`, and one
  whose `notAfter` precedes `notBefore`, are refused; an expired one
  is accepted. Prior art: `test/validation/lifetime-on-receive.ts`,
  `test/validation/lifetime-validation.ts`.
- Unmerged leaves: a tree object, not decoded from bytes, whose parent
  lists an unmerged leaf past the end of the tree is refused by
  `joinGroup` and by `joinGroupExternal` with a `ValidationError`.
  Prior art: `test/validation/unmerged-leaves-validation.ts`,
  `test/validation/join-tree-forgeries.ts`.
- Resumption options: a branch whose commit patches the brancher's
  capabilities, and one with new extensions, are joined by every
  member, and the new group carries the patch and the extensions; a
  reinit whose commit patches the leaf likewise. Prior art:
  `test/scenario/resumption.ts`, `test/scenario/reinit.ts`,
  `test/scenario/leaf-node-patch-commit.ts`.
- PSKs in external joins: an external join carrying an external PSK
  both sides hold is accepted and both sides reach the same epoch
  authenticator; a nonce of the wrong length, a duplicated id, and a
  resumption PSK are each refused before anything is sent. Prior art:
  `test/scenario/external-psk-join.ts`,
  `test/scenario/external-join.ts`.

### Crypto provider

The seam is the signature implementation each provider returns, and
the ciphersuite tables, as in `test/crypto/signature.ts`,
`test/crypto/signature-interop.ts` and `test/ciphersuite.ts`.

- For every signature algorithm and both providers, `verify` with a
  truncated signature, an extended signature, a truncated key and an
  extended key returns `false` and does not throw. The algorithms are
  enumerated through a `Record` over the signature algorithm type, as
  `test/crypto/small-order-kem.ts` does for KEMs, so a new algorithm
  fails typecheck until it has cases.
- Through the core seam, a KeyPackage with a truncated signature key
  under Ed448 and under an ML-DSA suite is refused with a
  `ValidationError`. Prior art: `test/validation/peer-input-errors.ts`,
  which covers only WebCrypto Ed25519 today.
- ML-DSA-44 and ML-DSA-65 sign and verify, and refuse a signature
  under another key.
- Each of the six suites maps to its ts-mls code point, pinned by hand
  in `test/helpers/ciphersuite-code-points.ts`; a KeyPackage encoded
  under each carries that code point.
- A group created under each new suite reaches a second epoch and
  exchanges messages, through `sampleCiphersuites()` if the suites are
  costly.

### Live interop

The seam is the MLS working group's test runner driving the adapter
over gRPC. It is new, and it is the only place this package meets
another implementation. A run passes when every case not on the
known-failure list passes and every case on it fails. It runs in CI,
not under `npm test`.

- The adapter's own startup and shutdown are checked by the runner
  script, which fails if a server does not become ready or a run
  produces no mixed-implementation case.
- No unit tests of the adapter: it is test infrastructure, and the
  runner exercises it end to end.

## Out of Scope

Upstream changes in this range already in this package, by behavior:
the unmerged-leaf descendant rule (`bb368b9`); no retention when the
limit is 0 (`bef5ef8`); sender-data validation (`2fcc7ea`); the
direct-path bound (`694048c`); `Object.hasOwn` for proposal lookups
(`b983780`); only key and nonce kept per skipped generation
(`c51e15b`); derived path keys checked against the UpdatePath
(`e3052af`); minimal varints and optional presence bytes (`902d13f`);
the reuse-guard bound (`63746b4`); the required UpdatePath before the
removal outcome (`972ac09`); single-pass tree validation (`0defb7a`);
branch and reinit PSK usage (`13ff35d`, `90c1155`); the group ID on
public messages (`488a95f`); external GroupContextExtensions proposals
and future epochs (`4a1b1fc`); `clientConfig` carried into resumed
groups (part of `56a3234`).

Upstream changes not ported:

- Batch authentication and its `AuthenticationService` interface
  (`c3e687d`, `3a7c85f`). This package's single
  `validateCredential` with `priorCredential` covers the same rules.
- The duplicate check of the GroupInfo signer's credential
  (`1fe6649`) and the duplicate required-capabilities check
  (`237de68`). Both cost one extra check per join or commit and
  change no outcome.
- Single-member resync external join (`82b4ec8`). This package
  refuses to remove the only leaf on purpose.
- v1 state codecs (`8b6392a`). This package has no binary state
  encoding to read.
- Upstream refactors with no behavior change (`27d4c8b`, `106506a`,
  `703d9c6`).
- `@noble/hashes` as an optional peer dependency (`09c30d4`). Here it
  is a runtime dependency.
- Wrapping every crypto exception in a `CryptoError` (the rest of
  `57f583e`). HPKE is already mapped at the provider boundary, and a
  catch-all would hide this package's own bugs.

Also out of scope: dependency updates (the runtime `@hpke/*` versions
in `package.json` already match upstream's), and the restoration of
`package-lock.json`, which is done.

## Further Notes

- The commit-rejection item changes `CreateCommitResult`, a public
  type, so it is a minor-version change under 0.x at least. Adding a
  trailing parameter to `joinGroupExternal` is additive.
- The interop item depends on nothing else here, but its known-failure
  list depends on the resumption-options and external-PSK items; when
  either lands, its entries come off the list in the same change.
- The custom-proposal and GroupContextExtensions filter items share
  the commit-time filter and should land in that order, or the second
  rebases over the first.
- Next comparison: start from upstream `eff835d`.
