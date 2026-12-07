import { test } from '@substrate-system/tapzero'
import { skipReason } from '../helpers/skip.js'
import { createGroup, joinGroup } from '../../src/client-state.js'
import { createCommit } from '../../src/create-commit.js'
import { emptyPskIndex } from '../../src/psk-index.js'
import { branchGroup, joinGroupFromBranch } from '../../src/resumption.js'
import type { BranchOptions } from '../../src/resumption.js'
import type { ClientState } from '../../src/client-state.js'
import type { Credential } from '../../src/credential.js'
import type {
    CiphersuiteName,
    CiphersuiteImpl,
} from '../../src/crypto/ciphersuite.js'
import {
    getCiphersuiteFromName
} from '../../src/crypto/ciphersuite.js'
import { getCipherSuite } from '../../src/crypto/get-ciphersuite-impl.js'
import { generateKeyPackage } from '../../src/key-package.js'
import type {
    KeyPackage,
    PrivateKeyPackage,
} from '../../src/key-package.js'
import type { Extension } from '../../src/extension.js'
import { extensionsEqual } from '../../src/extension.js'
import {
    encodeRequiredCapabilities
} from '../../src/required-capabilities.js'
import type { LeafNode } from '../../src/leaf-node.js'
import type { ProposalAdd } from '../../src/proposal.js'
import { checkHpkeKeysMatch } from '../crypto/key-match.js'
import { testEveryoneCanMessageEveryone } from './common.js'
import { defaultLifetime } from '../../src/lifetime.js'
import { defaultCapabilities } from '../../src/default-capabilities.js'
import { testCiphersuites } from '../helpers/suite-filter.js'
import { testClientConfig } from '../helpers/client-config.js'
import { sameSignerKeyPackage } from '../helpers/same-signer-key-package.js'

for (const cs of testCiphersuites()) {
    test('Resumption ' + cs, async (t) => {
        try {
            await resumption(t, cs as CiphersuiteName)
        } catch (error:any) {
            // Skip ciphersuites not supported in the current environment (e.g., X448/Ed448 in browsers)
            if (error?.name === 'NotSupportedError' || error?.name === 'DependencyError') {
                t.comment(`Skipping ${cs}: ${skipReason(error)}`)
                return
            }
            throw error
        }
    })
}

async function resumption (t:any, cipherSuite:CiphersuiteName) {
    const impl = await getCipherSuite(getCiphersuiteFromName(cipherSuite))

    const aliceCredential:Credential = {
        credentialType: 'basic',
        identity: new TextEncoder().encode('alice')
    }
    const alice = await generateKeyPackage(
        aliceCredential,
        defaultCapabilities(),
        defaultLifetime(),
        [],
        impl
    )

    const groupId = new TextEncoder().encode('group1')

    let aliceGroup = await createGroup(
        groupId,
        alice.publicPackage,
        alice.privatePackage,
        [],
        impl,
        testClientConfig
    )

    const bobCredential:Credential = {
        credentialType: 'basic',
        identity: new TextEncoder().encode('bob')
    }
    const bob = await generateKeyPackage(
        bobCredential,
        defaultCapabilities(),
        defaultLifetime(),
        [],
        impl
    )

    const addBobProposal:ProposalAdd = {
        proposalType: 'add',
        add: {
            keyPackage: bob.publicPackage,
        },
    }

    const commitResult = await createCommit(
        {
            state: aliceGroup,
            cipherSuite: impl,
        },
        {
            extraProposals: [addBobProposal],
        },
    )

    aliceGroup = commitResult.newState

    let bobGroup = await joinGroup(
        commitResult.welcome!,
        bob.publicPackage,
        bob.privatePackage,
        emptyPskIndex,
        impl,
        aliceGroup.ratchetTree,
        undefined,
        testClientConfig
    )

    // a branch holds only members of the old group, so each member
    // keeps its signature key (RFC 9420 SS11.3)
    const bobNewKeyPackage = await sameSignerKeyPackage(
        bobCredential,
        bob.publicPackage.leafNode.signaturePublicKey,
        bob.privatePackage.signaturePrivateKey,
        impl
    )

    // a branch holds only members of the old group, so each member
    // keeps its signature key (RFC 9420 SS11.3)
    const aliceNewKeyPackage = await sameSignerKeyPackage(
        aliceCredential,
        alice.publicPackage.leafNode.signaturePublicKey,
        alice.privatePackage.signaturePrivateKey,
        impl
    )

    const newGroupId = new TextEncoder().encode('new-group1')

    const branchCommitResult = await branchGroup(
        aliceGroup,
        aliceNewKeyPackage.publicPackage,
        aliceNewKeyPackage.privatePackage,
        [bobNewKeyPackage.publicPackage],
        newGroupId,
        impl,
    )

    aliceGroup = branchCommitResult.newState

    bobGroup = await joinGroupFromBranch(
        bobGroup,
        branchCommitResult.welcome!,
        bobNewKeyPackage.publicPackage,
        bobNewKeyPackage.privatePackage,
        aliceGroup.ratchetTree,
        impl,
    )

    await testEveryoneCanMessageEveryone([aliceGroup, bobGroup], impl, t)
    await checkHpkeKeysMatch(aliceGroup, impl, t)
    await checkHpkeKeysMatch(bobGroup, impl, t)
}

const EXTENSION_X = 0xf0a1

interface Member {
    credential:Credential
    publicPackage:KeyPackage
    privatePackage:PrivateKeyPackage
}

async function member (name:string, impl:CiphersuiteImpl):Promise<Member> {
    const credential:Credential = {
        credentialType: 'basic',
        identity: new TextEncoder().encode(name),
    }
    const kp = await generateKeyPackage(credential, defaultCapabilities(),
        defaultLifetime(), [], impl)
    return { credential, ...kp }
}

/** Alice's group with bob in it, created with `extensions`. */
async function aliceAndBob (
    impl:CiphersuiteImpl,
    extensions:Extension[] = [],
):Promise<{
    alice:Member, bob:Member, aliceGroup:ClientState, bobGroup:ClientState
}> {
    const alice = await member('alice', impl)
    const bob = await member('bob', impl)
    const created = await createGroup(new TextEncoder().encode('group1'),
        alice.publicPackage, alice.privatePackage, extensions, impl,
        testClientConfig)
    const add = await createCommit({ state: created, cipherSuite: impl }, {
        extraProposals: [{
            proposalType: 'add',
            add: { keyPackage: bob.publicPackage },
        }],
    })
    const bobGroup = await joinGroup(add.welcome!, bob.publicPackage,
        bob.privatePackage, emptyPskIndex, impl, add.newState.ratchetTree,
        undefined, testClientConfig)
    return { alice, bob, aliceGroup: add.newState, bobGroup }
}

/** A fresh KeyPackage for `m` under its existing signature key. */
function sameSigner (m:Member, impl:CiphersuiteImpl) {
    return sameSignerKeyPackage(m.credential,
        m.publicPackage.leafNode.signaturePublicKey,
        m.privatePackage.signaturePrivateKey, impl)
}

/**
 * Alice branches the group with bob, passing `options`, and bob joins.
 * Returns both members' states in the new group.
 */
async function branchWithBob (
    impl:CiphersuiteImpl,
    options:BranchOptions,
    oldExtensions:Extension[] = [],
):Promise<[ClientState, ClientState]> {
    const { alice, bob, aliceGroup, bobGroup } =
        await aliceAndBob(impl, oldExtensions)
    const aliceNew = await sameSigner(alice, impl)
    const bobNew = await sameSigner(bob, impl)

    const res = await branchGroup(aliceGroup, aliceNew.publicPackage,
        aliceNew.privatePackage, [bobNew.publicPackage],
        new TextEncoder().encode('new-group1'), impl, options)

    const bobBranched = await joinGroupFromBranch(bobGroup, res.welcome!,
        bobNew.publicPackage, bobNew.privatePackage,
        res.newState.ratchetTree, impl)

    return [res.newState, bobBranched]
}

function leafAt (state:ClientState, leafIndex:number):LeafNode {
    const node = state.ratchetTree[leafIndex * 2]
    if (node?.nodeType !== 'leaf') throw new Error('expected a leaf')
    return node.leaf
}

function runEach (
    name:string,
    body:(t:any, impl:CiphersuiteImpl) => Promise<void>,
):void {
    for (const cs of testCiphersuites()) {
        test(name + ' ' + cs, async (t) => {
            try {
                const impl = await getCipherSuite(
                    getCiphersuiteFromName(cs as CiphersuiteName))
                await body(t, impl)
            } catch (error:any) {
                if (error?.name === 'NotSupportedError' ||
                    error?.name === 'DependencyError') {
                    t.comment(`Skipping ${cs}: ${skipReason(error)}`)
                    return
                }
                throw error
            }
        })
    }
}

runEach('A branch commit carries the brancher\'s leaf node patch',
    async (t, impl) => {
        const capabilities = defaultCapabilities()
        const patched = {
            ...capabilities,
            extensions: [...capabilities.extensions, EXTENSION_X],
        }

        const [alice, bob] = await branchWithBob(impl, {
            leafNodePatch: { capabilities: patched },
        })

        t.ok(leafAt(bob, 0).capabilities.extensions.includes(EXTENSION_X),
            'bob\'s branched tree holds alice\'s patched capabilities')
        t.ok(leafAt(alice, 0).capabilities.extensions.includes(EXTENSION_X),
            'alice\'s branched tree holds her patched capabilities')
        await testEveryoneCanMessageEveryone([alice, bob], impl, t)
    })

/** A requirement every member here meets: basic credentials. */
const requireBasic:Extension = {
    extensionType: 'required_capabilities',
    extensionData: encodeRequiredCapabilities({
        extensionTypes: [],
        proposalTypes: [],
        credentialTypes: ['basic'],
    }),
}

runEach('A branch with new extensions starts the new group with them',
    async (t, impl) => {
        const [alice, bob] = await branchWithBob(impl, {
            extensions: [requireBasic],
        })

        t.ok(extensionsEqual(bob.groupContext.extensions, [requireBasic]),
            'bob\'s branched group context carries the new extensions')
        t.ok(extensionsEqual(alice.groupContext.extensions, [requireBasic]),
            'alice\'s branched group context carries the new extensions')
        await testEveryoneCanMessageEveryone([alice, bob], impl, t)
    })

runEach('A branch with no extensions given keeps the current group\'s',
    async (t, impl) => {
        const [alice, bob] = await branchWithBob(impl, {}, [requireBasic])

        t.ok(extensionsEqual(bob.groupContext.extensions, [requireBasic]),
            'bob\'s branched group context carries the old extensions')
        t.ok(extensionsEqual(alice.groupContext.extensions, [requireBasic]),
            'alice\'s branched group context carries the old extensions')
        await testEveryoneCanMessageEveryone([alice, bob], impl, t)
    })
