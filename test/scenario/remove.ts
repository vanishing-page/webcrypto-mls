import { test } from '@substrate-system/tapzero'
import { skipReason } from '../helpers/skip.js'
import { createGroup, joinGroup, makePskIndex } from '../../src/client-state.js'
import { createCommit } from '../../src/create-commit.js'
import { processPrivateMessage } from '../../src/process-messages.js'
import { createProposal } from '../../src/create-message.js'
import type { MLSMessage } from '../../src/message.js'
import type { PrivateMessage } from '../../src/private-message.js'
import { emptyPskIndex } from '../../src/psk-index.js'
import type { Credential } from '../../src/credential.js'
import type {
    CiphersuiteImpl,
    CiphersuiteName
} from '../../src/crypto/ciphersuite.js'
import {
    getCiphersuiteFromName
} from '../../src/crypto/ciphersuite.js'
import { getCipherSuite } from '../../src/crypto/get-ciphersuite-impl.js'
import { generateKeyPackage } from '../../src/key-package.js'
import type { ProposalAdd, ProposalRemove } from '../../src/proposal.js'
import { checkHpkeKeysMatch } from '../crypto/key-match.js'
import {
    cannotMessageAnymore,
    testEveryoneCanMessageEveryone
} from './common.js'
import { defaultLifetime } from '../../src/lifetime.js'
import { defaultCapabilities } from '../../src/default-capabilities.js'
import { UsageError as _UsageError } from '../../src/mls-error.js'
import { testCiphersuites } from '../helpers/suite-filter.js'
import { testClientConfig } from '../helpers/client-config.js'

for (const cs of testCiphersuites()) {
    test('Remove ' + cs, async (t) => {
        try {
            await remove(t, cs as CiphersuiteName)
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

async function remove (t:any, cipherSuite:CiphersuiteName) {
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

    const charlieCredential:Credential = {
        credentialType: 'basic',
        identity: new TextEncoder().encode('charlie')
    }
    const charlie = await generateKeyPackage(
        charlieCredential,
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

    const addCharlieProposal:ProposalAdd = {
        proposalType: 'add',
        add: {
            keyPackage: charlie.publicPackage,
        },
    }

    const addBobAndCharlieCommitResult = await createCommit(
        {
            state: aliceGroup,
            cipherSuite: impl,
        },
        {
            extraProposals: [addBobProposal, addCharlieProposal],
        },
    )

    aliceGroup = addBobAndCharlieCommitResult.newState

    let bobGroup = await joinGroup(
        addBobAndCharlieCommitResult.welcome!,
        bob.publicPackage,
        bob.privatePackage,
        emptyPskIndex,
        impl,
        aliceGroup.ratchetTree,
        undefined,
        testClientConfig
    )

    t.deepEqual(bobGroup.keySchedule.epochAuthenticator, aliceGroup.keySchedule.epochAuthenticator, 'should match')

    let charlieGroup = await joinGroup(
        addBobAndCharlieCommitResult.welcome!,
        charlie.publicPackage,
        charlie.privatePackage,
        emptyPskIndex,
        impl,
        aliceGroup.ratchetTree,
        undefined,
        testClientConfig
    )

    t.deepEqual(charlieGroup.keySchedule.epochAuthenticator, aliceGroup.keySchedule.epochAuthenticator, 'should match')

    const removeBobProposal:ProposalRemove = {
        proposalType: 'remove',
        remove: {
            removed: bobGroup.privatePath.leafIndex,
        },
    }

    const removeBobCommitResult = await createCommit(
        {
            state: aliceGroup,
            cipherSuite: impl,
        },
        {
            extraProposals: [removeBobProposal],
        },
    )

    aliceGroup = removeBobCommitResult.newState

    if (removeBobCommitResult.commit.wireformat !== 'mls_private_message') throw new Error('Expected private message')

    const bobProcessCommitResult = await processPrivateMessage(
        bobGroup,
        removeBobCommitResult.commit.privateMessage,
        makePskIndex(bobGroup, {}),
        impl,
    )

    // bob is removed here
    bobGroup = bobProcessCommitResult.newState

    const charlieProcessCommitResult = await processPrivateMessage(
        charlieGroup,
        removeBobCommitResult.commit.privateMessage,
        makePskIndex(charlieGroup, {}),
        impl,
    )

    charlieGroup = charlieProcessCommitResult.newState

    t.deepEqual(bobGroup.groupActiveState, { kind: 'removedFromGroup' }, 'should match')

    // creating a message will fail now
    await t.throws(async () => {
        await createCommit({
            state: bobGroup,
            cipherSuite: impl,
        })
    }, 'should throw UsageError when removed from group')

    await cannotMessageAnymore(bobGroup, impl, t)

    await checkHpkeKeysMatch(aliceGroup, impl, t)
    await checkHpkeKeysMatch(charlieGroup, impl, t)
    await testEveryoneCanMessageEveryone([aliceGroup, charlieGroup], impl, t)
}

// A commit that removes bob and adds dave puts dave in bob's old leaf,
// since Adds run after Removes and fill the leftmost blank leaf. Bob
// must still learn he was removed, whether the Remove is by value or
// by reference, and however many members the commit adds.
type RemoveAndAddVariant = 'by value' | 'by reference' | 'two adds'

const removeAndAddVariants:RemoveAndAddVariant[] = [
    'by value',
    'by reference',
    'two adds',
]

for (const cs of testCiphersuites()) {
    for (const variant of removeAndAddVariants) {
        test(`Remove and Add in one commit, ${variant} ${cs}`, async (t) => {
            try {
                await removeAndAdd(t, cs as CiphersuiteName, variant)
            } catch (error:any) {
                if (
                    error?.name === 'NotSupportedError' ||
                    error?.name === 'DependencyError'
                ) {
                    t.comment(`Skipping ${cs}: ${skipReason(error)}`)
                    return
                }
                throw error
            }
        })
    }
}

async function keyPackageFor (name:string, impl:CiphersuiteImpl) {
    const credential:Credential = {
        credentialType: 'basic',
        identity: new TextEncoder().encode(name),
    }
    return generateKeyPackage(
        credential,
        defaultCapabilities(),
        defaultLifetime(),
        [],
        impl
    )
}

function privateMessageOf (message:MLSMessage):PrivateMessage {
    if (message.wireformat !== 'mls_private_message') {
        throw new Error('Expected private message')
    }
    return message.privateMessage
}

async function removeAndAdd (
    t:any,
    cipherSuite:CiphersuiteName,
    variant:RemoveAndAddVariant,
) {
    const impl = await getCipherSuite(getCiphersuiteFromName(cipherSuite))

    const alice = await keyPackageFor('alice', impl)
    const bob = await keyPackageFor('bob', impl)
    const charlie = await keyPackageFor('charlie', impl)
    const dave = await keyPackageFor('dave', impl)
    const eve = await keyPackageFor('eve', impl)

    const created = await createGroup(
        new TextEncoder().encode('remove-and-add'),
        alice.publicPackage,
        alice.privatePackage,
        [],
        impl,
        testClientConfig
    )

    const addAll = await createCommit(
        { state: created, cipherSuite: impl },
        {
            extraProposals: [bob, charlie].map((kp) => ({
                proposalType: 'add' as const,
                add: { keyPackage: kp.publicPackage },
            })),
        },
    )
    let aliceGroup = addAll.newState

    const join = (kp:typeof bob) => joinGroup(
        addAll.welcome!,
        kp.publicPackage,
        kp.privatePackage,
        emptyPskIndex,
        impl,
        aliceGroup.ratchetTree,
        undefined,
        testClientConfig
    )
    let bobGroup = await join(bob)
    let charlieGroup = await join(charlie)

    const bobLeaf = bobGroup.privatePath.leafIndex
    const removeBob:ProposalRemove = {
        proposalType: 'remove',
        remove: { removed: bobLeaf },
    }

    const added = variant === 'two adds' ? [dave, eve] : [dave]
    const addProposals:ProposalAdd[] = added.map((kp) => ({
        proposalType: 'add',
        add: { keyPackage: kp.publicPackage },
    }))

    let extraProposals:(ProposalAdd | ProposalRemove)[]
    if (variant === 'by reference') {
        // charlie proposes the Remove; alice commits it by reference
        const proposed = await createProposal(
            charlieGroup,
            false,
            removeBob,
            impl
        )
        charlieGroup = proposed.newState
        const proposal = privateMessageOf(proposed.message)
        aliceGroup = (await processPrivateMessage(aliceGroup, proposal,
            makePskIndex(aliceGroup, {}), impl)).newState
        bobGroup = (await processPrivateMessage(bobGroup, proposal,
            makePskIndex(bobGroup, {}), impl)).newState
        extraProposals = addProposals
    } else {
        extraProposals = [removeBob, ...addProposals]
    }

    const commitResult = await createCommit(
        { state: aliceGroup, cipherSuite: impl },
        { extraProposals },
    )
    aliceGroup = commitResult.newState
    const commit = privateMessageOf(commitResult.commit)

    const daveGroup = await joinGroup(
        commitResult.welcome!,
        dave.publicPackage,
        dave.privatePackage,
        emptyPskIndex,
        impl,
        aliceGroup.ratchetTree,
        undefined,
        testClientConfig
    )
    t.equal(daveGroup.privatePath.leafIndex, bobLeaf,
        "dave should land in bob's old leaf")

    const bobResult = await processPrivateMessage(bobGroup, commit,
        makePskIndex(bobGroup, {}), impl)
    bobGroup = bobResult.newState
    t.deepEqual(bobGroup.groupActiveState, { kind: 'removedFromGroup' },
        'bob should be removed from the group')
    await cannotMessageAnymore(bobGroup, impl, t)

    charlieGroup = (await processPrivateMessage(charlieGroup, commit,
        makePskIndex(charlieGroup, {}), impl)).newState

    const remaining = [aliceGroup, charlieGroup, daveGroup]
    if (variant === 'two adds') {
        remaining.push(await joinGroup(
            commitResult.welcome!,
            eve.publicPackage,
            eve.privatePackage,
            emptyPskIndex,
            impl,
            aliceGroup.ratchetTree,
            undefined,
            testClientConfig
        ))
    }
    await testEveryoneCanMessageEveryone(remaining, impl, t)
}
