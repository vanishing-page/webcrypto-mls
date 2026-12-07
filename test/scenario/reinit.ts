import { test } from '@substrate-system/tapzero'
import { skipReason } from '../helpers/skip.js'
import { createGroup, joinGroup, makePskIndex } from '../../src/client-state.js'
import type { ClientState } from '../../src/client-state.js'
import type { LeafNode } from '../../src/leaf-node.js'
import { createCommit } from '../../src/create-commit.js'
import { processPrivateMessage } from '../../src/process-messages.js'
import { emptyPskIndex } from '../../src/psk-index.js'
import { joinGroupFromReinit, reinitCreateNewGroup, reinitGroup } from '../../src/resumption.js'
import type { Credential } from '../../src/credential.js'
import type { CiphersuiteName } from '../../src/crypto/ciphersuite.js'
import {
    ciphersuites,
    getCiphersuiteFromName
} from '../../src/crypto/ciphersuite.js'
import { getCipherSuite } from '../../src/crypto/get-ciphersuite-impl.js'
import { generateKeyPackage } from '../../src/key-package.js'
import type { ProposalAdd } from '../../src/proposal.js'
import { checkHpkeKeysMatch } from '../crypto/key-match.js'
import { getRandomElement, testEveryoneCanMessageEveryone } from './common.js'
import { defaultLifetime } from '../../src/lifetime.js'
import { defaultCapabilities } from '../../src/default-capabilities.js'
import { UsageError as _UsageError } from '../../src/mls-error.js'
import { testCiphersuites } from '../helpers/suite-filter.js'
import { testClientConfig } from '../helpers/client-config.js'

for (const cs of testCiphersuites()) {
    test('Reinit ' + cs, async (t) => {
        try {
            await reinit(t, cs as CiphersuiteName)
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

async function reinit (t:any, cipherSuite:CiphersuiteName) {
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

    const newCiphersuite = getRandomElement(Object.keys(ciphersuites)) as CiphersuiteName

    const newGroupId = new TextEncoder().encode('new-group1')

    const reinitCommitResult = await reinitGroup(aliceGroup, newGroupId, 'mls10', newCiphersuite, [], impl)

    aliceGroup = reinitCommitResult.newState

    if (reinitCommitResult.commit.wireformat !== 'mls_private_message') throw new Error('Expected private message')

    const processReinitResult = await processPrivateMessage(
        bobGroup,
        reinitCommitResult.commit.privateMessage,
        makePskIndex(bobGroup, {}),
        impl,
    )

    bobGroup = processReinitResult.newState

    t.equal(bobGroup.groupActiveState.kind, 'suspendedPendingReinit', 'bob should be suspended pending reinit')
    t.equal(aliceGroup.groupActiveState.kind, 'suspendedPendingReinit', 'alice should be suspended pending reinit')

    // creating a message will fail now
    await t.throws(async () => {
        await createCommit({
            state: aliceGroup,
            cipherSuite: impl,
        })
    }, 'should throw UsageError when suspended')

    const newImpl = await getCipherSuite(getCiphersuiteFromName(newCiphersuite))

    const bobNewKeyPackage = await generateKeyPackage(bobCredential, defaultCapabilities(), defaultLifetime(), [], newImpl)

    const aliceNewKeyPackage = await generateKeyPackage(
        aliceCredential,
        defaultCapabilities(),
        defaultLifetime(),
        [],
        newImpl,
    )

    const resumeGroupResult = await reinitCreateNewGroup(
        aliceGroup,
        aliceNewKeyPackage.publicPackage,
        aliceNewKeyPackage.privatePackage,
        [bobNewKeyPackage.publicPackage],
        newGroupId,
        newCiphersuite,
        [],
    )

    aliceGroup = resumeGroupResult.newState

    bobGroup = await joinGroupFromReinit(
        bobGroup,
        resumeGroupResult.welcome!,
        bobNewKeyPackage.publicPackage,
        bobNewKeyPackage.privatePackage,
        aliceGroup.ratchetTree,
    )

    await testEveryoneCanMessageEveryone([aliceGroup, bobGroup], newImpl, t)
    await checkHpkeKeysMatch(aliceGroup, newImpl, t)
    await checkHpkeKeysMatch(bobGroup, newImpl, t)
}

const EXTENSION_X = 0xf0a1

for (const cs of testCiphersuites()) {
    test('Reinit commit carries the leaf node patch ' + cs, async (t) => {
        try {
            await reinitWithPatch(t, cs as CiphersuiteName)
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

function leafAt (state:ClientState, leafIndex:number):LeafNode {
    const node = state.ratchetTree[leafIndex * 2]
    if (node?.nodeType !== 'leaf') throw new Error('expected a leaf')
    return node.leaf
}

async function reinitWithPatch (t:any, cipherSuite:CiphersuiteName) {
    const impl = await getCipherSuite(getCiphersuiteFromName(cipherSuite))
    const basic = (name:string):Credential => ({
        credentialType: 'basic',
        identity: new TextEncoder().encode(name),
    })
    const keyPackage = (name:string) => generateKeyPackage(basic(name),
        defaultCapabilities(), defaultLifetime(), [], impl)
    const alice = await keyPackage('alice')
    const bob = await keyPackage('bob')

    const created = await createGroup(new TextEncoder().encode('group1'),
        alice.publicPackage, alice.privatePackage, [], impl,
        testClientConfig)
    const add = await createCommit({ state: created, cipherSuite: impl }, {
        extraProposals: [{
            proposalType: 'add',
            add: { keyPackage: bob.publicPackage },
        }],
    })
    let bobGroup = await joinGroup(add.welcome!, bob.publicPackage,
        bob.privatePackage, emptyPskIndex, impl, add.newState.ratchetTree,
        undefined, testClientConfig)

    const newGroupId = new TextEncoder().encode('new-group1')
    const suspend = await reinitGroup(add.newState, newGroupId, 'mls10',
        cipherSuite, [], impl)
    if (suspend.commit.wireformat !== 'mls_private_message') {
        throw new Error('Expected private message')
    }
    bobGroup = (await processPrivateMessage(bobGroup,
        suspend.commit.privateMessage, makePskIndex(bobGroup, {}),
        impl)).newState

    const aliceNew = await keyPackage('alice')
    const bobNew = await keyPackage('bob')
    const capabilities = defaultCapabilities()
    const patched = {
        ...capabilities,
        extensions: [...capabilities.extensions, EXTENSION_X],
    }

    const resumed = await reinitCreateNewGroup(suspend.newState,
        aliceNew.publicPackage, aliceNew.privatePackage,
        [bobNew.publicPackage], newGroupId, cipherSuite, [], undefined,
        { leafNodePatch: { capabilities: patched } })

    const bobResumed = await joinGroupFromReinit(bobGroup, resumed.welcome!,
        bobNew.publicPackage, bobNew.privatePackage,
        resumed.newState.ratchetTree)

    t.ok(leafAt(bobResumed, 0).capabilities.extensions
        .includes(EXTENSION_X),
    'bob\'s resumed tree holds alice\'s patched capabilities')
    t.ok(leafAt(resumed.newState, 0).capabilities.extensions
        .includes(EXTENSION_X),
    'alice\'s resumed tree holds her patched capabilities')
    await testEveryoneCanMessageEveryone([resumed.newState, bobResumed],
        impl, t)
}
