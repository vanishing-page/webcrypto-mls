import type { Encoder } from './codec/tls-encoder.js'
import { contramapEncoder, contramapEncoders } from './codec/tls-encoder.js'
import type { Decoder } from './codec/tls-decoder.js'
import { flatMapDecoder, mapDecoder, mapDecoderOption } from './codec/tls-decoder.js'

import { decodeVarLenType, encodeVarLenType } from './codec/variable-length.js'
import { decodeNodeType, encodeNodeType } from './node-type.js'
import { decodeOptional, encodeOptional } from './codec/optional.js'
import type { ParentNode } from './parent-node.js'
import { encodeParentNode, decodeParentNode } from './parent-node.js'
import type {
    LeafIndex,
    NodeIndex
} from './treemath.js'
import {
    copath,
    directPath,
    isLeaf,
    isLeafIndexInRange,
    leafToNodeIndex,
    leafWidth,
    left,
    nodeToLeafIndex,
    parent,
    right,
    root,
    toLeafIndex,
    toNodeIndex,
} from './treemath.js'
import type { LeafNode } from './leaf-node.js'
import { encodeLeafNode, decodeLeafNode } from './leaf-node.js'
import { constantTimeEqual } from './util/constant-time-compare.js'
import { carryTreeHashes } from './tree-hash.js'
import { InternalError, ValidationError } from './mls-error.js'

// Type definitions used before defined - moved to top
type NodeParent = { nodeType:'parent'; parent:ParentNode }
type NodeLeaf = { nodeType:'leaf'; leaf:LeafNode }
export type Node = NodeParent | NodeLeaf

export type RatchetTree = (Node | undefined)[]

export const encodeNode:Encoder<Node> = (node) => {
    switch (node.nodeType) {
        case 'parent':
            return contramapEncoders(
                [encodeNodeType, encodeParentNode],
                (n:NodeParent) => [n.nodeType, n.parent] as const,
            )(node)
        case 'leaf':
            return contramapEncoders([encodeNodeType, encodeLeafNode], (n:NodeLeaf) => [n.nodeType, n.leaf] as const)(node)
    }
}

export const decodeNode:Decoder<Node> = flatMapDecoder(decodeNodeType, (nodeType):Decoder<Node> => {
    switch (nodeType) {
        case 'parent':
            return mapDecoder(decodeParentNode, (parent) => ({
                nodeType,
                parent,
            }))
        case 'leaf':
            return mapDecoder(decodeLeafNode, (leaf) => ({
                nodeType,
                leaf,
            }))
    }
})

export function getHpkePublicKey (n:Node):Uint8Array {
    switch (n.nodeType) {
        case 'parent':
            return n.parent.hpkePublicKey
        case 'leaf':
            return n.leaf.hpkePublicKey
    }
}

export function extendRatchetTree (tree:RatchetTree):RatchetTree {
    const lastIndex = tree.length - 1

    if (tree[lastIndex] === undefined) {
        throw new InternalError('The last node in the ratchet tree must be non-blank.')
    }

    // Compute the smallest full binary tree size >= current length
    const neededSize = nextFullBinaryTreeSize(tree.length)

    // Fill with `undefined` until tree has the needed size
    const copy = tree.slice()
    while (copy.length < neededSize) {
        copy.push(undefined)
    }

    return copy
}

// Compute the smallest 2^(d + 1) - 1 >= n
function nextFullBinaryTreeSize (n:number):number {
    let d = 0
    while ((1 << (d + 1)) - 1 < n) {
        d++
    }
    return (1 << (d + 1)) - 1
}

/**
 * If the tree has 2d leaves, then it has 2d+1 - 1 nodes.
 * The ratchet_tree vector logically has this number of entries, but the sender MUST NOT include blank nodes after the last non-blank node.
 * The receiver MUST check that the last node in ratchet_tree is non-blank, and then extend the tree to the right until it has a length of the form 2d+1 - 1, adding the minimum number of blank values possible.
 * (Obviously, this may be done "virtually", by synthesizing blank nodes when required, as opposed to actually changing the structure in memory.)
 */
export function stripBlankNodes (tree:RatchetTree):RatchetTree {
    let lastNonBlank = tree.length - 1
    while (lastNonBlank >= 0 && tree[lastNonBlank] === undefined) {
        lastNonBlank--
    }

    return tree.slice(0, lastNonBlank + 1)
}

export const encodeRatchetTree:Encoder<RatchetTree> = contramapEncoder(
    encodeVarLenType(encodeOptional(encodeNode)),
    stripBlankNodes,
)

/**
 * Every unmergedLeaves entry on a parent node must be a valid leaf index
 * for the tree it appears in -- otherwise treemath helpers keyed off that
 * index (directPath/copath/parent) can be handed an out-of-range or
 * negative node index derived from it. The decoder checks a decoded tree,
 * and ratchet-tree validation checks a tree that never went through it.
 */
export function unmergedLeavesInRange (tree:RatchetTree):boolean {
    return tree.every((node) => {
        if (node === undefined || node.nodeType !== 'parent') return true
        return node.parent.unmergedLeaves.every((leafIndex) =>
            isLeafIndexInRange(leafIndex, tree.length))
    })
}

export const decodeRatchetTree:Decoder<RatchetTree> = mapDecoderOption(
    decodeVarLenType(decodeOptional(decodeNode)),
    (nodes) => {
        // RFC 9420 12.4.3.3: the last node must be non-blank. This is
        // wire input, so an empty list or a trailing blank is a decode
        // failure here rather than the InternalError extendRatchetTree
        // raises for a caller bug.
        if (nodes[nodes.length - 1] === undefined) return undefined
        const tree = extendRatchetTree(nodes)
        return unmergedLeavesInRange(tree) ? tree : undefined
    },
)

export function findBlankLeafNodeIndex (tree:RatchetTree):NodeIndex | undefined {
    const nodeIndex = tree.findIndex((node, nodeIndex) => node === undefined && isLeaf(toNodeIndex(nodeIndex)))
    if (nodeIndex < 0) return undefined
    else return toNodeIndex(nodeIndex)
}

export function findBlankLeafNodeIndexOrExtend (tree:RatchetTree):NodeIndex {
    const blankLeaf = findBlankLeafNodeIndex(tree)
    return blankLeaf === undefined ? toNodeIndex(tree.length + 1) : blankLeaf
}

export function extendTree (tree:RatchetTree, leafNode:LeafNode):[RatchetTree, NodeIndex] {
    const newRoot = undefined
    const insertedNodeIndex = toNodeIndex(tree.length + 1)
    const newTree:RatchetTree = [
        ...tree,
        newRoot,
        { nodeType: 'leaf', leaf: leafNode },
        ...new Array<Node | undefined>(tree.length - 1),
    ]
    return [newTree, insertedNodeIndex]
}

export function addLeafNode (tree:RatchetTree, leafNode:LeafNode):[RatchetTree, NodeIndex] {
    const blankLeaf = findBlankLeafNodeIndex(tree)
    if (blankLeaf === undefined) {
        return extendTree(tree, leafNode)
    }

    const insertedLeafIndex = nodeToLeafIndex(blankLeaf)
    const dp = directPath(blankLeaf, leafWidth(tree.length))

    const copy = tree.slice()

    for (const nodeIndex of dp) {
        const node = tree[nodeIndex]
        if (node !== undefined) {
            const parentNode = node as NodeParent

            const updated:NodeParent = {
                nodeType: 'parent',
                parent: { ...parentNode.parent, unmergedLeaves: [...parentNode.parent.unmergedLeaves, insertedLeafIndex] },
            }
            copy[nodeIndex] = updated
        }
    }

    copy[blankLeaf] = { nodeType: 'leaf', leaf: leafNode }
    // the unmergedLeaves written above are on the new leaf's direct path
    carryTreeHashes(tree, copy, [insertedLeafIndex])

    return [copy, blankLeaf]
}

export function updateLeafNode (tree:RatchetTree, leafNode:LeafNode, leafIndex:LeafIndex):RatchetTree {
    const leafNodeIndex = leafToNodeIndex(leafIndex)
    const pathToBlank = directPath(leafNodeIndex, leafWidth(tree.length))

    const copy = tree.slice()

    for (const nodeIndex of pathToBlank) {
        const node = tree[nodeIndex]
        if (node !== undefined) {
            copy[nodeIndex] = undefined
        }
    }
    copy[leafNodeIndex] = { nodeType: 'leaf', leaf: leafNode }
    carryTreeHashes(tree, copy, [leafIndex])

    return copy
}

export function removeLeafNode (tree:RatchetTree, removedLeafIndex:LeafIndex) {
    const leafNodeIndex = leafToNodeIndex(removedLeafIndex)
    const pathToBlank = directPath(leafNodeIndex, leafWidth(tree.length))

    const copy = tree.slice()

    for (const nodeIndex of pathToBlank) {
        const node = tree[nodeIndex]
        if (node !== undefined) {
            copy[nodeIndex] = undefined
        }
    }
    copy[leafNodeIndex] = undefined

    // a Remove that narrows the tree changes its width, and the carry
    // then leaves the condensed tree cold
    const condensed = condenseRatchetTreeAfterRemove(copy)
    carryTreeHashes(tree, condensed, [removedLeafIndex])
    return condensed
}

/**
 * When the right subtree of the tree no longer has any non-blank nodes, it can be safely removed
 *
 * A Remove that blanks the last non-blank node leaves nothing to condense.
 * That is remotely triggerable -- a resync external join into a
 * single-member group asks for exactly this -- so it has to read as a
 * rejected message (`ValidationError`), not as a library bug
 * (`InternalError`, which is what `extendRatchetTree` would throw).
 */
function condenseRatchetTreeAfterRemove (tree:RatchetTree) {
    const stripped = stripBlankNodes(tree)

    if (stripped.length === 0) {
        throw new ValidationError('Cannot remove the only remaining leaf of a group')
    }

    return extendRatchetTree(stripped)
}

export function resolution (tree:(Node | undefined)[], nodeIndex:NodeIndex):NodeIndex[] {
    const node = tree[nodeIndex]

    if (node === undefined) {
        if (isLeaf(nodeIndex)) {
            return []
        }

        const l = left(nodeIndex)
        const r = right(nodeIndex)
        const leftRes = resolution(tree, l)
        const rightRes = resolution(tree, r)
        return [...leftRes, ...rightRes]
    }

    if (isLeaf(nodeIndex)) {
        return [nodeIndex]
    }

    const unmerged = node.nodeType === 'parent' ? node.parent.unmergedLeaves : []
    return [nodeIndex, ...unmerged.map((u) => leafToNodeIndex(toLeafIndex(u)))]
}

export function filteredDirectPath (leafIndex:LeafIndex, tree:RatchetTree):NodeIndex[] {
    const leafNodeIndex = leafToNodeIndex(leafIndex)
    const lWidth = leafWidth(tree.length)
    const cp = copath(leafNodeIndex, lWidth)
    // the filtered direct path of a leaf node L is the node's direct path,
    // with any node removed whose child on the copath of L has an empty resolution
    return directPath(leafNodeIndex, lWidth).filter((_nodeIndex, n) => resolution(tree, cp[n]!).length !== 0)
}

export function filteredDirectPathAndCopathResolution (
    leafIndex:LeafIndex,
    tree:RatchetTree,
):{ resolution:NodeIndex[]; nodeIndex:NodeIndex }[] {
    const leafNodeIndex = leafToNodeIndex(leafIndex)
    const lWidth = leafWidth(tree.length)
    const cp = copath(leafNodeIndex, lWidth)

    // the filtered direct path of a leaf node L is the node's direct path,
    // with any node removed whose child on the copath of L has an empty resolution
    return directPath(leafNodeIndex, lWidth).reduce(
        (acc, cur, n) => {
            const r = resolution(tree, cp[n]!)
            if (r.length === 0) return acc
            else return [...acc, { nodeIndex: cur, resolution: r }]
        },
        [] as { resolution:NodeIndex[]; nodeIndex:NodeIndex }[],
    )
}

export function removeLeaves (tree:RatchetTree, leafIndices:LeafIndex[]) {
    const copy = tree.slice()
    const removed = new Set<number>(leafIndices)
    function shouldBeRemoved (leafIndex:number):boolean {
        return removed.has(leafIndex)
    }
    for (const [i, n] of tree.entries()) {
        if (n !== undefined) {
            const nodeIndex = toNodeIndex(i)
            if (isLeaf(nodeIndex) && shouldBeRemoved(nodeToLeafIndex(nodeIndex))) {
                copy[i] = undefined
            } else if (n.nodeType === 'parent') {
                copy[i] = {
                    ...n,
                    parent: { ...n.parent, unmergedLeaves: n.parent.unmergedLeaves.filter((l) => !shouldBeRemoved(l)) },
                }
            }
        }
    }
    return condenseRatchetTreeAfterRemove(copy)
}

export function traverseToRoot<T> (
    tree:RatchetTree,
    startIndex:NodeIndex,
    f:(nodeIndex:NodeIndex, node:ParentNode) => T | undefined,
):[T, NodeIndex] | undefined {
    const rootIndex = root(leafWidth(tree.length))
    let currentIndex = startIndex
    while (currentIndex !== rootIndex) {
        currentIndex = parent(currentIndex, leafWidth(tree.length))
        const currentNode = tree[currentIndex]
        if (currentNode !== undefined) {
            if (currentNode.nodeType === 'leaf') {
                throw new InternalError('Expected parent node')
            }

            const result = f(currentIndex, currentNode.parent)
            if (result !== undefined) {
                return [result, currentIndex]
            }
        }
    }
}
export function findFirstNonBlankAncestor (tree:RatchetTree, nodeIndex:NodeIndex):NodeIndex {
    return (
        traverseToRoot(tree, nodeIndex, (nodeIndex:NodeIndex, _node:ParentNode) => nodeIndex)?.[0] ??
    root(leafWidth(tree.length))
    )
}

export function findLeafIndex (tree:RatchetTree, leaf:LeafNode):LeafIndex | undefined {
    const foundIndex = tree.findIndex((node, nodeIndex) => {
        if (isLeaf(toNodeIndex(nodeIndex)) && node !== undefined) {
            if (node.nodeType === 'parent') throw new InternalError('Found parent node in leaf node position')
            // todo is there a better (faster) comparison method?
            return constantTimeEqual(encodeLeafNode(node.leaf), encodeLeafNode(leaf))
        }

        return false
    })

    return foundIndex === -1 ? undefined : nodeToLeafIndex(toNodeIndex(foundIndex))
}

export function getCredentialFromLeafIndex (ratchetTree:RatchetTree, leafIndex:LeafIndex) {
    const senderLeafNode = ratchetTree[leafToNodeIndex(leafIndex)]

    if (senderLeafNode === undefined || senderLeafNode.nodeType === 'parent') { throw new ValidationError('Unable to find leafnode for leafIndex') }
    return senderLeafNode.leaf.credential
}

export function getSignaturePublicKeyFromLeafIndex (ratchetTree:RatchetTree, leafIndex:LeafIndex):Uint8Array {
    const leafNode = ratchetTree[leafToNodeIndex(leafIndex)]

    if (leafNode === undefined || leafNode.nodeType === 'parent') { throw new ValidationError('Unable to find leafnode for leafIndex') }
    return leafNode.leaf.signaturePublicKey
}
