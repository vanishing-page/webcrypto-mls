# Tree arrays, state, and secrets

Read before writing into a ratchet-tree array, adding a new epoch
transition or `ClientState` field, or wiping, storing or deriving a
secret. The rules here fail silently: a breach forks the group or
leaks a key rather than throwing.

## Tree index arithmetic

Reuse `root`, `left`, `right`, `leafWidth`, `isLeaf` and
`nodeToLeafIndex` from `src/treemath.ts` for every index calculation.
A leaf index that disagrees with the tree retargets a removal at the
wrong member.

## Zeroization ownership

`fill(0)` only a buffer the current call allocated. `ClientState` is
functional: node objects are shared across state versions by
`updateArray`, and the caller still holds the state an operation was
given, so wiping an input buffer corrupts a live state. Where a
function cannot tell, ownership is passed explicitly (`ownsSecret` in
`src/secret-tree.ts`). A secret merely dropped from a record goes to
the garbage collector untouched.

Dropped secrets are still reported. Every result carrying a new state
carries `consumed`, computed by `consumedSecrets` (`src/consumed.ts`)
as a difference of the two states' secret fields, so the application
can wipe them after persisting. A new secret field in `ClientState`
joins that walk. `test/validation/consumed-buffers.ts` defines
"secret" by exclusion, so a field the walk misses fails it; a new
*public* field goes into that test's `publicRecord` instead.

`createCommit` has a second exit, for a commit the delivery service
rejects. `newStateOnReject` is the input state spread with the secret
tree `protectCommit` returned (the handshake ratchet advanced past the
commit's generation, or the input's own tree for a public message), so
the input state itself must not send again after a private commit.
`consumedOnReject` is `droppedSecrets([state, newState],
newStateOnReject, supplied)`: everything either dropped state holds that
the kept one does not, minus a caller-supplied `leafNodePatch` signature
key. A new secret field needs nothing extra here; it is covered by the
same walk. `checkRejectAndWipe` in `consumed-buffers.ts` holds the reject
path to the same exclusion rule as `consumed`.

The private key path bit twice. `mergePrivateKeyPaths` and
`pruneBlankedNodes` take `state.privatePath` as input, so they drop
superseded HPKE keys without wiping them, and both commit paths build
the merged path last: after the confirmation tag on receive, after
the Welcome on send. A test that a retained state survives has to
make the next commit need a key the first one superseded, or it
passes either way; `test/validation/prior-state-reuse.ts` builds a
four-leaf group where alice's commits reach charlie only through
node 5, the key any commit from leaf 3 rotates.

## Pending update keys

`ClientState.pendingUpdateKeys` (`src/pending-update-keys.ts`) holds
the private keys of the member's own Update proposals for one epoch,
and is absent when there are none. Every transition that leaves the
epoch drops it: the receive path spreads
`withoutPendingUpdateKeys(state)`, and `createCommit` builds a fresh
state literal without it. A new epoch transition that spreads
`...state` does the same, or a key outlives the proposal reference it
was stored under.

The commit that installs a key is the one listing that reference;
`processCommit` puts the key into the private path before path
decryption, since the committer encrypted to it. An Update whose
`LeafNodePatch` rotates the signature key also holds the new
`signaturePrivateKey` there. It becomes `state.signaturePrivateKey`
only in the installing commit's new state, so the proposer signs with
the key in the tree until then; the old key is then dropped, and
`consumed` lists it when it is bytes. The lifecycle in
`test/validation/consumed-buffers.ts` later branches with each
member's original signing key, so a rotation there belongs on an
Update that is dropped, not one that is installed.

## Writing into a tree array

Write only into an array this call allocated, and replace slots with
new nodes; never mutate a node object, because the copy shares every
untouched node with the caller's state. `createUpdatePath`
(`src/update-path.ts`) copies the input tree once and
`createSecretTree` allocates its own, and each replaces slots in
place. A tree array the application hands in is copied on entry
(`joinGroupWithGroupInfo`, `joinGroupExternal`), because the
application may change its array and pass it again.

`createUpdatePath` returns the new tree's hash, as does the receive
path's `applyTreeUpdate`, so a commit hashes its tree once. A new
commit path takes the hash from there.

## The tree-hash cache

`treeHash` and `treeHashRoot` (`src/tree-hash.ts`) cache every subtree
hash in a module-private `WeakMap` keyed by the tree array (and by the
`Hash` object), and trust it on the next call with the same array.
`calculateParentHash` and `verifyParentHashes` hash sibling subtrees
through the same cache. The rule: **no node of a tree array is written
after a cached hash covers it** -- its own hash or any ancestor's. A
breach produces or accepts a wrong tree hash, and the group forks.

The in-place write sites today:

- `createUpdatePath`'s copy (`applyInitialTreeUpdate`,
  `insertParentHashes`, then the committer's leaf) and
  `applyUpdatePath`'s `copy` (the sender's leaf, then the filtered
  direct path, root first). Both seed the copy from the input tree
  through `carryTreeHashes`, minus the sender's leaf and direct path,
  right after the `slice()`, and both call `calculateParentHash`
  between writes on a copath subtree. That subtree holds neither the
  sender's leaf nor any node on its direct path -- the only nodes
  either function writes -- so the cached and written sets never
  overlap. The seed comes before the first parent hash: the sibling
  of the node under the root is half the tree, and a cold copy
  rehashes it on every commit.
- The mutation helpers in `src/ratchet-tree.ts` (`addLeafNode`,
  `updateLeafNode`, `removeLeafNode`, `removeLeaves`,
  `extendRatchetTree`) write into their own fresh `slice()` and hash
  nothing before returning it. `addLeafNode` (into a blank leaf),
  `updateLeafNode` and `removeLeafNode` then seed the new array's
  cache from the old one through `carryTreeHashes`, minus the changed
  leaf and its direct path. That is the only way a cache reaches a
  fresh array, and the changed-leaf list must cover every node the
  helper wrote. A helper that cannot name that set, or changes the
  width, leaves the array cold.

A new write site follows the same shape: either hash nothing until the
last write, or hash only subtrees it will not write.

`treeHashWithoutLeaves` hashes a tree that does not exist (the
`removeLeaves` copy), so it reads the cache for untouched subtrees but
caches nothing it recomputes. Any hash of a hypothetical tree follows
that rule. A subtree's hash does not depend on the tree's width, since
`left` and `right` ignore it and a node past the array end hashes as
blank, so condensing or extending a tree changes no subtree hash.
`getCipherSuite` mints a new `Hash` per call, so a state used with a
fresh impl starts cold -- correct, only slower.

## The epoch's encryptionSecret

`encryptionSecret` is not on `KeySchedule`. The derivation
(`initializeEpoch`, `deriveKeySchedule`, `deriveEpochKeys`) returns it
beside the schedule, and each caller passes it to `createSecretTree`
and zeroes it in the same call. It stays out of state, since it
regenerates every generation of the epoch.
`test/validation/encryption-secret-retention.ts` feeds every KDF-sized
buffer in a state to `createSecretTree` to catch a regression, so a
new way of entering an epoch belongs in that test.

`KeySchedule.applicationExportSecret` (`src/key-schedule.ts`) is a
sibling of the RFC 9420 Table 4 secrets, added for attachments; every
`KeySchedule` consumer sees it.

## AEAD keys and nonces

Every AEAD key/nonce pair in `src/message-protection.ts` and
`src/private-message.ts` is derived inside the function that uses it
and wiped in a `finally` around the AEAD call. The `finally` matters:
a forged ciphertext makes `decryptAead` reject, and a wipe placed
after the call would be skipped on exactly the path an attacker
controls.

## Retention limits

The limits in `KeyRetentionConfig` trim with `slice(-max)`, and
`slice(-0)` keeps everything. Every retention trimmer starts with
`if (max <= 0) return <empty>`, or a limit of 0 means "retain
forever". The two today are `removeOldGenerations`
(`src/secret-tree.ts`) and `removeOldHistoricalReceiverData`
(`src/client-state.ts`).
