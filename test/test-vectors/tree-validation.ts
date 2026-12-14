import { test } from '@substrate-system/tapzero'
import { skipReason } from '../helpers/skip.js'
import type {
    CiphersuiteId,
    CiphersuiteImpl
} from '../../src/crypto/ciphersuite.js'
import { getCiphersuiteFromId } from '../../src/crypto/ciphersuite.js'
import { getCipherSuite } from '../../src/crypto/get-ciphersuite-impl.js'
import type { RatchetTree } from '../../src/ratchet-tree.js'
import {
    decodeRatchetTree,
    removeLeaves,
    resolution
} from '../../src/ratchet-tree.js'
import { hexToBytes } from '@noble/ciphers/utils.js'
import json from '../../test_vectors/tree-validation.json'
import {
    treeHash,
    treeHashWithoutLeaves
} from '../../src/tree-hash.js'
import { verifyLeafNodeSignature } from '../../src/leaf-node.js'
import type { LeafIndex } from '../../src/treemath.js'
import {
    isLeaf,
    leafRange,
    leafWidth,
    nodeToLeafIndex,
    toLeafIndex,
    toNodeIndex
} from '../../src/treemath.js'
import { verifyParentHashes } from '../../src/parent-hash.js'

for (const [index, x] of json.entries()) {
    test(`tree-validation test vectors ${index}`, async (t) => {
        try {
            const impl = await getCipherSuite(
                getCiphersuiteFromId(x.cipher_suite as CiphersuiteId)
            )
            await treeOperationsTest(t, x, impl)
        } catch (error:any) {
            // Skip ciphersuites not supported in the current environment
            // (e.g., X448/Ed448 in browsers)
            if (
                error?.name === 'NotSupportedError' ||
                error?.name === 'DependencyError' ||
                error?.name === 'CryptoError' ||
                error?.name === 'DeriveKeyPairError' ||
                error?.message?.includes('SubtleCrypto') ||
                error?.message?.includes('Unrecognized name')
            ) {
                t.comment(`Skipping: ${skipReason(error)}`)
                return
            }
            throw error
        }
    })
}

type TreeValidationData = {
    tree:string
    group_id:string
    tree_hashes:string[]
    resolutions:number[][]
}

async function treeOperationsTest (
    t:any,
    data:TreeValidationData,
    impl:CiphersuiteImpl
) {
    const tree = decodeRatchetTree(hexToBytes(data.tree), 0)

    if (tree === undefined) throw new Error('could not decode tree')

    // first on a cold tree, so the tree-hash checks below read whatever
    // the function left in the cache
    await removedLeavesTest(t, tree[0], impl)

    for (const [i, h] of data.tree_hashes.entries()) {
        const hash = await treeHash(tree[0], toNodeIndex(i), impl.hash)
        t.deepEqual(hash, hexToBytes(h),
            `tree hash at index ${i} should match expected`)
    }

    for (const [i, r] of data.resolutions.entries()) {
        const reso = resolution(tree[0], toNodeIndex(i))
        t.deepEqual(reso, r, `resolution at index ${i} should match expected`)
    }

    t.equal(await verifyParentHashes(tree[0], impl.hash), true,
        'parent hashes should verify correctly')

    // again with every subtree hash cached
    await removedLeavesTest(t, tree[0], impl)

    await tamperedParentsTest(t, tree[0], impl)

    for (const [i, n] of tree[0].entries()) {
        if (n !== undefined) {
            if (n.nodeType === 'leaf') {
                t.equal(
                    await verifyLeafNodeSignature(
                        n.leaf,
                        hexToBytes(data.group_id),
                        nodeToLeafIndex(toNodeIndex(i)),
                        impl.signature,
                    ),
                    true,
                    `leaf node signature at index ${i} should verify correctly`,
                )
            }
        }
    }
}

/**
 * The removed-leaf sets each vector is checked with: each parent's
 * unmerged leaves, the first leaf, every third leaf, the last two leaves,
 * and an index past the end of the tree.
 */
function removedLeafSets (tree:RatchetTree):LeafIndex[][] {
    const width = leafWidth(tree.length)
    const sets:LeafIndex[][] = []
    for (const n of tree) {
        if (n?.nodeType === 'parent' && n.parent.unmergedLeaves.length > 0) {
            sets.push(n.parent.unmergedLeaves.map(toLeafIndex))
        }
    }
    const everyThird:LeafIndex[] = []
    for (let i = 0; i < width; i += 3) everyThird.push(toLeafIndex(i))
    sets.push(
        [toLeafIndex(0)],
        everyThird,
        [toLeafIndex(width - 2), toLeafIndex(width - 1)].filter(l => l >= 0),
        [toLeafIndex(width + 5)],
    )
    return sets
}

/**
 * The tree hash of every node of `tree` with `removed` treated as
 * removed, against the hash of the `removeLeaves` copy. Returns the
 * number of mismatches.
 */
async function countMismatches (
    tree:RatchetTree,
    removed:LeafIndex[],
    impl:CiphersuiteImpl
):Promise<number> {
    let copy:RatchetTree
    try {
        copy = removeLeaves(tree, removed)
    } catch (err) {
        // removing every non-blank node leaves no tree to hash
        if ((err as Error).name === 'ValidationError') return 0
        throw err
    }
    let mismatches = 0
    for (let i = 0; i < tree.length; i++) {
        const node = toNodeIndex(i)
        const expected = await treeHash(copy, node, impl.hash)
        const actual = await treeHashWithoutLeaves(
            tree, node, removed, impl.hash)
        if (!bytesEqual(expected, actual)) mismatches++
    }
    return mismatches
}

async function removedLeavesTest (
    t:any,
    tree:RatchetTree,
    impl:CiphersuiteImpl
) {
    for (const removed of removedLeafSets(tree)) {
        t.equal(await countMismatches(tree, removed, impl), 0,
            `hash without leaves [${removed.join(', ')}] matches the copy`)
    }

    // a parent listing, as unmerged, a leaf outside its own subtree
    const edited = withForeignUnmergedLeaf(tree)
    if (edited === undefined) return
    const [foreignTree, foreignLeaf] = edited
    t.equal(await countMismatches(foreignTree, [foreignLeaf], impl), 0,
        'hash without a leaf listed outside its parent\'s subtree matches')
}

/**
 * A copy of `tree` whose first non-blank parent also lists, as unmerged,
 * the first leaf outside its subtree, with that leaf. Undefined when the
 * tree has no such parent.
 */
function withForeignUnmergedLeaf (
    tree:RatchetTree
):[RatchetTree, LeafIndex] | undefined {
    const width = leafWidth(tree.length)
    for (const [i, n] of tree.entries()) {
        if (n?.nodeType !== 'parent' || isLeaf(toNodeIndex(i))) continue
        const [lo, hi] = leafRange(toNodeIndex(i))
        const outside = lo > 0 ? 0 : hi + 1
        if (outside >= width) continue
        const leaf = toLeafIndex(outside)
        const copy = tree.slice()
        copy[i] = {
            ...n,
            parent: {
                ...n.parent,
                unmergedLeaves: [...n.parent.unmergedLeaves, leaf],
            },
        }
        return [copy, leaf]
    }
    return undefined
}

/**
 * On a tree with unmerged leaves, one byte changed in any parent's
 * `parent_hash` or `encryption_key` breaks parent-hash verification.
 * Each copy is fresh, so no hash cached against the original applies.
 */
async function tamperedParentsTest (
    t:any,
    tree:RatchetTree,
    impl:CiphersuiteImpl
) {
    const hasUnmerged = tree.some((n) =>
        n?.nodeType === 'parent' && n.parent.unmergedLeaves.length > 0)
    if (!hasUnmerged) return

    let accepted = 0
    let tampered = 0
    for (const [i, n] of tree.entries()) {
        if (n?.nodeType !== 'parent') continue
        for (const field of ['parentHash', 'hpkePublicKey'] as const) {
            const bytes = n.parent[field]
            if (bytes.length === 0) continue
            const changed = bytes.slice()
            changed[0]! ^= 0x01
            const copy = tree.slice()
            copy[i] = { ...n, parent: { ...n.parent, [field]: changed } }
            tampered++
            if (await verifyParentHashes(copy, impl.hash)) accepted++
        }
    }
    t.ok(tampered > 0, 'the tree has parent fields to change')
    t.equal(accepted, 0,
        'no parent with a changed parent_hash or encryption_key verifies')
    t.equal(await verifyParentHashes(tree, impl.hash), true,
        'the unmodified tree with unmerged leaves verifies')
}

function bytesEqual (a:Uint8Array, b:Uint8Array):boolean {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
}
