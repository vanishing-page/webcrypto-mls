import { test } from '@substrate-system/tapzero'
import { skipReason } from '../helpers/skip.js'
import { createGroup, joinGroup } from '../../src/client-state.js'
import type { ClientState } from '../../src/client-state.js'
import type { ClientConfig } from '../../src/client-config.js'
import type { Capabilities } from '../../src/capabilities.js'
import type { Credential } from '../../src/credential.js'
import {
    createCommit,
    createGroupInfo,
    createGroupInfoWithExternalPub,
    createGroupInfoWithRatchetTree,
    joinGroupExternal,
} from '../../src/create-commit.js'
import { createConfirmationTag } from '../../src/framed-content.js'
import { emptyPskIndex } from '../../src/psk-index.js'
import type {
    CiphersuiteImpl,
    CiphersuiteName,
} from '../../src/crypto/ciphersuite.js'
import { getCiphersuiteFromName } from '../../src/crypto/ciphersuite.js'
import { getCipherSuite } from '../../src/crypto/get-ciphersuite-impl.js'
import { signWithLabel } from '../../src/crypto/signature.js'
import {
    generateKeyPackage,
    makeKeyPackageRef,
} from '../../src/key-package.js'
import type {
    KeyPackage,
    PrivateKeyPackage,
} from '../../src/key-package.js'
import { initializeEpoch } from '../../src/key-schedule.js'
import { encodeLeafNodeTBS } from '../../src/leaf-node.js'
import type { LeafNode, LeafNodeUpdate } from '../../src/leaf-node.js'
import { addLeafNode } from '../../src/ratchet-tree.js'
import type { RatchetTree } from '../../src/ratchet-tree.js'
import { treeHashRoot } from '../../src/tree-hash.js'
import { leafToNodeIndex, toLeafIndex } from '../../src/treemath.js'
import { encryptGroupInfo, encryptGroupSecrets } from '../../src/welcome.js'
import type { Welcome } from '../../src/welcome.js'
import { defaultLifetime } from '../../src/lifetime.js'
import { defaultCapabilities } from '../../src/default-capabilities.js'
import {
    CryptoVerificationError,
    ValidationError,
} from '../../src/mls-error.js'
import { sameSignerKeyPackage } from '../helpers/same-signer-key-package.js'
import { withLeafKey } from '../helpers/forge-commit.js'
import { testCiphersuites } from '../helpers/suite-filter.js'
import { testClientConfig } from '../helpers/client-config.js'

// Ported from upstream ts-mls's join-time ratchet-tree rejections: a
// joiner refuses a Welcome whose tree breaks one rule, even though the
// GroupInfo around it is signed by a member and every hash and tag in it
// agrees with the tree. `forgeWelcome` recomputes all of that around any
// tree it is handed, and the first test below holds it to an honest tree,
// so the mutation in each later test is the only reason it can be
// refused.

type Errorish = typeof ValidationError | typeof CryptoVerificationError

for (const cs of testCiphersuites()) {
    test('a forged Welcome around an honest tree with every leaf node ' +
        'source joins - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        const tree = await honestTree(fx)

        t.deepEqual(
            [0, 1, 2, 3].map((i) => leafAt(tree, i).leafNodeSource),
            ['commit', 'key_package', 'update', 'key_package'],
            'the honest tree holds a leaf of every source')
        t.equal(tree[1]?.nodeType, 'parent',
            'the honest tree holds a non-blank parent node')

        const joined = await join(fx, await forgeWelcome(fx, tree))
        t.equal(joined.groupContext.epoch,
            fx.alice.groupContext.epoch + 1n,
            'the joiner accepts the forged Welcome')
    })

    test('a Welcome whose tree has a tampered parent hash is refused - ' +
        cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        const tree = await honestTree(fx)
        const parent = tree[1]
        if (parent?.nodeType !== 'parent') throw new Error('no parent')

        tree[1] = {
            nodeType: 'parent',
            parent: {
                ...parent.parent,
                parentHash: new Uint8Array(fx.impl.kdf.size).fill(7),
            },
        }

        await rejects(t, CryptoVerificationError,
            () => join(fx, forgeWelcome(fx, tree)), 'a tampered parent hash')
    })

    test('a Welcome whose GroupInfo tree hash does not match its tree ' +
        'is refused - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        const tree = await honestTree(fx)

        await rejects(t, ValidationError, () => join(fx, forgeWelcome(fx,
            tree, new Uint8Array(fx.impl.kdf.size).fill(7))),
        'a mismatched tree hash')
    })

    test('a Welcome whose tree repeats an HPKE key leaf to leaf is ' +
        'refused - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        const kp = await withLeafKey(fx.mallory.publicPackage,
            fx.mallory.privatePackage, leafAt(fx.alice.ratchetTree, 0)
                .hpkePublicKey, fx.impl)

        await rejects(t, ValidationError, async () => join(fx,
            forgeWelcome(fx, await honestTree(fx, kp.leafNode))),
        'a leaf HPKE key repeated on another leaf')
    })

    test('a Welcome whose tree repeats a parent HPKE key on a leaf is ' +
        'refused - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        const parent = fx.alice.ratchetTree[1]
        if (parent?.nodeType !== 'parent') throw new Error('no parent')
        const kp = await withLeafKey(fx.mallory.publicPackage,
            fx.mallory.privatePackage, parent.parent.hpkePublicKey, fx.impl)

        await rejects(t, ValidationError, async () => join(fx,
            forgeWelcome(fx, await honestTree(fx, kp.leafNode))),
        'a parent HPKE key repeated on a leaf')
    })

    test('a Welcome whose tree repeats a signature key is refused - ' +
        cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        // mallory's leaf, under bob's signature key pair
        const kp = await sameSignerKeyPackage(
            fx.mallory.publicPackage.leafNode.credential,
            fx.bob.publicPackage.leafNode.signaturePublicKey,
            fx.bob.privatePackage.signaturePrivateKey,
            fx.impl)

        await rejects(t, ValidationError, async () => join(fx,
            forgeWelcome(fx, await honestTree(fx,
                kp.publicPackage.leafNode))),
        'a repeated signature key')
    })

    test('a Welcome whose tree has a leaf with a bad signature is ' +
        'refused, for every leaf node source - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return

        for (const index of [0, 2, 3]) {
            const tree = await honestTree(fx)
            const leaf = leafAt(tree, index)
            const signature = leaf.signature.slice()
            signature[signature.length - 1]! ^= 0x01
            tree[leafToNodeIndex(toLeafIndex(index))] = {
                nodeType: 'leaf',
                leaf: { ...leaf, signature },
            }

            await rejects(t, CryptoVerificationError,
                () => join(fx, forgeWelcome(fx, tree)),
                `a bad ${leaf.leafNodeSource} leaf signature`)
        }
    })

    test('a Welcome whose tree has a bad leaf signature at the first, ' +
        'a middle or the last leaf is refused - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return

        const joined = await join(fx, forgeWelcome(fx, await honestTree(fx)))
        t.equal(joined.groupContext.epoch,
            fx.alice.groupContext.epoch + 1n,
            'the untouched tree joins')

        // leaves 0 to 3 are the honest tree, and the joiner's own leaf is
        // the last one, at 4
        for (const index of [0, 2]) {
            const tree = await honestTree(fx)
            const leaf = leafAt(tree, index)
            tree[leafToNodeIndex(toLeafIndex(index))] = {
                nodeType: 'leaf',
                leaf: withBadSignature(leaf),
            }

            await rejects(t, CryptoVerificationError,
                () => join(fx, forgeWelcome(fx, tree)),
                `a bad signature at leaf ${index}`)
        }

        await rejects(t, CryptoVerificationError, async () => join(fx,
            forgeWelcome(fx, await honestTree(fx), undefined, true,
                withBadSignature(fx.carol.publicPackage.leafNode))),
        'a bad signature at the last leaf')
    })

    test('a joiner\'s AuthenticationService is called once per leaf, ' +
        'in leaf order - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        const seen:string[] = []
        const recording:ClientConfig = {
            ...testClientConfig,
            authService: {
                async validateCredential (credential) {
                    seen.push(credential.credentialType === 'basic' ?
                        new TextDecoder().decode(credential.identity) :
                        credential.credentialType)
                    // yield, so a call made out of order would show
                    await new Promise((resolve) => setTimeout(resolve, 0))
                    return true
                },
            },
        }

        await join(fx, forgeWelcome(fx, await honestTree(fx)), recording)
        // the GroupInfo signer first, then every leaf of the tree
        t.deepEqual(seen,
            ['alice', 'alice', 'bob', 'dave', 'mallory', 'carol'],
            'the service sees each leaf once, in leaf order')
    })

    test('a signature check that rejects for a leaf after one that ' +
        'fails is settled, and the earlier error is thrown - ' + cs,
    async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        const malloryKey = fx.mallory.publicPackage.leafNode
            .signaturePublicKey
        const providerError = new Error('verify rejected for mallory')
        const rejecting:CiphersuiteImpl = {
            ...fx.impl,
            signature: {
                ...fx.impl.signature,
                verify (publicKey, message, signature) {
                    return equalBytes(publicKey, malloryKey) ?
                        Promise.reject(providerError) :
                        fx.impl.signature.verify(publicKey, message,
                            signature)
                },
            },
        }
        const rejectsDave:ClientConfig = {
            ...testClientConfig,
            authService: {
                async validateCredential (credential) {
                    return !(credential.credentialType === 'basic' &&
                        new TextDecoder().decode(credential.identity) ===
                        'dave')
                },
            },
        }

        const unhandled = await collectUnhandledRejections(async () => {
            // dave, at leaf 2, fails before mallory's leaf 3 is reached
            await rejects(t, ValidationError, async () => join(
                { ...fx, impl: rejecting },
                forgeWelcome(fx, await honestTree(fx)), rejectsDave),
            'an earlier leaf\'s failure')

            // with dave accepted, the walk reaches mallory's leaf, and
            // the provider's rejection propagates
            try {
                await join({ ...fx, impl: rejecting },
                    forgeWelcome(fx, await honestTree(fx)))
                t.fail('the provider rejection should propagate')
            } catch (error) {
                t.equal(error, providerError,
                    'a rejection for a reached leaf propagates')
            }
        })

        t.equal(unhandled, 0, 'no rejection goes unhandled')
    })

    test('a joiner whose AuthenticationService rejects a member ' +
        'credential refuses the Welcome - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        const rejectsMallory:ClientConfig = {
            ...testClientConfig,
            authService: {
                async validateCredential (credential) {
                    return !(credential.credentialType === 'basic' &&
                        new TextDecoder().decode(credential.identity) ===
                        'mallory')
                },
            },
        }

        await rejects(t, ValidationError, async () => join(fx,
            forgeWelcome(fx, await honestTree(fx)), rejectsMallory),
        'a credential the AuthenticationService rejects')
    })

    test('a Welcome whose tree holds a leaf whose own capabilities omit ' +
        'its credential type is refused - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        // RFC 9420 7.3, one direction: every member, the leaf itself
        // included, supports this leaf's credential type. Only the leaf
        // itself fails it here; it supports every type in use by others.
        const kp = await member('mallory', fx.impl, x509Credential,
            withoutCredential(defaultCapabilities(), 'x509'))

        await rejects(t, ValidationError, async () => join(fx,
            forgeWelcome(fx, await honestTree(fx,
                kp.publicPackage.leafNode))),
        'a leaf no member can check the credential of')
    })

    test('a Welcome whose tree holds a leaf that omits a credential ' +
        'type in use by another member is refused - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        // The other direction: a leaf supports every credential type in
        // use. The two directions are one pairwise rule, so no tree breaks
        // this one alone; eve sits before the x509 member, so eve's leaf
        // is the one validated first, and this is the direction it fails.
        const eve = await member('eve', fx.impl, undefined,
            withoutCredential(defaultCapabilities(), 'x509'))
        const x509 = await member('mallory', fx.impl, x509Credential)

        await rejects(t, ValidationError, async () => join(fx,
            forgeWelcome(fx, await honestTree(fx,
                eve.publicPackage.leafNode, x509.publicPackage.leafNode))),
        'a leaf that cannot check a credential type in use')
    })

    test('a joiner\'s AuthenticationService is shown each replaced ' +
        'leaf\'s credential as priorCredential - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        // At join an update- or commit-sourced leaf is checked with the
        // credential at its own index as priorCredential; a service that
        // refuses any prior credential can only see one through that.
        const refusesPrior:ClientConfig = {
            ...testClientConfig,
            authService: {
                async validateCredential (_credential, _key, prior) {
                    return prior === undefined
                },
            },
        }

        await rejects(t, ValidationError, async () => join(fx,
            forgeWelcome(fx, await honestTree(fx)), refusesPrior),
        'a prior credential the AuthenticationService refuses')
    })

    test('a Welcome whose tree holds an unusable leaf encryption key is ' +
        'refused - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return

        for (const key of unusableKeys(cs)) {
            const kp = await withLeafKey(fx.mallory.publicPackage,
                fx.mallory.privatePackage, key, fx.impl)

            await rejects(t, ValidationError, async () => join(fx,
                forgeWelcome(fx, await honestTree(fx, kp.leafNode))),
            `an unusable ${key.length}-byte leaf encryption key`)
        }
    })

    test('a Welcome whose tree holds a small-order signature key is ' +
        'refused - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        const keys = smallOrderKeys(cs)
        if (keys.length === 0) {
            t.ok(true, 'the signature scheme has no small-order keys')
            return
        }

        for (const key of keys) {
            // R = identity, S = 0: verifies under a small-order key, so
            // the key has to be refused before the signature is checked
            const signature = new Uint8Array(key.length * 2)
            signature[0] = 1
            const leaf:LeafNode = {
                ...fx.mallory.publicPackage.leafNode,
                signaturePublicKey: key,
                signature,
            }

            await rejects(t, ValidationError, async () => join(fx,
                forgeWelcome(fx, await honestTree(fx, leaf))),
            'a small-order signature key')
        }
    })

    test('a Welcome whose tree holds a wrong-length signature key is ' +
        'refused as a key error - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        const leaf:LeafNode = {
            ...fx.mallory.publicPackage.leafNode,
            signaturePublicKey: new Uint8Array(5).fill(1),
        }

        await rejects(t, ValidationError, async () => join(fx,
            forgeWelcome(fx, await honestTree(fx, leaf))),
        'a wrong-length signature key')
    })

    test('a Welcome whose tree passes the parent-hash chain but breaks ' +
        'the resolution criterion is refused - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        // RFC 9420 7.9.2: node 1's hash chain comes from alice's leaf, so
        // the unmerged leaves under alice's side must be the resolution of
        // that side minus alice. Listing alice herself breaks only that;
        // the sibling hash the chain covers is bob's side, untouched.
        const tree = await honestTree(fx)
        const parent = tree[1]
        if (parent?.nodeType !== 'parent') throw new Error('no parent')
        tree[1] = {
            nodeType: 'parent',
            parent: { ...parent.parent, unmergedLeaves: [0] },
        }

        await rejects(t, CryptoVerificationError,
            () => join(fx, forgeWelcome(fx, tree)),
            'an unmerged leaf outside the resolution')
    })

    test('a Welcome whose tree lists an unmerged leaf outside its ' +
        'parent\'s subtree is refused - ' + cs, async (t) => {
        const fx = await fixtureOrSkip(t, cs)
        if (fx === undefined) return
        // Dave (leaf 2) is not under node 1. Node 1's chain covers bob's
        // side, which removing dave leaves unchanged, and alice's side
        // holds no unmerged leaf, so the parent hashes still verify.
        const tree = await honestTree(fx)
        const parent = tree[1]
        if (parent?.nodeType !== 'parent') throw new Error('no parent')
        tree[1] = {
            nodeType: 'parent',
            parent: { ...parent.parent, unmergedLeaves: [2] },
        }

        await rejects(t, ValidationError,
            () => join(fx, forgeWelcome(fx, tree)),
            'an unmerged leaf that is not a descendant')
    })

    // The cases below hand the tree over as an object, the way an
    // application that built or structured-cloned it would, so the
    // decoder's own range check never sees it. In the deep fixture node
    // 1 sits under node 3 on alice's parent-hash chain, so before the
    // range check moved ahead of it, parent-hash verification read the
    // bad index and refused the tree as a CryptoVerificationError.

    test('a Welcome around an honest tree passed as an object joins - ' +
        cs, async (t) => {
        const fx = await deepFixtureOrSkip(t, cs)
        if (fx === undefined) return
        const tree = fx.alice.ratchetTree.slice()

        const joined = await joinWithTree(fx, tree,
            await forgeWelcome(fx, tree, undefined, false))
        t.equal(joined.groupContext.epoch,
            fx.alice.groupContext.epoch + 1n,
            'the joiner accepts the honest tree')
    })

    test('a tree object listing an unmerged leaf past the end of the ' +
        'tree is refused by joinGroup - ' + cs, async (t) => {
        const fx = await deepFixtureOrSkip(t, cs)
        if (fx === undefined) return
        const tree = withUnmergedLeaf(fx.alice.ratchetTree, 1, 20)

        await rejects(t, ValidationError, async () => joinWithTree(fx,
            tree, await forgeWelcome(fx, tree, undefined, false)),
        'an out-of-range unmerged leaf')
    })

    test('an external join around an honest tree passed as an object ' +
        'succeeds - ' + cs, async (t) => {
        const fx = await deepFixtureOrSkip(t, cs)
        if (fx === undefined) return
        const tree = fx.alice.ratchetTree.slice()

        const joined = await joinExternalWithTree(fx, tree)
        t.equal(joined.newState.groupContext.epoch,
            fx.alice.groupContext.epoch + 1n,
            'the external joiner accepts the honest tree')
    })

    test('a tree object listing an unmerged leaf past the end of the ' +
        'tree is refused by joinGroupExternal - ' + cs, async (t) => {
        const fx = await deepFixtureOrSkip(t, cs)
        if (fx === undefined) return
        const tree = withUnmergedLeaf(fx.alice.ratchetTree, 1, 9)

        await rejects(t, ValidationError,
            () => joinExternalWithTree(fx, tree),
            'an out-of-range unmerged leaf')
    })
}

const x509Credential:Credential = {
    credentialType: 'x509',
    certificates: [new TextEncoder().encode('not a certificate')],
}

function withoutCredential (
    caps:Capabilities,
    type:Credential['credentialType'],
):Capabilities {
    return { ...caps, credentials: caps.credentials.filter((c) => c !== type) }
}

// a one-byte key imports under no KEM; u = 0 is low order
function unusableKeys (cs:CiphersuiteName):Uint8Array[] {
    const kem = getCiphersuiteFromName(cs).hpke.kem
    const lowOrder = kem === 'DHKEM-X25519-HKDF-SHA256' ?
        [new Uint8Array(32)] :
        kem === 'DHKEM-X448-HKDF-SHA512' ? [new Uint8Array(56)] : []
    return [new Uint8Array([1]), ...lowOrder]
}

// the identity point of each Edwards curve
function smallOrderKeys (cs:CiphersuiteName):Uint8Array[] {
    const alg = getCiphersuiteFromName(cs).signature
    const identity = alg === 'Ed25519' ?
        new Uint8Array(32) :
        alg === 'Ed448' ? new Uint8Array(57) : undefined
    if (identity === undefined) return []
    identity[0] = 1
    return [identity]
}

interface Member {
    publicPackage:KeyPackage;
    privatePackage:PrivateKeyPackage;
}

interface Fixture {
    impl:CiphersuiteImpl;
    // alice after an Add of bob and an empty commit of her own: her leaf
    // is commit-sourced and the parent above it is non-blank
    alice:ClientState;
    bob:Member;
    dave:Member;
    mallory:Member;
    carol:Member;
}

/**
 * The fixture, or undefined after reporting a skip when the environment
 * lacks one of the ciphersuite's primitives. Only setup runs under the
 * skip, so a provider error inside a case is still a failure.
 */
async function fixtureOrSkip (
    t:any,
    cs:CiphersuiteName,
):Promise<Fixture | undefined> {
    let impl:CiphersuiteImpl
    let a:Member
    try {
        impl = await getCipherSuite(getCiphersuiteFromName(cs))
        a = await member('alice', impl)
    } catch (error:any) {
        if (error?.name === 'NotSupportedError' ||
            error?.name === 'DependencyError') {
            t.comment(`Skipping ${cs}: ${skipReason(error)}`)
            return undefined
        }
        throw error
    }

    const bob = await member('bob', impl)
    const solo = await createGroup(new TextEncoder().encode('group'),
        a.publicPackage, a.privatePackage, [], impl, testClientConfig)
    const added = await createCommit(
        { state: solo, cipherSuite: impl },
        {
            extraProposals: [{
                proposalType: 'add',
                add: { keyPackage: bob.publicPackage },
            }],
        },
    )
    const updated = await createCommit(
        { state: added.newState, cipherSuite: impl },
        {},
    )

    return {
        impl,
        alice: updated.newState,
        bob,
        dave: await member('dave', impl),
        mallory: await member('mallory', impl),
        carol: await member('carol', impl),
    }
}

/**
 * Like `fixtureOrSkip`, but alice's group holds four members before her
 * empty commit, so her direct path is nodes 1 and 3 and node 1's parent
 * hash is checked against node 3.
 */
async function deepFixtureOrSkip (
    t:any,
    cs:CiphersuiteName,
):Promise<Fixture | undefined> {
    let impl:CiphersuiteImpl
    let a:Member
    try {
        impl = await getCipherSuite(getCiphersuiteFromName(cs))
        a = await member('alice', impl)
    } catch (error:any) {
        if (error?.name === 'NotSupportedError' ||
            error?.name === 'DependencyError') {
            t.comment(`Skipping ${cs}: ${skipReason(error)}`)
            return undefined
        }
        throw error
    }

    const bob = await member('bob', impl)
    const dave = await member('dave', impl)
    const mallory = await member('mallory', impl)
    const solo = await createGroup(new TextEncoder().encode('group'),
        a.publicPackage, a.privatePackage, [], impl, testClientConfig)
    const added = await createCommit(
        { state: solo, cipherSuite: impl },
        {
            extraProposals: [bob, dave, mallory].map((m) => ({
                proposalType: 'add' as const,
                add: { keyPackage: m.publicPackage },
            })),
        },
    )
    const updated = await createCommit(
        { state: added.newState, cipherSuite: impl },
        {},
    )

    return {
        impl,
        alice: updated.newState,
        bob,
        dave,
        mallory,
        carol: await member('carol', impl),
    }
}

/** A copy of `tree` whose parent at `nodeIndex` lists `leaf` unmerged. */
function withUnmergedLeaf (
    tree:RatchetTree,
    nodeIndex:number,
    leaf:number,
):RatchetTree {
    const copy = tree.slice()
    const node = copy[nodeIndex]
    if (node?.nodeType !== 'parent') throw new Error('no parent')
    copy[nodeIndex] = {
        nodeType: 'parent',
        parent: {
            ...node.parent,
            unmergedLeaves: [...node.parent.unmergedLeaves, leaf],
        },
    }
    return copy
}

async function member (
    name:string,
    impl:CiphersuiteImpl,
    credential:Credential = {
        credentialType: 'basic',
        identity: new TextEncoder().encode(name),
    },
    capabilities:Capabilities = defaultCapabilities(),
):Promise<Member> {
    return generateKeyPackage(
        credential,
        capabilities,
        defaultLifetime(),
        [],
        impl,
    )
}

function leafAt (tree:RatchetTree, index:number):LeafNode {
    const node = tree[leafToNodeIndex(toLeafIndex(index))]
    if (node?.nodeType !== 'leaf') throw new Error(`no leaf at ${index}`)
    return node.leaf
}

/**
 * Alice's tree with an update-sourced leaf for dave at leaf 2 and
 * `malloryLeaf` at leaf 3: a leaf of every source, and the parent above
 * alice and bob still anchored by alice's commit. Dave's leaf goes in a
 * new slot rather than replacing bob's, because the parent hash alice's
 * commit wrote covers bob's subtree. `extra` leaves follow mallory's. A
 * fresh copy each call, so a case may write into it.
 */
async function honestTree (
    fx:Fixture,
    malloryLeaf:LeafNode = fx.mallory.publicPackage.leafNode,
    ...extra:LeafNode[]
):Promise<RatchetTree> {
    let [tree] = addLeafNode(fx.alice.ratchetTree, await updateLeaf(fx, 2))
    for (const leaf of [malloryLeaf, ...extra]) [tree] = addLeafNode(tree, leaf)
    return tree
}

/**
 * Dave's leaf re-signed as an update-sourced leaf at `leafIndex` of
 * alice's group, with a fresh encryption key.
 */
async function updateLeaf (
    fx:Fixture,
    leafIndex:number,
):Promise<LeafNodeUpdate> {
    const fresh = await fx.impl.hpke.generateKeyPair()
    const {
        signature: _signature,
        lifetime: _lifetime,
        ...rest
    } = fx.dave.publicPackage.leafNode as LeafNode & { lifetime?:unknown }
    const tbs = {
        ...rest,
        leafNodeSource: 'update' as const,
        hpkePublicKey: await fx.impl.hpke.exportPublicKey(fresh.publicKey),
        info: {
            leafNodeSource: 'update' as const,
            groupId: fx.alice.groupContext.groupId,
            leafIndex,
        },
    }
    const signature = await signWithLabel(
        fx.dave.privatePackage.signaturePrivateKey,
        'LeafNodeTBS',
        encodeLeafNodeTBS(tbs),
        fx.impl.signature,
    )
    const { info: _info, ...leaf } = tbs
    return { ...leaf, signature }
}

/**
 * A Welcome for carol into the next epoch of alice's group, around
 * `tree` with carol's leaf added: the tree hash (unless `treeHash`
 * overrides it), the epoch secrets, the confirmation tag and alice's
 * GroupInfo signature all agree with the tree, so whatever is wrong with
 * the tree is the only thing wrong with the Welcome. With `embedTree`
 * false the GroupInfo carries no ratchet_tree extension, and the joiner
 * is handed the tree as an object instead (see `joinWithTree`).
 * `joinerLeaf` stands in for carol's own leaf in the tree.
 */
async function forgeWelcome (
    fx:Fixture,
    tree:RatchetTree,
    treeHash?:Uint8Array,
    embedTree = true,
    joinerLeaf:LeafNode = fx.carol.publicPackage.leafNode,
):Promise<Welcome> {
    const { impl, alice, carol } = fx
    const [full] = addLeafNode(tree, joinerLeaf)
    const groupContext = {
        ...alice.groupContext,
        epoch: alice.groupContext.epoch + 1n,
        treeHash: treeHash ?? await treeHashRoot(full, impl.hash),
    }
    const epoch = await initializeEpoch(
        impl.rng.randomBytes(impl.kdf.size),
        new Uint8Array(impl.kdf.size),
        groupContext,
        new Uint8Array(impl.kdf.size),
        impl.kdf,
    )
    const confirmationTag = await createConfirmationTag(
        epoch.keySchedule.confirmationKey,
        groupContext.confirmedTranscriptHash,
        impl.hash,
    )
    const groupInfo = embedTree ?
        await createGroupInfoWithRatchetTree(groupContext,
            confirmationTag, alice, full, [], impl) :
        await createGroupInfo(groupContext, confirmationTag, alice, [], impl)
    const encryptedGroupInfo = await encryptGroupInfo(groupInfo,
        epoch.welcomeSecret, impl)
    const egs = await encryptGroupSecrets(
        await impl.hpke.importPublicKey(carol.publicPackage.initKey),
        encryptedGroupInfo,
        { joinerSecret: epoch.joinerSecret, pathSecret: undefined, psks: [] },
        impl.hpke,
    )

    return {
        cipherSuite: groupContext.cipherSuite,
        secrets: [{
            newMember: await makeKeyPackageRef(carol.publicPackage,
                impl.hash),
            encryptedGroupSecrets: { kemOutput: egs.enc, ciphertext: egs.ct },
        }],
        encryptedGroupInfo,
    }
}

async function join (
    fx:Fixture,
    welcome:Welcome | Promise<Welcome>,
    config:ClientConfig = testClientConfig,
):Promise<ClientState> {
    // joinGroup zeroizes the init key it is given, and each case joins
    // with the same KeyPackage
    const initPrivateKey = fx.carol.privatePackage.initPrivateKey.slice()
    return joinGroup(await welcome, fx.carol.publicPackage,
        { ...fx.carol.privatePackage, initPrivateKey },
        emptyPskIndex, fx.impl, undefined, undefined, config)
}

/**
 * Join through `welcome` with `tree`, plus carol's leaf as
 * `forgeWelcome` adds it, passed as the ratchetTree argument.
 */
async function joinWithTree (
    fx:Fixture,
    tree:RatchetTree,
    welcome:Welcome,
):Promise<ClientState> {
    const [full] = addLeafNode(tree, fx.carol.publicPackage.leafNode)
    const initPrivateKey = fx.carol.privatePackage.initPrivateKey.slice()
    return joinGroup(welcome, fx.carol.publicPackage,
        { ...fx.carol.privatePackage, initPrivateKey },
        emptyPskIndex, fx.impl, full, undefined, testClientConfig)
}

/**
 * Carol's external join into alice's current epoch, through a GroupInfo
 * that carries external_pub and no ratchet_tree, signed by alice over a
 * tree hash of `tree`, with `tree` passed as an object.
 */
async function joinExternalWithTree (
    fx:Fixture,
    tree:RatchetTree,
):ReturnType<typeof joinGroupExternal> {
    const treeHash = await treeHashRoot(tree, fx.impl.hash)
    const state:ClientState = {
        ...fx.alice,
        groupContext: { ...fx.alice.groupContext, treeHash },
    }
    const groupInfo = await createGroupInfoWithExternalPub(state, [],
        fx.impl)
    return joinGroupExternal(groupInfo, fx.carol.publicPackage,
        fx.carol.privatePackage, false, fx.impl, tree, testClientConfig)
}

async function rejects (
    t:any,
    expected:Errorish,
    fn:() => Promise<unknown>,
    what:string,
):Promise<void> {
    try {
        await fn()
        t.fail(what + ' should be refused')
    } catch (error:any) {
        t.ok(error instanceof expected,
            `${what} is refused as ${expected.name} (got ${error?.name})`)
    }
}

function withBadSignature<T extends LeafNode> (leaf:T):T {
    const signature = leaf.signature.slice()
    signature[signature.length - 1]! ^= 0x01
    return { ...leaf, signature }
}

function equalBytes (a:Uint8Array, b:Uint8Array):boolean {
    return a.length === b.length && a.every((x, i) => x === b[i])
}

/**
 * Runs `fn`, then waits out a macrotask, and returns how many promise
 * rejections went unhandled meanwhile, in node or in a browser.
 */
async function collectUnhandledRejections (
    fn:() => Promise<void>,
):Promise<number> {
    let count = 0
    const onNode = () => { count++ }
    const onBrowser = (event:Event) => {
        count++
        event.preventDefault()
    }
    const proc = (globalThis as any).process
    const win = (globalThis as any).window
    if (win?.addEventListener) {
        win.addEventListener('unhandledrejection', onBrowser)
    } else {
        proc.on('unhandledRejection', onNode)
    }
    try {
        await fn()
        await new Promise((resolve) => setTimeout(resolve, 50))
    } finally {
        if (win?.addEventListener) {
            win.removeEventListener('unhandledrejection', onBrowser)
        } else {
            proc.off('unhandledRejection', onNode)
        }
    }
    return count
}
