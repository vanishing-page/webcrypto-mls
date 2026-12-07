# Validation, joins, and the receive path

Read before adding or changing a check on peer input (proposals,
leaves, KeyPackages, extensions, decoders), a way to join a group, a
receive path or result branch, a signature or KEM provider, or a
ciphersuite. Tests for these checks need forged inputs: see
[testing.md](testing.md#forging-peer-input).

## The error type is the contract

`InternalError` means "this library has a bug"; anything a peer can
trigger by sending a message is a `ValidationError`. A low-level
invariant guard reachable from a remote message (`extendRatchetTree`
in `src/ratchet-tree.ts` is the shape) needs its caller to reject the
input before the guard fires. Two shapes of the same leak recur:

- A decoder that switches on an open enum (`openEnumNumberToKey`
  passes unknown values through as numeric strings) needs a `default`
  arm returning a failing decoder, or `flatMapDecoder` calls
  `undefined`.
- A crypto dependency's exception is mapped at the provider boundary:
  `@hpke/core`'s `OpenError` becomes `CryptoVerificationError` in
  `makeGenericHpke`, and WebCrypto's `DataError` is pre-empted by a
  length check. Match the dependency's class with `instanceof`, never
  by `name`, which a consumer's minifier can rename.

New cases belong in `test/validation/peer-input-errors.ts`.

## Peer-keyed records and the pending set

Read any record keyed by a peer-chosen string (a proposal reference,
an external PSK id) through `Object.hasOwn`: `toString` is valid
base64, so a bare index finds an inherited function. Read
`unappliedProposals` with `findUnappliedProposal`
(`src/unapplied-proposals.ts`). The records keep an ordinary prototype
on purpose, because tests `deepEqual` them against `{}`.

The pending set is bounded by `ClientConfig.maxPendingProposals`,
checked by `checkPendingCapacity` wherever a proposal enters it
(`processProposal`, `createProposal`); a new entry point makes the
same call. Applications use `listPendingProposals` and
`discardPendingProposal`, not the record itself.

## A proposal is validated three times

1. **On receipt**, alone: `validateProposalOnReceipt`
   (`src/client-state.ts`), called from `processProposal` and from
   `createProposal` before signing. It refuses only what no commit in
   this epoch could make valid. Examples: an Add of a current member
   is checked against the tree without the matching leaf, since the
   same commit may remove them; a PSK proposal gets the nonce length
   and the `validatePskProposals` epoch rule, never the PSK index,
   since the receiver may not hold the secret until commit; Adds and
   Updates are checked against the context with
   `required_capabilities` stripped, since a GCE in the same epoch can
   replace them; a GCE is refused only for a `required_capabilities`
   or `external_senders` body that does not decode, or an external
   sender the `AuthenticationService` refuses, never for what the
   members support, since a Remove in the same commit can change that.
   A decoder here can throw `CodecError` instead of returning
   `undefined` (a bad length prefix), so a receipt decode catches it
   and returns a `ValidationError`.
2. **At commit build**: `filterPendingProposals`
   (`src/create-commit.ts`) drops pending proposals per RFC 9420 12.2
   by re-running the receipt check against the tree the kept Removes
   leave, so a new receipt check is also a new commit-time filter. It
   also holds each kept Add and Update to the required capabilities
   the commit being built sets (its GCE, pending or by value): a rule a
   GCE can change is enforced there, not on receipt. It keeps at most
   one GCE (none if `extraProposals` has one by value, else the first
   pending), held to `groupContextExtensionsError` against
   `postMutationLeafCapabilities` of the tree the kept Removes and
   Updates leave: the same two helpers `validateProposals` uses, so the
   committer and its receivers cannot disagree. By-value
   `extraProposals` bypass the filter on purpose and still throw.
3. **With the whole commit**, in `applyProposals`.

A custom (numeric) proposal type is a commit-time rule, never a
receipt one: `customProposalTypeListedByAll` (`src/client-state.ts`)
requires every leaf the commit's Removes leave to list the type, and
refuses GREASE values (`isGreaseValue`, `src/grease.ts`). It reads the
pre-commit leaves, so an Update in the same commit does not count, and
it counts listers through `LeafSummary` instead of scanning per
proposal. The receiver's own `supportedCustomProposalTypes` check is
separate and still applies. External commits carry no custom
proposals at all. `filterPendingProposals` applies both rules to
pending custom proposals, passing the pre-commit tree and the kept
Removes' leaf indices, so a committer never builds a commit its own
receivers refuse. A commit-time rule added for receivers needs the
matching drop in the filter, or a pending proposal wedges
`createCommit`.

## Commit-time checks run against the running tree

Proposal checks in `applyTreeMutations` (`src/client-state.ts`) run
against the tree as earlier proposals in the same commit have already
changed it, not the pre-commit `ratchetTree`; otherwise two proposals
in one commit can share a key or jointly break the credential rule and
leave a tree `joinGroup` refuses. A check comparing a leaf with the
one it replaces (an Update must rotate its key) belongs in the Update
loop, because `validateLeafNodeUpdateOrCommit` is also called by
`validateRatchetTree` on leaves already in the tree.

`validateRatchetTree` validates every leaf of a joined tree, so a
check in `validateLeafNodeCommon` that compares a leaf with the others
adds a field to `LeafSummary` (`summarizeLeaves`, built once per tree)
rather than calling `tree.some`, or joining goes quadratic.
`verifyParentHashes` and `treeHashRoot` share the cached subtree
hashes (see [tree-and-secrets.md](tree-and-secrets.md)), so validating
a joined tree warms the array the new state holds.

RFC 9420 applies a commit's GroupContextExtensions proposal first, so
`applyProposals` derives the post-GCE context once
(`groupContextAfterExtensions`) and returns it on the `memberCommit`
result as `groupContext`. Every leaf the commit introduces -- Adds,
Updates, the committer's UpdatePath leaf on both send and receive --
is validated against that value; a new leaf check takes it from there,
not from `state.groupContext`.

## Leaves and credentials

Credential-type support in `validateLeafNodeCommon` is pairwise (RFC
9420 7.3): every member's `capabilities.credentials` lists the new
leaf's credential type, *and* the new leaf's list covers every
member's. A new credential type widens `defaultCapabilities` too, or
its first leaf is rejected by its own peers. No tree breaks one
direction alone, so a join-time test cannot tell them apart;
`test/validation/credential-capability-floor.ts` isolates the second
direction through an Update and an Add.

Every leaf replacement shows the `AuthenticationService` the replaced
credential as `priorCredential`. `validateLeafNodeUpdateOrCommit` reads
it from the tree by default, which is wrong for an external resync
(its Remove has already blanked the leaf), so the removed credential
travels on the `externalCommit` result and is passed in explicitly. A
new path that removes a leaf before validating its replacement does
the same.

`generateKeyPackage` keeps two extension lists: the `extensions`
argument is the KeyPackage's own and never reaches the tree; the leaf
node's list is the `leafExtensions` option, empty by default. A test
needing an extension on a member's leaf passes it through the option.

A commit that rotates the committer's signature key
(`CreateCommitOptions.leafNodePatch`) is signed by two keys: the
FramedContent with the *old* key, because receivers verify it against
their pre-commit tree; the UpdatePath leaf, the Welcome's GroupInfo
and everything after with the new one. `createCommit` validates its
own leaf with `validateLeafNodeUpdateOrCommit` only when a patch is
given; `test/scenario/gce-committer-leaf-validation.ts` depends on
that to build a commit only the receiver refuses.

## HPKE and signature providers

Every peer HPKE public key entering state goes through
`validateHpkePublicKey` (`src/client-state.ts`): the low-order check,
then the provider import, mapping the import's throw to a
`ValidationError`. `validateLeafNodeCommon` calls it for every leaf's
encryption key and `validateKeyPackage` for the init key, so both
leaf validators take the HPKE handle beside the signature one. Parent
node keys on an UpdatePath or in a received tree do not go through it
yet.

`isLowOrderKemPublicKey` (`src/crypto/small-order.ts`) exists because
the HPKE provider imports a low-order X25519 key and fails only at
seal time; it answers false for every KEM but X25519 and X448.
`test/crypto/small-order-kem.ts` classifies every `KemAlgorithm` in a
`Record`, so a new KEM fails typecheck there until someone decides.

The two Ed25519 providers (WebCrypto and noble) must accept exactly the
same signatures, or a mixed group forks: noble verifies with
`zip215: false`, and both refuse small-order keys via
`src/crypto/small-order.ts`. A new signature provider or algorithm
needs the same and a case in `test/crypto/signature-interop.ts`. Leaf
validation checks the key before the signature, so a small-order or
wrong-length key fails as `ValidationError`, not
`CryptoVerificationError`.

Every provider's `verify` returns `false`, never throws, for a peer key
or signature of the wrong length: `hasSignatureLengths`
(`src/crypto/signature.ts`) runs before the dependency, which throws
`RangeError` (noble) or `DataError` (WebCrypto) otherwise. DER P-curve
signatures have no fixed length and are left to noble, which returns
`false`. A new algorithm needs a row in `SIGNATURE_LENGTHS` and in
`SIGNATURE_ENCODING` in `test/crypto/signature.ts`; typecheck fails
until both exist. Never wrap `verify` in a catch-all: it would turn a
bug here into a failed signature.

Both providers share one noble signer:
`noble/make-noble-signature-impl.ts` re-exports `default/`'s. noble
2.x refuses a P-curve private key shorter than the field length (what
a source trimming leading zeros produces), so `sign` goes through
`withFieldLengthKey` to left-pad a copy it owns and wipes. A new
P-curve needs the same wrapper and a row in `pCurves` in
`test/crypto/signature.ts`.

## Ciphersuite code points

The post-quantum code points in `src/crypto/ciphersuite.ts` (`0xf007`
to `0xf018`) are ts-mls 2.x's, so a post-quantum group can mix the two
implementations; they follow ts-mls and are never renumbered here.
`GroupContext` encodes the code point, so renumbering breaks every
existing group. Both tables in that file change together, and
`test/helpers/ciphersuite-code-points.ts` pins every code point by
hand; a new suite adds a line there too, or `test/ciphersuite.ts`
fails. It also needs a place in `BY_COST` in
`test/helpers/suite-filter.ts`: that list is not typed exhaustively,
so a missing suite typechecks and only fails `test/suite-filter.ts`
and every `shard:i/n` run. `ATTACHMENT_COMPONENT_ID` is
also `0xF001`, in an unrelated registry.

## Extensions and decoding

`Extension.extensionData` is always the extension's wire bytes; an
extension whose RFC body is a struct is encoded and decoded at its use
site. `external_pub` is `opaque<V>`: written with `encodeVarLenData`,
read only through `decodeExternalPub` (`src/create-commit.ts`), which
refuses trailing bytes and maps the codec's throw to a
`ValidationError`. Two copies of this package agree on any framing, so
only a test building the bytes by hand to the RFC catches a framing
bug. A test that edits a GroupInfo extension re-signs with
`signGroupInfo` so the refusal is the extension's, not the signature's
(`test/validation/external-pub-length-prefix.ts`).

A code point a peer only *advertises* is decoded openly; one the
package *acts on* is decoded strictly. Every `Capabilities` list goes
through the open-enum helpers, so an unknown value decodes and
re-encodes to the same signed bytes. The version fields of
`MLSMessage`, KeyPackage and GroupContext use the strict
`decodeProtocolVersion`; the capabilities list has its own type,
`CapabilityProtocolVersion` (`src/protocol-version.ts`). Keep the
strict one strict.

## Joining

`joinGroup` is a thin wrapper over `joinGroupWithGroupInfo`, which also
returns the verified GroupInfo. A new join-time check goes in
`joinGroupWithGroupInfo`, so both entry points get it.

`validateExternalSenders` has three callers, and a new way of entering
a group adds a fourth: `createGroup` (the extension it is handed),
`joinGroup` (the Welcome's GroupInfo), `joinGroupExternal` (the
GroupInfo it commits against). A GCE proposal reaches it through
`validateProposals`.

A branch Welcome (`joinGroupFromBranch`) is accepted only when every
new leaf matches an old one, by
`KeyPackageEqualityConfig.compareLeafNodes` or else by signature key;
a branching test builds
each member's KeyPackage with `sameSignerKeyPackage`
(`test/helpers/same-signer-key-package.ts`). `joinGroup`'s continuity
checks run only over the resumption PSKs a Welcome carries, so a
resumption wrapper passes `expectedResumption` (`'branch'` or
`'reinit'`); without it the Welcome joins as an ordinary invitation.
For a Welcome with a chosen PSK list, commit PSK proposals from
`makeResumptionPsk` into a fresh group with
`makePskIndex(oldState, {})` as the index, as `welcomeWithPsks` in
`test/validation/branch-welcome.ts` does.

## The receive path

`src/process-messages.ts` has two state guards, and a new receive path
needs both. `throwIfRemovedFromGroup` refuses everything, at the top.
`throwIfSuspendedPendingReinit` runs once the message's epoch and
content type are read from the envelope, before any decrypt, because
application messages from earlier epochs must still decrypt after a
ReInit. Its test needs a sender ignoring its own suspension: copy the
sender's post-ReInit state with `groupActiveState` set to `active`
(`test/scenario/reinit-suspended-receive.ts`), leaving the receiver's
state alone.

`ProcessMessageResult` names the sender: `sender` on an application
message, `committer` on an accepted commit (`AuthenticatedSender`). A
new result branch carrying peer content carries its sender too, and
demo code attributes by these fields, not by transport metadata.

The incoming-message callback defaults to
`defaultIncomingMessageCallback`, which rejects a
`new_member_proposal`; a test relying on a self-signed Add
(`proposeAddExternal`) passes `acceptAll`. The callback's `commit`
argument carries `committer`, computed before it runs; a new commit
path builds it first (for an external commit, from the joiner's new
leaf). `ProposalWithSender` carries `senderType`, so anything building
one, including a test calling `addUnappliedProposal`, supplies it.
