import { test } from '@substrate-system/tapzero'
import { skipReason } from '../helpers/skip.js'
import { createGroup, joinGroup } from '../../src/client-state.js'
import { createCommit } from '../../src/create-commit.js'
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
import type { ProposalAdd } from '../../src/proposal.js'
import { checkHpkeKeysMatch } from '../crypto/key-match.js'
import { testEveryoneCanMessageEveryone } from './common.js'
import { defaultLifetime } from '../../src/lifetime.js'
import { defaultCapabilities } from '../../src/default-capabilities.js'
import {
    defaultGreaseConfig,
    greaseExtensions,
    greaseValues
} from '../../src/grease.js'
import type { Capabilities } from '../../src/capabilities.js'
import { extensionTypeToNumber } from '../../src/extension.js'
import { testCiphersuites } from '../helpers/suite-filter.js'
import { testClientConfig } from '../helpers/client-config.js'
import {
    sameSignerKeyPackage
} from '../helpers/same-signer-key-package.js'
import type { KeyPackage } from '../../src/key-package.js'
import type { Extension } from '../../src/extension.js'
import { ValidationError } from '../../src/mls-error.js'

for (const cs of testCiphersuites()) {
    test(`Grease ${cs}`, async (t) => {
        try {
            await greaseTest(cs as CiphersuiteName, t)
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

for (const cs of testCiphersuites()) {
    test(`a GREASE KeyPackage extension must be listed ${cs}`, async (t) => {
        try {
            await greaseKeyPackageExtension(cs as CiphersuiteName, t)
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

async function greaseTest (cipherSuite:CiphersuiteName, t:any) {
    const impl = await getCipherSuite(getCiphersuiteFromName(cipherSuite))

    const aliceCredential:Credential = {
        credentialType: 'basic',
        identity: new TextEncoder().encode('alice')
    }
    const greased = greaseExtensions(defaultGreaseConfig, impl.rng)
    const caps:Capabilities = {
        ...defaultCapabilities(),
        extensions: greased.map((n) => extensionTypeToNumber(n.extensionType)),
    }
    const alice = await generateKeyPackage(
        aliceCredential,
        caps,
        defaultLifetime(),
        greased,
        impl,
        { leafExtensions: greased },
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

    const addBobCommitResult = await createCommit(
        {
            state: aliceGroup,
            cipherSuite: impl,
        },
        {
            extraProposals: [addBobProposal],
        },
    )

    aliceGroup = addBobCommitResult.newState

    const bobGroup = await joinGroup(
        addBobCommitResult.welcome!,
        bob.publicPackage,
        bob.privatePackage,
        emptyPskIndex,
        impl,
        aliceGroup.ratchetTree,
        undefined,
        testClientConfig
    )

    t.deepEqual(bobGroup.keySchedule.epochAuthenticator, aliceGroup.keySchedule.epochAuthenticator, 'bob should have matching epoch authenticator')

    await checkHpkeKeysMatch(aliceGroup, impl, t)
    await checkHpkeKeysMatch(bobGroup, impl, t)
    await testEveryoneCanMessageEveryone([aliceGroup, bobGroup], impl, t)
}

/**
 * A GREASE type in a KeyPackage's own extensions gets no exemption from
 * RFC 9420 SS10: the leaf capabilities list it, or the KeyPackage is
 * refused (upstream #963).
 */
async function greaseKeyPackageExtension (
    cipherSuite:CiphersuiteName,
    t:any,
) {
    const impl = await getCipherSuite(getCiphersuiteFromName(cipherSuite))
    const greaseType = greaseValues[3]!
    const greaseExtension:Extension = {
        extensionType: greaseType,
        extensionData: new Uint8Array(),
    }

    const alice = await generateKeyPackage(
        { credentialType: 'basic', identity: new TextEncoder().encode('a') },
        defaultCapabilities(),
        defaultLifetime(),
        [],
        impl
    )
    const aliceGroup = await createGroup(
        new TextEncoder().encode('group1'),
        alice.publicPackage,
        alice.privatePackage,
        [],
        impl,
        testClientConfig
    )

    const listed = await greasedKeyPackage(impl, 'listed', {
        ...defaultCapabilities(),
        extensions: [greaseType],
    }, [greaseExtension])
    const addListed = await createCommit(
        { state: aliceGroup, cipherSuite: impl },
        { extraProposals: [addOf(listed.publicPackage)] },
    )
    const listedGroup = await joinGroup(
        addListed.welcome!,
        listed.publicPackage,
        listed.privatePackage,
        emptyPskIndex,
        impl,
        addListed.newState.ratchetTree,
        undefined,
        testClientConfig
    )
    t.deepEqual(
        listedGroup.keySchedule.epochAuthenticator,
        addListed.newState.keySchedule.epochAuthenticator,
        'a GREASE KeyPackage extension the capabilities list is accepted'
    )

    // defaultCapabilities lists random GREASE types, so drop this one
    const caps = defaultCapabilities()
    const unlisted = await greasedKeyPackage(impl, 'unlisted', {
        ...caps,
        extensions: caps.extensions.filter((n) => n !== greaseType),
    }, [greaseExtension])
    try {
        await createCommit(
            { state: aliceGroup, cipherSuite: impl },
            { extraProposals: [addOf(unlisted.publicPackage)] },
        )
        t.fail('an unlisted GREASE KeyPackage extension should be refused')
    } catch (error) {
        t.ok(
            error instanceof ValidationError,
            'an unlisted GREASE KeyPackage extension is refused with ' +
                'ValidationError'
        )
    }
}

function addOf (keyPackage:KeyPackage):ProposalAdd {
    return { proposalType: 'add', add: { keyPackage } }
}

async function greasedKeyPackage (
    impl:CiphersuiteImpl,
    name:string,
    capabilities:Capabilities,
    extensions:Extension[],
) {
    const keys = await impl.signature.keygen()
    return sameSignerKeyPackage(
        { credentialType: 'basic', identity: new TextEncoder().encode(name) },
        keys.publicKey,
        keys.signKey,
        impl,
        { capabilities, extensions },
    )
}
