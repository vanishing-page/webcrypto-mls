import type { Decoder } from './codec/tls-decoder.js'
import { mapDecoders } from './codec/tls-decoder.js'
import type { Encoder } from './codec/tls-encoder.js'
import { contramapEncoders } from './codec/tls-encoder.js'
import { decodeVarLenData, decodeVarLenType, encodeVarLenData, encodeVarLenType } from './codec/variable-length.js'
import type { CiphersuiteImpl } from './crypto/ciphersuite.js'
import type { Hash } from './crypto/hash.js'
import type { PrivateKey } from './crypto/hpke.js'
import { encryptWithLabel } from './crypto/hpke.js'
import { deriveSecret } from './crypto/kdf.js'
import type { SignatureSecretKey } from './crypto/signature.js'
import type { GroupContext } from './group-context.js'
import { encodeGroupContext } from './group-context.js'
import type {
    LeafNodeCommit,
    LeafNodeTBSCommit
} from './leaf-node.js'
import {
    decodeLeafNodeCommit,
    encodeLeafNode,
    signLeafNodeCommit,
} from './leaf-node.js'
import type { ResolvedLeafNodePatch } from './leaf-node-patch.js'
import { calculateParentHash } from './parent-hash.js'
import type { RatchetTree } from './ratchet-tree.js'
import {
    filteredDirectPathAndCopathResolution,
    getHpkePublicKey
} from './ratchet-tree.js'
import { carryTreeHashes, treeHashRoot } from './tree-hash.js'
import type { LeafIndex, NodeIndex } from './treemath.js'
import { isAncestor, leafToNodeIndex } from './treemath.js'
import { constantTimeEqual } from './util/constant-time-compare.js'
import type { HPKECiphertext } from './hpke-ciphertext.js'
import { decodeHpkeCiphertext, encodeHpkeCiphertext } from './hpke-ciphertext.js'
import { InternalError, ValidationError } from './mls-error.js'

export interface UpdatePathNode {
    hpkePublicKey:Uint8Array
    encryptedPathSecret:HPKECiphertext[]
}

export const encodeUpdatePathNode:Encoder<UpdatePathNode> = contramapEncoders(
    [encodeVarLenData, encodeVarLenType(encodeHpkeCiphertext)],
    (node) => [node.hpkePublicKey, node.encryptedPathSecret] as const,
)

export const decodeUpdatePathNode:Decoder<UpdatePathNode> = mapDecoders(
    [decodeVarLenData, decodeVarLenType(decodeHpkeCiphertext)],
    (hpkePublicKey, encryptedPathSecret) => ({ hpkePublicKey, encryptedPathSecret }),
)

export interface UpdatePath {
    leafNode:LeafNodeCommit
    nodes:UpdatePathNode[]
}

export const encodeUpdatePath:Encoder<UpdatePath> = contramapEncoders(
    [encodeLeafNode, encodeVarLenType(encodeUpdatePathNode)],
    (path) => [path.leafNode, path.nodes] as const,
)

export const decodeUpdatePath:Decoder<UpdatePath> = mapDecoders(
    [decodeLeafNodeCommit, decodeVarLenType(decodeUpdatePathNode)],
    (leafNode, nodes) => ({ leafNode, nodes }),
)

export interface PathSecret {
    nodeIndex:number
    secret:Uint8Array
    sendTo:number[]
}

/**
 * Zeroizes every PathSecret's secret in a PathSecret[] in place. Call only
 * once every consumer of these secrets (deriving the commit secret,
 * deriving private keys) has already run.
 */
export function zeroPathSecretsArray (pathSecrets:PathSecret[]):void {
    for (const p of pathSecrets) p.secret.fill(0)
}

export function filterNewLeaves (resolution:NodeIndex[], excludeNodes:NodeIndex[]):NodeIndex[] {
    const set = new Set(excludeNodes)
    return resolution.filter((i) => !set.has(i))
}

// at most this many HPKE encryptions run at once when building an
// UpdatePath, so a large group does not start one per member together
const MAX_CONCURRENT_ENCRYPTIONS = 512

/**
 * Builds the sender's UpdatePath and the tree it produces. Also returns
 * the new tree's hash, which the caller needs for the next epoch's group
 * context and must not compute a second time.
 */
export async function createUpdatePath (
    originalTree:RatchetTree,
    senderLeafIndex:LeafIndex,
    groupContext:GroupContext,
    signaturePrivateKey:SignatureSecretKey,
    cs:CiphersuiteImpl,
    excludeNodes:NodeIndex[] = [],
    // changes to the sender's own leaf; its new signature key, if any,
    // signs the leaf, since peers verify the leaf against the key it carries
    patch:ResolvedLeafNodePatch = {},
):Promise<[
    RatchetTree,
    UpdatePath,
    PathSecret[],
    PrivateKey,
    Uint8Array,
]> {
    const senderNodeIndex = leafToNodeIndex(senderLeafIndex)
    const originalLeafNode = originalTree[senderNodeIndex]
    if (originalLeafNode === undefined || originalLeafNode.nodeType === 'parent') { throw new InternalError('Expected non-blank leaf node') }

    const pathSecret = cs.rng.randomBytes(cs.kdf.size)

    const leafNodeSecret = await deriveSecret(pathSecret, 'node', cs.kdf)
    const leafKeypair = await cs.hpke.deriveKeyPair(leafNodeSecret)
    leafNodeSecret.fill(0)

    // exclude leaves added by this commit from each copath resolution: new
    // members receive their path secret via the Welcome, not via the
    // UpdatePath, and receivers already exclude these nodes when locating
    // their ciphertext (see applyUpdatePathSecret), so the sender's
    // encrypted_path_secret vector must match that same filtered length/order
    const fdp = filteredDirectPathAndCopathResolution(senderLeafIndex, originalTree).map(
        ({ nodeIndex, resolution }) => ({ nodeIndex, resolution: filterNewLeaves(resolution, excludeNodes) }),
    )

    // one copy, owned by this call: every write below replaces a slot of
    // this array with a new node and never touches a node object that
    // the input tree, still held by the caller, shares with it
    const tree = originalTree.slice()
    // seeded before the first parent hash, which hashes the copath
    // subtrees: they are the same in both arrays, and only the sender's
    // leaf and direct path, which the cache leaves out, are written below
    carryTreeHashes(originalTree, tree, [senderLeafIndex])

    const ps = await applyInitialTreeUpdate(
        fdp,
        pathSecret,
        senderLeafIndex,
        tree,
        cs,
    )

    await insertParentHashes(fdp, tree, cs)

    const leafParentHash = await calculateParentHash(
        tree,
        senderNodeIndex,
        cs.hash,
    )

    const updatedLeafNodeTbs:LeafNodeTBSCommit = {
        leafNodeSource: 'commit',
        hpkePublicKey: await cs.hpke.exportPublicKey(leafKeypair.publicKey),
        extensions: patch.extensions ?? originalLeafNode.leaf.extensions,
        capabilities:
            patch.capabilities ?? originalLeafNode.leaf.capabilities,
        credential: patch.credential ?? originalLeafNode.leaf.credential,
        signaturePublicKey:
            patch.signature?.publicKey ??
            originalLeafNode.leaf.signaturePublicKey,
        parentHash: leafParentHash[0],
        info: { leafNodeSource: 'commit', groupId: groupContext.groupId, leafIndex: senderLeafIndex },
    }

    const updatedLeafNode = await signLeafNodeCommit(
        updatedLeafNodeTbs,
        patch.signature?.signKey ?? signaturePrivateKey,
        cs.signature,
    )

    tree[senderNodeIndex] = { nodeType: 'leaf', leaf: updatedLeafNode }

    const updatedTreeHash = await treeHashRoot(tree, cs.hash)

    const updatedGroupContext:GroupContext = {
        ...groupContext,
        treeHash: updatedTreeHash,
        epoch: groupContext.epoch + 1n,
    }

    // we have to remove the leaf secret since we don't send it to anyone
    const pathSecretsToDistribute = ps.slice(0, ps.length - 1).reverse()

    // we have to pass the old tree here since the receiver won't have the updated public keys yet
    const updatePathNodes = await encryptSecretsForPath(
        pathSecretsToDistribute,
        originalTree,
        tree,
        updatedGroupContext,
        cs,
    )

    const updatePath:UpdatePath = { leafNode: updatedLeafNode, nodes: updatePathNodes }

    // when the sender's leaf is also the tree root (e.g. they are the sole
    // remaining member after a Remove), the filtered direct path is empty
    // and there is no parent node to distribute a secret to. The freshly
    // generated secret still has to seed the commit secret so it is not a
    // predictable constant that a removed member could reconstruct.
    const pathSecrets = pathSecretsToDistribute.length > 0 ? pathSecretsToDistribute : [ps[0]!]

    return [
        tree,
        updatePath,
        pathSecrets,
        leafKeypair.privateKey,
        updatedTreeHash,
    ] as const
}

/**
 * Encrypts each path secret to its copath resolution. The group context
 * is encoded once for the whole path, and the encryptions run in batches
 * of at most MAX_CONCURRENT_ENCRYPTIONS, in wire order.
 */
async function encryptSecretsForPath (
    pathSecrets:PathSecret[],
    originalTree:RatchetTree,
    updatedTree:RatchetTree,
    updatedGroupContext:GroupContext,
    cs:CiphersuiteImpl,
):Promise<UpdatePathNode[]> {
    const context = encodeGroupContext(updatedGroupContext)

    const jobs = pathSecrets.flatMap((pathSecret) => {
        return pathSecret.sendTo.map((nodeIndex) => ({
            secret: pathSecret.secret,
            recipientKey: getHpkePublicKey(originalTree[nodeIndex]!),
        }))
    })

    const ciphertexts:HPKECiphertext[] = []
    for (
        let start = 0;
        start < jobs.length;
        start += MAX_CONCURRENT_ENCRYPTIONS
    ) {
        const batch = jobs.slice(start, start + MAX_CONCURRENT_ENCRYPTIONS)
        const encrypted = await Promise.all(batch.map(async (job) => {
            const { ct, enc } = await encryptWithLabel(
                await cs.hpke.importPublicKey(job.recipientKey),
                'UpdatePathNode',
                context,
                job.secret,
                cs.hpke,
            )
            return { ciphertext: ct, kemOutput: enc }
        }))
        ciphertexts.push(...encrypted)
    }

    let offset = 0
    return pathSecrets.map((pathSecret) => {
        const count = pathSecret.sendTo.length
        const node:UpdatePathNode = {
            hpkePublicKey: getHpkePublicKey(
                updatedTree[pathSecret.nodeIndex]!
            ),
            encryptedPathSecret: ciphertexts.slice(offset, offset + count),
        }
        offset += count
        return node
    })
}

/**
 * Writes the parent hash of each node on the filtered direct path into
 * `tree`, root first. `tree` must be an array the caller owns.
 */
async function insertParentHashes (
    fdp:{ resolution:NodeIndex[]; nodeIndex:NodeIndex }[],
    tree:RatchetTree,
    cs:CiphersuiteImpl,
):Promise<void> {
    for (const { nodeIndex } of fdp.slice().reverse()) {
        const parentHash = await calculateParentHash(tree, nodeIndex, cs.hash)
        const currentNode = tree[nodeIndex]
        if (currentNode === undefined || currentNode.nodeType === 'leaf') {
            throw new InternalError('Expected non-blank parent node')
        }
        tree[nodeIndex] = {
            nodeType: 'parent',
            parent: { ...currentNode.parent, parentHash: parentHash[0] },
        }
    }
}

/**
 * Writes the new public key derived from a single secret into each node
 * of the update path, in `tree`, which must be an array the caller owns,
 * and returns the secrets along the path, root to leaf.
 */
async function applyInitialTreeUpdate (
    fdp:{ resolution:number[]; nodeIndex:number }[],
    pathSecret:Uint8Array,
    senderLeafIndex:LeafIndex,
    tree:RatchetTree,
    cs:CiphersuiteImpl,
):Promise<PathSecret[]> {
    const pathSecrets:PathSecret[] = [{
        secret: pathSecret,
        nodeIndex: leafToNodeIndex(senderLeafIndex),
        sendTo: [],
    }]
    for (const { nodeIndex, resolution } of fdp) {
        const lastPathSecret = pathSecrets[0]!
        const nextPathSecret = await deriveSecret(
            lastPathSecret.secret,
            'path',
            cs.kdf,
        )
        const nextNodeSecret = await deriveSecret(
            nextPathSecret,
            'node',
            cs.kdf,
        )
        const { publicKey } = await cs.hpke.deriveKeyPair(nextNodeSecret)
        nextNodeSecret.fill(0)

        tree[nodeIndex] = {
            nodeType: 'parent',
            parent: {
                hpkePublicKey: await cs.hpke.exportPublicKey(publicKey),
                parentHash: new Uint8Array(),
                unmergedLeaves: [],
            },
        }

        pathSecrets.unshift({
            nodeIndex,
            secret: nextPathSecret,
            sendTo: resolution,
        })
    }
    return pathSecrets
}

export async function applyUpdatePath (
    tree:RatchetTree,
    senderLeafIndex:LeafIndex,
    path:UpdatePath,
    h:Hash,
    // the leaves this commit adds, left out of each copath resolution as
    // the sender leaves them out (see createUpdatePath)
    excludeNodes:NodeIndex[],
    isExternal:boolean = false,
):Promise<RatchetTree> {
    // if this is an external commit, the leaf node did not exist prior
    if (!isExternal) {
        const leafToUpdate = tree[leafToNodeIndex(senderLeafIndex)]

        if (leafToUpdate === undefined || leafToUpdate.nodeType === 'parent') { throw new InternalError('Leaf node not defined or is parent') }

        const leafNodePublicKeyNotNew = constantTimeEqual(leafToUpdate.leaf.hpkePublicKey, path.leafNode.hpkePublicKey)

        if (leafNodePublicKeyNotNew) { throw new ValidationError("Public key in the LeafNode is the same as the committer's current leaf node") }
    }

    // RFC 9420 SS7.6: the HPKEPublicKey values carried in an UpdatePath MUST
    // be distinct from every public key already present in the ratchet tree
    // -- leaf keys included, not just parent keys -- and distinct from each
    // other within the UpdatePath itself. Reusing a key lets whoever controls
    // it decrypt path secrets that were meant for a different node.
    const pathNodePublicKeysExistInTree = path.nodes.some((node) =>
        tree.some((treeNode) => {
            if (treeNode === undefined) return false
            const existingKey = treeNode.nodeType === 'parent' ?
                treeNode.parent.hpkePublicKey :
                treeNode.leaf.hpkePublicKey
            return constantTimeEqual(existingKey, node.hpkePublicKey)
        }),
    )

    if (pathNodePublicKeysExistInTree) { throw new ValidationError('Public keys in the UpdatePath may not appear in a node of the new ratchet tree') }

    const hasDuplicateKeyWithinPath = path.nodes.some((node, i) =>
        path.nodes.some((other, j) => i !== j && constantTimeEqual(node.hpkePublicKey, other.hpkePublicKey)),
    )

    if (hasDuplicateKeyWithinPath) { throw new ValidationError('Public keys in the UpdatePath must be distinct from each other') }

    // the committer's new leaf key is a node of the new tree too, so it
    // must not equal any key on its own UpdatePath either; the join-time
    // duplicate-key check would otherwise refuse the resulting tree
    const leafKeyOnPath = path.nodes.some((node) =>
        constantTimeEqual(node.hpkePublicKey, path.leafNode.hpkePublicKey))

    if (leafKeyOnPath) {
        throw new ValidationError(
            'LeafNode public key may not appear in the UpdatePath',
        )
    }

    const copy = tree.slice()
    // as in createUpdatePath: only the sender's leaf and direct path are
    // written below, and the carried cache holds neither
    carryTreeHashes(tree, copy, [senderLeafIndex])

    copy[leafToNodeIndex(senderLeafIndex)] = { nodeType: 'leaf', leaf: path.leafNode }

    const fdp = filteredDirectPathAndCopathResolution(senderLeafIndex, tree)

    if (path.nodes.length !== fdp.length) {
        throw new ValidationError('Invalid length of UpdatePath')
    }

    // every node, not only the one this receiver decrypts from: a member
    // that checked only its own node would accept a path short in another
    // member's subtree that the other member refuses, forking the group
    for (const [i, { resolution }] of fdp.entries()) {
        const expected = filterNewLeaves(resolution, excludeNodes).length
        if (path.nodes[i]!.encryptedPathSecret.length !== expected) {
            throw new ValidationError(
                'UpdatePathNode encrypted_path_secret count does not ' +
                'match the copath resolution',
            )
        }
    }

    const reverseFilteredDirectPath = fdp.map((n) => n.nodeIndex).reverse()

    // need to call .slice here so as not to mutate the original
    const reverseUpdatePath = path.nodes.slice().reverse()

    for (const [level, nodeIndex] of reverseFilteredDirectPath.entries()) {
        const parentHash = await calculateParentHash(copy, nodeIndex, h)

        copy[nodeIndex] = {
            nodeType: 'parent',
            parent: { hpkePublicKey: reverseUpdatePath[level]!.hpkePublicKey, unmergedLeaves: [], parentHash: parentHash[0] },
        }
    }

    const leafParentHash = await calculateParentHash(copy, leafToNodeIndex(senderLeafIndex), h)

    if (!constantTimeEqual(leafParentHash[0], path.leafNode.parentHash)) { throw new ValidationError('Parent hash did not match the UpdatePath') }

    return copy
}

export function firstCommonAncestor (tree:RatchetTree, leafIndex:LeafIndex, senderLeafIndex:LeafIndex):NodeIndex {
    const fdp = filteredDirectPathAndCopathResolution(senderLeafIndex, tree)

    for (const { nodeIndex } of fdp) {
        if (isAncestor(leafToNodeIndex(leafIndex), nodeIndex, tree.length)) {
            return nodeIndex
        }
    }

    throw new ValidationError('Could not find common ancestor')
}

export function firstMatchAncestor (
    tree:RatchetTree,
    leafIndex:LeafIndex,
    senderLeafIndex:LeafIndex,
    path:UpdatePath,
):{ nodeIndex:NodeIndex; resolution:NodeIndex[]; updateNode:UpdatePathNode | undefined } {
    const fdp = filteredDirectPathAndCopathResolution(senderLeafIndex, tree)

    for (const [n, { nodeIndex, resolution }] of fdp.entries()) {
        if (isAncestor(leafToNodeIndex(leafIndex), nodeIndex, tree.length)) {
            return { nodeIndex, resolution, updateNode: path.nodes[n] }
        }
    }

    throw new ValidationError('Could not find common ancestor')
}
