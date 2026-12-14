import type { Decoder } from './codec/tls-decoder.js'
import { mapDecoders } from './codec/tls-decoder.js'
import type { Encoder } from './codec/tls-encoder.js'
import { contramapEncoders } from './codec/tls-encoder.js'
import { decodeVarLenData, encodeVarLenData } from './codec/variable-length.js'
import type { Hash } from './crypto/hash.js'
import { InternalError } from './mls-error.js'
import type { Node, RatchetTree } from './ratchet-tree.js'
import { findFirstNonBlankAncestor, resolution } from './ratchet-tree.js'
import { treeHash, treeHashWithoutLeaves } from './tree-hash.js'
import type {
    LeafIndex,
    NodeIndex
} from './treemath.js'
import {
    isLeaf,
    leafRange,
    leafToNodeIndex,
    leafWidth,
    left,
    right,
    root,
    toLeafIndex,
    toNodeIndex,
} from './treemath.js'

import { constantTimeEqual } from './util/constant-time-compare.js'

export interface ParentHashInput {
    encryptionKey:Uint8Array
    parentHash:Uint8Array
    originalSiblingTreeHash:Uint8Array
}

export const encodeParentHashInput:Encoder<ParentHashInput> = contramapEncoders(
    [encodeVarLenData, encodeVarLenData, encodeVarLenData],
    (i) => [i.encryptionKey, i.parentHash, i.originalSiblingTreeHash] as const,
)

export const decodeParentHashInput:Decoder<ParentHashInput> = mapDecoders(
    [decodeVarLenData, decodeVarLenData, decodeVarLenData],
    (encryptionKey, parentHash, originalSiblingTreeHash) => ({
        encryptionKey,
        parentHash,
        originalSiblingTreeHash,
    }),
)

function sameNodeIndexSet (a:NodeIndex[], b:NodeIndex[]):boolean {
    if (a.length !== b.length) return false
    const setA = new Set(a)
    return b.every((n) => setA.has(n))
}

/**
 * RFC 9420 SS7.9.2: the parent hash of D is valid with respect to P only if,
 * in addition to the hash-chain match, D is in the resolution of C (the
 * child of P on D's side), and the intersection of P's unmerged_leaves with
 * the subtree under C equals the resolution of C with D removed. This rules
 * out a tree where P claims a node as unmerged that was never actually part
 * of D's original UpdatePath resolution -- a way to smuggle in an
 * attacker-known key without being assigned a leaf under it.
 */
function satisfiesResolutionCriterion (
    tree:RatchetTree,
    d:NodeIndex,
    p:NodeIndex,
    c:NodeIndex,
):boolean {
    const parentNode = tree[p]
    if (parentNode === undefined || parentNode.nodeType !== 'parent') return false

    const resolutionOfC = resolution(tree, c)
    if (!resolutionOfC.includes(d)) return false

    const [lo, hi] = leafRange(c)
    const unmergedUnderC = parentNode.parent.unmergedLeaves
        .filter((leafIndex) => leafIndex >= lo && leafIndex <= hi)
        .map((leafIndex) => leafToNodeIndex(toLeafIndex(leafIndex)))

    const resolutionOfCWithoutD = resolutionOfC.filter((n) => n !== d)

    return sameNodeIndexSet(unmergedUnderC, resolutionOfCWithoutD)
}

/**
 * RFC 9420 SS7.9.2: every non-blank parent node is covered by exactly one
 * parent-hash chain. One call reads one tree, so the subtree hashes and the
 * parent hash of each node are computed once and shared by every chain that
 * passes through it. The subtree hashes stay cached against `tree` (see
 * `treeHash`), so a tree-hash check of the same tree reuses them.
 */
export async function verifyParentHashes (
    tree:RatchetTree,
    h:Hash,
):Promise<boolean> {
    const parentNodes:number[] = []
    for (const [index, node] of tree.entries()) {
        if (node?.nodeType === 'parent') parentNodes.push(index)
    }

    if (parentNodes.length === 0) return true

    const coverage = await parentHashCoverage(tree, h)

    return parentNodes.every((index) => coverage.get(index) === 1)
}

/**
 * Traverse tree from bottom up, counting for each non-blank parent node the
 * chains that cover it
 */
async function parentHashCoverage (
    tree:RatchetTree,
    h:Hash,
):Promise<Map<number, number>> {
    const coverage = new Map<number, number>()
    const parentHashes = new Map<
        NodeIndex,
        Promise<[Uint8Array, NodeIndex | undefined]>
    >()
    const memoizedParentHash = (nodeIndex:NodeIndex) => {
        let result = parentHashes.get(nodeIndex)
        if (result === undefined) {
            result = calculateParentHash(tree, nodeIndex, h)
            parentHashes.set(nodeIndex, result)
        }
        return result
    }

    const rootIndex = root(leafWidth(tree.length))

    for (const [index, node] of tree.entries()) {
        if (node === undefined || !isLeaf(toNodeIndex(index))) continue

        let currentIndex = toNodeIndex(index)

        while (currentIndex !== rootIndex) {
            const currentNode = tree[currentIndex]

            // defense in depth: currentIndex should always be either the
            // leaf we started from or a parentHashNodeIndex produced
            // below (always non-blank, or the root), so this should be
            // unreachable -- but if it ever is, advance to the nearest
            // non-blank ancestor via findFirstNonBlankAncestor instead of
            // looping in place on a blank node forever.
            if (currentNode === undefined) {
                currentIndex = findFirstNonBlankAncestor(tree, currentIndex)
                continue
            }

            // a node with no parent hash (a key-package leaf) starts no
            // chain, so there is nothing to compute for it
            const expectedParentHash = getParentHash(currentNode)
            if (expectedParentHash === undefined) break

            // parentHashNodeIndex is the node index where the nearest
            // non blank ancestor was
            const [parentHash, parentHashNodeIndex] =
                await memoizedParentHash(currentIndex)

            if (parentHashNodeIndex === undefined) {
                throw new InternalError(
                    'Reached root before completing parent hash coeverage')
            }

            const cIndex = currentIndex < parentHashNodeIndex
                ? left(parentHashNodeIndex)
                : right(parentHashNodeIndex)

            if (
                constantTimeEqual(parentHash, expectedParentHash) &&
                satisfiesResolutionCriterion(
                    tree, currentIndex, parentHashNodeIndex, cIndex)
            ) {
                coverage.set(
                    parentHashNodeIndex,
                    (coverage.get(parentHashNodeIndex) ?? 0) + 1,
                )
            } else {
                // skip to next leaf
                break
            }

            currentIndex = parentHashNodeIndex
        }
    }

    return coverage
}

function getParentHash (node:Node):Uint8Array | undefined {
    if (node.nodeType === 'parent') return node.parent.parentHash
    else if (node.leaf.leafNodeSource === 'commit') return node.leaf.parentHash
}

/**
 * Calculcates parent hash for a given node or leaf and returns the node index of the parent or undefined if the given node is the root node.
 */
export async function calculateParentHash (
    tree:RatchetTree,
    nodeIndex:NodeIndex,
    h:Hash,
):Promise<[Uint8Array, NodeIndex | undefined]> {
    const rootIndex = root(leafWidth(tree.length))
    if (nodeIndex === rootIndex) {
        return [new Uint8Array(), undefined]
    }

    const parentNodeIndex = findFirstNonBlankAncestor(tree, nodeIndex)

    const parentNode = tree[parentNodeIndex]

    if (parentNodeIndex === rootIndex && parentNode === undefined) {
        return [new Uint8Array(), parentNodeIndex]
    }

    const siblingIndex = nodeIndex < parentNodeIndex ? right(parentNodeIndex) : left(parentNodeIndex)

    if (parentNode === undefined || parentNode.nodeType === 'leaf') { throw new InternalError('Expected non-blank parent Node') }

    const unmerged = parentNode.parent.unmergedLeaves as LeafIndex[]

    // with no unmerged leaves the original sibling is the sibling as it
    // stands, so its hash is the one cached against `tree`; otherwise
    // only what the unmerged leaves change is rehashed, uncached
    const originalSiblingTreeHash = unmerged.length === 0 ?
        await treeHash(tree, siblingIndex, h) :
        await treeHashWithoutLeaves(tree, siblingIndex, unmerged, h)

    const input = {
        encryptionKey: parentNode.parent.hpkePublicKey,
        parentHash: parentNode.parent.parentHash,
        originalSiblingTreeHash,
    }

    return [await h.digest(encodeParentHashInput(input)), parentNodeIndex]
}
