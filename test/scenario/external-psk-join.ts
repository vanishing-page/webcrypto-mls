import { test } from '@substrate-system/tapzero'
import { skipReason } from '../helpers/skip.js'
import { createGroup, joinGroup, makePskIndex } from '../../src/client-state.js'
import {
    createCommit,
    createGroupInfoWithExternalPubAndRatchetTree,
    joinGroupExternal,
} from '../../src/create-commit.js'
import { processPublicMessage } from '../../src/process-messages.js'
import { emptyPskIndex } from '../../src/psk-index.js'
import type { PreSharedKeyID } from '../../src/presharedkey.js'
import { UsageError, ValidationError } from '../../src/mls-error.js'
import type { Credential } from '../../src/credential.js'
import type {
    CiphersuiteImpl,
    CiphersuiteName,
} from '../../src/crypto/ciphersuite.js'
import {
    getCiphersuiteFromName
} from '../../src/crypto/ciphersuite.js'
import { getCipherSuite } from '../../src/crypto/get-ciphersuite-impl.js'
import { generateKeyPackage } from '../../src/key-package.js'
import type { Proposal, ProposalAdd } from '../../src/proposal.js'
import { bytesToBase64 } from '../../src/util/byte-array.js'
import { checkHpkeKeysMatch } from '../crypto/key-match.js'
import { testEveryoneCanMessageEveryone } from './common.js'
import { defaultLifetime } from '../../src/lifetime.js'
import { defaultCapabilities } from '../../src/default-capabilities.js'
import { testCiphersuites } from '../helpers/suite-filter.js'
import { testClientConfig } from '../helpers/client-config.js'

for (const cs of testCiphersuites()) {
    test(`External PSK Join ${cs}`, async (t) => {
        try {
            await externalPskJoin(cs as CiphersuiteName, t)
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

async function externalPskJoin (cipherSuite:CiphersuiteName, t:any) {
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

    const pskSecret = impl.rng.randomBytes(impl.kdf.size)
    const pskNonce = impl.rng.randomBytes(impl.kdf.size)

    const pskId = new TextEncoder().encode('psk-1')

    const pskProposal:Proposal = {
        proposalType: 'psk',
        psk: {
            preSharedKeyId: {
                psktype: 'external',
                pskId,
                pskNonce,
            },
        },
    }

    const base64PskId = bytesToBase64(pskId)

    const sharedPsks = { [base64PskId]: pskSecret }

    const commitResult = await createCommit(
        {
            state: aliceGroup,
            pskIndex: makePskIndex(aliceGroup, sharedPsks),
            cipherSuite: impl,
        },
        {
            extraProposals: [addBobProposal, pskProposal],
        },
    )

    aliceGroup = commitResult.newState

    const bobGroup = await joinGroup(
        commitResult.welcome!,
        bob.publicPackage,
        bob.privatePackage,
        makePskIndex(undefined, sharedPsks),
        impl,
        aliceGroup.ratchetTree,
        undefined,
        testClientConfig
    )

    await testEveryoneCanMessageEveryone([aliceGroup, bobGroup], impl, t)
    await checkHpkeKeysMatch(aliceGroup, impl, t)
    await checkHpkeKeysMatch(bobGroup, impl, t)
}

for (const cs of testCiphersuites()) {
    test(`External commit carries an external PSK ${cs}`, async (t) => {
        try {
            await externalCommitWithPsk(cs as CiphersuiteName, t)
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

async function member (name:string, impl:CiphersuiteImpl) {
    const credential:Credential = {
        credentialType: 'basic',
        identity: new TextEncoder().encode(name)
    }
    return generateKeyPackage(
        credential,
        defaultCapabilities(),
        defaultLifetime(),
        [],
        impl
    )
}

/**
 * alice and bob in one group, charlie holding a GroupInfo to join it
 * externally, and an external PSK alice, bob and charlie all hold.
 */
async function pskJoinSetup (impl:CiphersuiteImpl) {
    const alice = await member('alice', impl)
    const bob = await member('bob', impl)
    const charlie = await member('charlie', impl)

    const aliceGroup0 = await createGroup(
        new TextEncoder().encode('group1'),
        alice.publicPackage,
        alice.privatePackage,
        [],
        impl,
        testClientConfig
    )

    const addBob = await createCommit(
        { state: aliceGroup0, cipherSuite: impl },
        {
            extraProposals: [{
                proposalType: 'add',
                add: { keyPackage: bob.publicPackage },
            }],
        },
    )
    const aliceGroup = addBob.newState
    const bobGroup = await joinGroup(
        addBob.welcome!,
        bob.publicPackage,
        bob.privatePackage,
        emptyPskIndex,
        impl,
        aliceGroup.ratchetTree,
        undefined,
        testClientConfig
    )

    const groupInfo = await createGroupInfoWithExternalPubAndRatchetTree(
        aliceGroup,
        [],
        impl
    )

    const pskId = new TextEncoder().encode('external-join-psk')
    const externalPsks = {
        [bytesToBase64(pskId)]: impl.rng.randomBytes(impl.kdf.size),
    }
    const pskIdExternal:PreSharedKeyID = {
        psktype: 'external',
        pskId,
        pskNonce: impl.rng.randomBytes(impl.kdf.size),
    }

    return {
        aliceGroup,
        bobGroup,
        charlie,
        groupInfo,
        externalPsks,
        pskIdExternal,
    }
}

async function externalCommitWithPsk (
    cipherSuite:CiphersuiteName,
    t:any
) {
    const impl = await getCipherSuite(getCiphersuiteFromName(cipherSuite))
    const s = await pskJoinSetup(impl)

    const joined = await joinGroupExternal(
        s.groupInfo,
        s.charlie.publicPackage,
        s.charlie.privatePackage,
        false,
        impl,
        undefined,
        testClientConfig,
        undefined,
        { pskIds: [s.pskIdExternal], externalPsks: s.externalPsks },
    )
    const charlieGroup = joined.newState

    // a member that does not hold the PSK cannot follow the commit,
    // so the PreSharedKey proposal is on the wire
    try {
        await processPublicMessage(
            s.bobGroup,
            joined.publicMessage,
            makePskIndex(s.bobGroup, {}),
            impl,
        )
        t.fail('a member without the PSK should refuse the commit')
    } catch (err) {
        t.ok(err instanceof ValidationError,
            'a member without the PSK refuses with a ValidationError')
    }

    const aliceGroup = (await processPublicMessage(
        s.aliceGroup,
        joined.publicMessage,
        makePskIndex(s.aliceGroup, s.externalPsks),
        impl,
    )).newState
    const bobGroup = (await processPublicMessage(
        s.bobGroup,
        joined.publicMessage,
        makePskIndex(s.bobGroup, s.externalPsks),
        impl,
    )).newState

    t.equal(aliceGroup.groupContext.epoch, charlieGroup.groupContext.epoch,
        'alice reaches the joiner\'s epoch')
    t.deepEqual(charlieGroup.keySchedule.epochAuthenticator,
        aliceGroup.keySchedule.epochAuthenticator,
        'charlie and alice share the epoch authenticator')
    t.deepEqual(charlieGroup.keySchedule.epochAuthenticator,
        bobGroup.keySchedule.epochAuthenticator,
        'charlie and bob share the epoch authenticator')

    await testEveryoneCanMessageEveryone(
        [aliceGroup, bobGroup, charlieGroup],
        impl,
        t
    )
}

for (const cs of testCiphersuites()) {
    test(`External join refuses an unusable PSK id ${cs}`, async (t) => {
        try {
            await externalJoinRefusesBadPskIds(cs as CiphersuiteName, t)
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

async function externalJoinRefusesBadPskIds (
    cipherSuite:CiphersuiteName,
    t:any
) {
    const impl = await getCipherSuite(getCiphersuiteFromName(cipherSuite))
    const s = await pskJoinSetup(impl)

    const join = (pskIds:PreSharedKeyID[]) => joinGroupExternal(
        s.groupInfo,
        s.charlie.publicPackage,
        s.charlie.privatePackage,
        false,
        impl,
        undefined,
        testClientConfig,
        undefined,
        { pskIds, externalPsks: s.externalPsks },
    )

    const refusal = async (pskIds:PreSharedKeyID[]) => {
        try {
            await join(pskIds)
            return undefined
        } catch (err) {
            return err
        }
    }

    // the control: the same setup with a well-formed id is accepted
    const accepted = await join([s.pskIdExternal])
    t.ok(accepted.publicMessage, 'a well-formed external PSK id is sent')

    const shortNonce = await refusal([{
        ...s.pskIdExternal,
        pskNonce: s.pskIdExternal.pskNonce.slice(1),
    }])
    t.ok(shortNonce instanceof ValidationError,
        'a nonce shorter than KDF.Nh is refused with a ValidationError')

    const longNonce = await refusal([{
        ...s.pskIdExternal,
        pskNonce: new Uint8Array(impl.kdf.size + 1),
    }])
    t.ok(longNonce instanceof ValidationError,
        'a nonce longer than KDF.Nh is refused with a ValidationError')

    const duplicate = await refusal([
        s.pskIdExternal,
        { ...s.pskIdExternal },
    ])
    t.ok(duplicate instanceof ValidationError,
        'the same PSK id twice is refused with a ValidationError')

    const resumption = await refusal([{
        psktype: 'resumption',
        usage: 'application',
        pskGroupId: s.aliceGroup.groupContext.groupId,
        pskEpoch: s.aliceGroup.groupContext.epoch,
        pskNonce: impl.rng.randomBytes(impl.kdf.size),
    }])
    t.ok(resumption instanceof UsageError,
        'a resumption PSK id is refused with a UsageError')
}
