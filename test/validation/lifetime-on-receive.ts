import { test } from '@substrate-system/tapzero'
import { skipReason } from '../helpers/skip.js'
import { createGroup, joinGroup, makePskIndex } from '../../src/client-state.js'
import type { ClientState } from '../../src/client-state.js'
import { createCommit } from '../../src/create-commit.js'
import {
    processMessage,
    processPrivateMessage,
} from '../../src/process-messages.js'
import { acceptAll } from '../../src/incoming-message-action.js'
import { emptyPskIndex } from '../../src/psk-index.js'
import type { ClientConfig } from '../../src/client-config.js'
import type { Credential } from '../../src/credential.js'
import type { CiphersuiteName } from '../../src/crypto/ciphersuite.js'
import type { CiphersuiteImpl } from '../../src/crypto/ciphersuite.js'
import { getCiphersuiteFromName } from '../../src/crypto/ciphersuite.js'
import { getCipherSuite } from '../../src/crypto/get-ciphersuite-impl.js'
import type {
    KeyPackage,
    PrivateKeyPackage,
} from '../../src/key-package.js'
import { generateKeyPackage } from '../../src/key-package.js'
import type { ProposalAdd } from '../../src/proposal.js'
import type { Lifetime } from '../../src/lifetime.js'
import { defaultLifetime } from '../../src/lifetime.js'
import { defaultLifetimeConfig } from '../../src/lifetime-config.js'
import { defaultCapabilities } from '../../src/default-capabilities.js'
import { ValidationError } from '../../src/mls-error.js'
import { testCiphersuites } from '../helpers/suite-filter.js'
import { testClientConfig } from '../helpers/client-config.js'
import { forgeAddCommit } from '../helpers/forge-commit.js'

const UNSUPPORTED = ['NotSupportedError', 'DependencyError', 'CryptoError',
    'DeriveKeyPairError']

function isUnsupported (error:any):boolean {
    return UNSUPPORTED.includes(error?.name) ||
        !!error?.message?.includes('SubtleCrypto') ||
        !!error?.message?.includes('Unrecognized name')
}

test('validateLifetimeOnReceive defaults to true', (t) => {
    t.equal(
        defaultLifetimeConfig.validateLifetimeOnReceive,
        true,
        'the default config enforces lifetimes on received leaf nodes'
    )
})

for (const cs of testCiphersuites()) {
    test('expired KeyPackage in an Add is rejected by default ' + cs,
        async (t) => {
            try {
                const thrown = await addExpiredKeyPackage(
                    cs as CiphersuiteName,
                    testClientConfig
                )
                t.ok(
                    thrown instanceof ValidationError,
                    'should throw a ValidationError'
                )
                t.equal(
                    (thrown as ValidationError | undefined)?.message,
                    'Current time not within Lifetime',
                    'should report the expired lifetime window'
                )
            } catch (error:any) {
                if (isUnsupported(error)) {
                    t.comment(`Skipping ${cs}: ${skipReason(error)}`)
                    return
                }
                throw error
            }
        })

    test('expired KeyPackage in an Add is accepted when opted out ' + cs,
        async (t) => {
            const optedOut:ClientConfig = {
                ...testClientConfig,
                lifetimeConfig: {
                    ...defaultLifetimeConfig,
                    validateLifetimeOnReceive: false,
                },
            }

            try {
                const thrown = await addExpiredKeyPackage(
                    cs as CiphersuiteName,
                    optedOut
                )
                t.equal(
                    thrown,
                    undefined,
                    'an explicit opt-out still accepts the expired leaf node'
                )
            } catch (error:any) {
                if (isUnsupported(error)) {
                    t.comment(`Skipping ${cs}: ${skipReason(error)}`)
                    return
                }
                throw error
            }
        })
}

// With the receive-time clock check off, the checks that do not read the
// clock still apply: the window's length against maximumTotalLifetime,
// and notAfter not before notBefore. Alice's own sender refuses each bad
// lifetime, so her Add is forged; the first case holds the forgery to an
// honest lifetime.
for (const cs of testCiphersuites()) {
    test('opted out, a forged Add of a current KeyPackage is processed ' +
        cs, async (t) => {
        const now = nowSeconds()
        const thrown = await addWithLifetime(t, cs as CiphersuiteName,
            { notBefore: now - 60n, notAfter: now + 3600n })
        if (thrown === SKIPPED) return
        t.equal(thrown, undefined, 'the honest lifetime is accepted')
    })

    test('opted out, an Add of a KeyPackage longer than ' +
        'maximumTotalLifetime is refused ' + cs, async (t) => {
        const now = nowSeconds()
        const max = defaultLifetimeConfig.maximumTotalLifetime
        const thrown = await addWithLifetime(t, cs as CiphersuiteName,
            { notBefore: now - 60n, notAfter: now - 60n + max + 1n })
        if (thrown === SKIPPED) return
        t.ok(thrown instanceof ValidationError,
            'refused as ValidationError, got ' + nameOf(thrown))
    })

    test('opted out, an Add of a KeyPackage whose notAfter precedes ' +
        'notBefore is refused ' + cs, async (t) => {
        const now = nowSeconds()
        const thrown = await addWithLifetime(t, cs as CiphersuiteName,
            { notBefore: now + 3600n, notAfter: now - 3600n })
        if (thrown === SKIPPED) return
        t.ok(thrown instanceof ValidationError,
            'refused as ValidationError, got ' + nameOf(thrown))
    })

    test('opted out, a forged Add of an expired KeyPackage is processed ' +
        cs, async (t) => {
        const now = nowSeconds()
        const thrown = await addWithLifetime(t, cs as CiphersuiteName,
            { notBefore: now - 7200n, notAfter: now - 3600n })
        if (thrown === SKIPPED) return
        t.equal(thrown, undefined, 'the expired lifetime is accepted')
    })
}

const SKIPPED = Symbol('skipped')

function nowSeconds ():bigint {
    return BigInt(Math.floor(Date.now() / 1000))
}

function nameOf (thrown:unknown):string {
    return thrown === undefined ?
        'nothing' :
        String((thrown as Error | undefined)?.name)
}

/**
 * Alice and Bob share a group, Bob with `validateLifetimeOnReceive`
 * false. Alice forges an Add of Charlie, whose KeyPackage carries
 * `lifetime`, and Bob processes it. Returns whatever Bob's processing
 * threw, `undefined` if it took Bob to the next epoch, or `SKIPPED`
 * after reporting a skip when the environment lacks one of the suite's
 * primitives.
 */
async function addWithLifetime (
    t:any,
    cs:CiphersuiteName,
    lifetime:Lifetime,
):Promise<unknown> {
    let impl:CiphersuiteImpl
    let alice:Member
    try {
        impl = await getCipherSuite(getCiphersuiteFromName(cs))
        alice = await member('alice', defaultLifetime(), impl)
    } catch (error:any) {
        if (isUnsupported(error)) {
            t.comment(`Skipping ${cs}: ${skipReason(error)}`)
            return SKIPPED
        }
        throw error
    }
    const bob = await member('bob', defaultLifetime(), impl)
    const charlie = await member('charlie', lifetime, impl)

    const solo = await createGroup(
        new TextEncoder().encode('lifetime-bounds'),
        alice.publicPackage,
        alice.privatePackage,
        [],
        impl,
        testClientConfig
    )
    const addBob = await createCommit(
        { state: solo, cipherSuite: impl },
        { extraProposals: [addProposal(bob.publicPackage)] }
    )
    const optedOut:ClientConfig = {
        ...testClientConfig,
        lifetimeConfig: {
            ...defaultLifetimeConfig,
            validateLifetimeOnReceive: false,
        },
    }
    const bobGroup:ClientState = await joinGroup(
        addBob.welcome!,
        bob.publicPackage,
        bob.privatePackage,
        emptyPskIndex,
        impl,
        addBob.newState.ratchetTree,
        undefined,
        optedOut
    )

    const { commit } = await forgeAddCommit(addBob.newState,
        [charlie.publicPackage], impl)
    if (commit.wireformat !== 'mls_public_message') {
        throw new Error('expected a public message')
    }
    try {
        const result = await processMessage(commit, bobGroup, emptyPskIndex,
            acceptAll, impl)
        const next = bobGroup.groupContext.epoch + 1n
        return result.newState.groupContext.epoch === next ?
            undefined :
            new Error('bob did not reach the next epoch')
    } catch (error) {
        return error
    }
}

interface Member {
    publicPackage:KeyPackage;
    privatePackage:PrivateKeyPackage;
}

async function member (
    name:string,
    lifetime:Lifetime,
    impl:CiphersuiteImpl,
):Promise<Member> {
    return generateKeyPackage(
        credentialFor(name),
        defaultCapabilities(),
        lifetime,
        [],
        impl
    )
}

/**
 * Alice adds Charlie while Charlie's KeyPackage is still valid, then Bob
 * processes that commit after the KeyPackage has expired. Returns whatever
 * Bob's processing threw, or `undefined` if it succeeded.
 */
async function addExpiredKeyPackage (
    cipherSuite:CiphersuiteName,
    bobConfig:ClientConfig
):Promise<unknown> {
    const impl = await getCipherSuite(getCiphersuiteFromName(cipherSuite))

    const alice = await generateKeyPackage(
        credentialFor('alice'),
        defaultCapabilities(),
        defaultLifetime(),
        [],
        impl
    )
    const bob = await generateKeyPackage(
        credentialFor('bob'),
        defaultCapabilities(),
        defaultLifetime(),
        [],
        impl
    )

    // a short window, so it is expired by the time Bob sees the commit
    const now = BigInt(Math.floor(Date.now() / 1000))
    const shortLifetime = { notBefore: now - 60n, notAfter: now + 3600n }

    const charlie = await generateKeyPackage(
        credentialFor('charlie'),
        defaultCapabilities(),
        shortLifetime,
        [],
        impl
    )

    let aliceGroup = await createGroup(
        new TextEncoder().encode('lifetime-on-receive'),
        alice.publicPackage,
        alice.privatePackage,
        [],
        impl,
        testClientConfig
    )

    const addBob = await createCommit(
        { state: aliceGroup, cipherSuite: impl },
        { extraProposals: [addProposal(bob.publicPackage)] }
    )
    aliceGroup = addBob.newState

    const bobGroup = await joinGroup(
        addBob.welcome!,
        bob.publicPackage,
        bob.privatePackage,
        emptyPskIndex,
        impl,
        aliceGroup.ratchetTree,
        undefined,
        bobConfig
    )

    const addCharlie = await createCommit(
        { state: aliceGroup, cipherSuite: impl },
        { extraProposals: [addProposal(charlie.publicPackage)] }
    )

    if (addCharlie.commit.wireformat !== 'mls_private_message') {
        throw new Error('Expected private message')
    }

    // move past Charlie's notAfter, so the commit Bob is about to process
    // carries a KeyPackage that has since expired
    const realNow = Date.now
    Date.now = () => Number(shortLifetime.notAfter + 60n) * 1000

    try {
        await processPrivateMessage(
            bobGroup,
            addCharlie.commit.privateMessage,
            makePskIndex(bobGroup, {}),
            impl
        )
        return undefined
    } catch (error) {
        return error
    } finally {
        Date.now = realNow
    }
}

function credentialFor (name:string):Credential {
    return {
        credentialType: 'basic',
        identity: new TextEncoder().encode(name)
    }
}

function addProposal (keyPackage:KeyPackage):ProposalAdd {
    return { proposalType: 'add', add: { keyPackage } }
}
