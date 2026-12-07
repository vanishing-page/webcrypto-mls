import { test } from '@substrate-system/tapzero'
import { skipReason } from '../helpers/skip.js'
import { createGroup, joinGroup } from '../../src/client-state.js'
import {
    createCommit,
    createGroupInfoWithExternalPubAndRatchetTree,
    joinGroupExternal,
} from '../../src/create-commit.js'
import { emptyPskIndex } from '../../src/psk-index.js'
import type { Credential } from '../../src/credential.js'
import type { CiphersuiteName } from '../../src/crypto/ciphersuite.js'
import {
    getCiphersuiteFromName
} from '../../src/crypto/ciphersuite.js'
import { getCipherSuite } from '../../src/crypto/get-ciphersuite-impl.js'
import { generateKeyPackage } from '../../src/key-package.js'
import type { Proposal, ProposalAdd } from '../../src/proposal.js'
import { defaultLifetime } from '../../src/lifetime.js'
import type { Capabilities } from '../../src/capabilities.js'
import {
    createProposal,
    createUpdateProposal,
    processPrivateMessage,
} from '../../src/index.js'
import { ValidationError } from '../../src/mls-error.js'
import { testCiphersuites } from '../helpers/suite-filter.js'
import { testClientConfig } from '../helpers/client-config.js'
import { testEveryoneCanMessageEveryone } from './common.js'
import type { ClientConfig } from '../../src/client-config.js'
import type { ClientState } from '../../src/client-state.js'
import { makePskIndex } from '../../src/client-state.js'
import type { CiphersuiteImpl } from '../../src/crypto/ciphersuite.js'
import { defaultCapabilities } from '../../src/default-capabilities.js'
import { createContentCommitSignature } from '../../src/framed-content.js'
import {
    protectPublicMessage
} from '../../src/message-protection-public.js'
import type { PublicMessage } from '../../src/public-message.js'
import type { SignatureSecretKey } from '../../src/crypto/signature.js'
import { bytesToBase64 } from '../../src/util/byte-array.js'
import type { MLSMessage } from '../../src/message.js'
import type { ProposalOrRef } from '../../src/proposal-or-ref-type.js'
import { processPublicMessage } from '../../src/process-messages.js'

for (const cs of testCiphersuites()) {
    test('Unsupported custom proposal is filtered by reference, ' +
        `rejected by value ${cs}`, async (t) => {
        try {
            await unsupportedCustomProposalFilteredOrRejected(
                cs as CiphersuiteName, t)
        } catch (error:any) {
            if (error?.name === 'NotSupportedError' || error?.name === 'DependencyError') {
                t.comment(`Skipping ${cs}: ${skipReason(error)}`)
                return
            }
            throw error
        }
    })

    test(`Standalone custom proposal is accepted into unappliedProposals ${cs}`, async (t) => {
        try {
            await standaloneCustomProposalAcceptedIntoUnapplied(cs as CiphersuiteName, t)
        } catch (error:any) {
            if (error?.name === 'NotSupportedError' || error?.name === 'DependencyError') {
                t.comment(`Skipping ${cs}: ${skipReason(error)}`)
                return
            }
            throw error
        }
    })
}

async function setupAliceAndBob (cipherSuite:CiphersuiteName, customProposalType:number) {
    const impl = await getCipherSuite(getCiphersuiteFromName(cipherSuite))

    const capabilities:Capabilities = {
        extensions: [],
        credentials: ['basic'],
        proposals: [customProposalType],
        versions: ['mls10'],
        ciphersuites: [cipherSuite],
    }

    const aliceCredential:Credential = {
        credentialType: 'basic',
        identity: new TextEncoder().encode('alice')
    }
    const alice = await generateKeyPackage(aliceCredential, capabilities, defaultLifetime(), [], impl)

    const groupId = new TextEncoder().encode('group1')

    // note: no `supportedCustomProposalTypes` opt-in on the default clientConfig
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
    const bob = await generateKeyPackage(bobCredential, capabilities, defaultLifetime(), [], impl)

    const addBobProposal:ProposalAdd = {
        proposalType: 'add',
        add: { keyPackage: bob.publicPackage },
    }

    const addBobCommitResult = await createCommit(
        { state: aliceGroup, cipherSuite: impl },
        { extraProposals: [addBobProposal] },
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

    return { impl, aliceGroup, bobGroup }
}

// alice's configuration does not support the type bob proposes. By
// reference, her commit filter leaves it out; by value, it still throws.
async function unsupportedCustomProposalFilteredOrRejected (
    cipherSuite:CiphersuiteName,
    t:any,
) {
    const customProposalType = 8
    const { impl, aliceGroup, bobGroup } = await setupAliceAndBob(cipherSuite, customProposalType)

    const customProposal:Proposal = {
        proposalType: customProposalType,
        proposalData: new TextEncoder().encode('custom proposal data'),
    }

    const createProposalResult = await createProposal(bobGroup, false, customProposal, impl)

    if (createProposalResult.message.wireformat !== 'mls_private_message') throw new Error('Expected private message')

    const processProposalResult = await processPrivateMessage(
        aliceGroup,
        createProposalResult.message.privateMessage,
        emptyPskIndex,
        impl,
        () => 'accept',
    )

    const aliceGroupWithProposal = processProposalResult.newState

    const committed = await createCommit({
        state: aliceGroupWithProposal,
        cipherSuite: impl,
    })
    if (committed.commit.wireformat !== 'mls_private_message') {
        throw new Error('Expected private message')
    }
    const bobAfter = await processPrivateMessage(
        createProposalResult.newState,
        committed.commit.privateMessage,
        emptyPskIndex,
        impl,
        () => 'accept',
    )
    t.equal(
        bobAfter.newState.groupContext.epoch,
        committed.newState.groupContext.epoch,
        'the commit leaving the unsupported proposal out is accepted',
    )

    let thrown:unknown
    try {
        await createCommit(
            { state: aliceGroupWithProposal, cipherSuite: impl },
            { extraProposals: [customProposal] },
        )
    } catch (error) {
        thrown = error
    }

    t.ok(thrown instanceof ValidationError,
        'committing an unsupported custom proposal by value throws ' +
        'ValidationError')
}

async function standaloneCustomProposalAcceptedIntoUnapplied (
    cipherSuite:CiphersuiteName,
    t:any,
) {
    const customProposalType = 9
    const { impl, aliceGroup, bobGroup } = await setupAliceAndBob(cipherSuite, customProposalType)

    const customProposal:Proposal = {
        proposalType: customProposalType,
        proposalData: new TextEncoder().encode('another custom proposal'),
    }

    const createProposalResult = await createProposal(bobGroup, false, customProposal, impl)

    if (createProposalResult.message.wireformat !== 'mls_private_message') throw new Error('Expected private message')

    const processProposalResult = await processPrivateMessage(
        aliceGroup,
        createProposalResult.message.privateMessage,
        emptyPskIndex,
        impl,
        (p) => {
            if (p.kind !== 'proposal') throw new Error('Expected proposal')
            return 'accept'
        },
    )

    const aliceGroupWithProposal = processProposalResult.newState

    const unapplied = Object.values(aliceGroupWithProposal.unappliedProposals)
    t.equal(unapplied.length, 1, 'standalone custom proposal is stored in unappliedProposals')
    t.deepEqual(unapplied[0]?.proposal, customProposal, 'stored proposal matches the sent custom proposal')
}

// ---------------------------------------------------------------------
// A custom proposal type in a commit must be listed by every member that
// continues into the next epoch, whatever each receiver's own
// configuration allows. Otherwise members with different configurations
// disagree about the commit and the group forks.
// ---------------------------------------------------------------------

// listed by everyone
const LISTED = 8
// listed by alice and bob, not by charlie
const UNLISTED_BY_CHARLIE = 9
// a GREASE value, listed by everyone
const GREASE = 0x0a0a

// every member's own configuration supports every type above, so only
// the leaf capabilities decide
const permissiveConfig:ClientConfig = {
    ...testClientConfig,
    supportedCustomProposalTypes: [LISTED, UNLISTED_BY_CHARLIE, GREASE],
}

/**
 * `cs` with signing made deterministic: the same message bytes get the
 * same signature for the life of the test. The confirmed transcript
 * hash covers the commit's signature, so re-signing an unchanged commit
 * under a hedged scheme (ML-DSA) would make the honest confirmation tag
 * stale and the forging control could not pass.
 */
function withRepeatableSignatures (cs:CiphersuiteImpl):CiphersuiteImpl {
    const signed = new Map<string, Uint8Array>()
    return {
        ...cs,
        signature: {
            ...cs.signature,
            async sign (key, message) {
                const id = bytesToBase64(message)
                let signature = signed.get(id)
                if (signature === undefined) {
                    signature = await cs.signature.sign(key, message)
                    signed.set(id, signature)
                }
                return signature.slice()
            },
        },
    }
}

function run (
    name:string,
    body:(t:any, impl:CiphersuiteImpl) => Promise<void>,
) {
    for (const cs of testCiphersuites()) {
        test(`${name} ${cs}`, async (t) => {
            let impl:CiphersuiteImpl
            try {
                impl = await getCipherSuite(
                    getCiphersuiteFromName(cs as CiphersuiteName))
                await impl.signature.keygen()
            } catch (error:any) {
                if (error?.name === 'NotSupportedError' ||
                    error?.name === 'DependencyError') {
                    t.comment(`Skipping ${cs}: ${skipReason(error)}`)
                    return
                }
                throw error
            }
            await body(t, withRepeatableSignatures(impl))
        })
    }
}

function caps (cs:CiphersuiteImpl, proposals:number[]):Capabilities {
    return {
        ...defaultCapabilities(),
        ciphersuites: [cs.name],
        proposals,
    }
}

function basic (name:string):Credential {
    return {
        credentialType: 'basic',
        identity: new TextEncoder().encode(name),
    }
}

async function member (name:string, proposals:number[], cs:CiphersuiteImpl) {
    return generateKeyPackage(basic(name), caps(cs, proposals),
        defaultLifetime(), [], cs)
}

/**
 * alice, bob and charlie, where charlie's leaf does not list
 * UNLISTED_BY_CHARLIE.
 */
async function threeMembers (cs:CiphersuiteImpl) {
    const everything = [LISTED, UNLISTED_BY_CHARLIE, GREASE]
    const alice = await member('alice', everything, cs)
    const bob = await member('bob', everything, cs)
    const charlie = await member('charlie', [LISTED, GREASE], cs)

    const created = await createGroup(
        new TextEncoder().encode('group1'),
        alice.publicPackage,
        alice.privatePackage,
        [],
        cs,
        permissiveConfig,
    )

    const added = await createCommit({ state: created, cipherSuite: cs }, {
        extraProposals: [bob, charlie].map((kp) => ({
            proposalType: 'add' as const,
            add: { keyPackage: kp.publicPackage },
        })),
    })

    const join = (kp:typeof bob) => joinGroup(
        added.welcome!,
        kp.publicPackage,
        kp.privatePackage,
        emptyPskIndex,
        cs,
        added.newState.ratchetTree,
        undefined,
        permissiveConfig,
    )

    return {
        alice: added.newState,
        aliceKeys: alice,
        bob: await join(bob),
        charlie: await join(charlie),
    }
}

function custom (proposalType:number):Proposal {
    return {
        proposalType,
        proposalData: new TextEncoder().encode('custom'),
    }
}

async function refusal (f:() => Promise<unknown>):Promise<unknown> {
    try {
        await f()
    } catch (error) {
        return error
    }
    return undefined
}

/**
 * Re-signs a member's public commit after `edit` changes its proposals,
 * and recomputes the membership tag. The confirmation tag is left as
 * the honest commit's, so a receiver that gets past proposal validation
 * refuses with a CryptoVerificationError: a ValidationError can only
 * come from a check on the proposals.
 */
async function resignMemberCommit (
    committer:ClientState,
    signaturePrivateKey:SignatureSecretKey,
    message:MLSMessage,
    edit:(proposals:ProposalOrRef[]) => ProposalOrRef[],
    cs:CiphersuiteImpl,
):Promise<PublicMessage> {
    if (message.wireformat !== 'mls_public_message') {
        throw new Error('Expected a public message')
    }
    const { content, auth } = message.publicMessage
    if (content.contentType !== 'commit' || auth.contentType !== 'commit') {
        throw new Error('Expected a commit')
    }

    const commit = {
        ...content.commit,
        proposals: edit(content.commit.proposals),
    }
    const { signature } = await createContentCommitSignature(
        committer.groupContext,
        'mls_public_message',
        commit,
        content.sender,
        content.authenticatedData,
        signaturePrivateKey,
        cs.signature,
    )

    return protectPublicMessage(
        committer.keySchedule.membershipKey,
        committer.groupContext,
        {
            wireformat: 'mls_public_message',
            content: { ...content, commit },
            auth: { ...auth, signature },
        },
        cs,
    )
}

function retype (to:number) {
    return (proposals:ProposalOrRef[]) => proposals.map((p) =>
        p.proposalOrRefType === 'proposal' &&
        typeof p.proposal.proposalType === 'number' ?
            { ...p, proposal: custom(to) } :
            p)
}

/**
 * alice commits a LISTED custom proposal as a public message, and the
 * commit is re-signed with the custom proposal's type changed to `to`.
 */
async function forgedCustomCommit (
    group:Awaited<ReturnType<typeof threeMembers>>,
    to:number,
    cs:CiphersuiteImpl,
    extra:Proposal[] = [],
) {
    const honest = await createCommit(
        { state: group.alice, cipherSuite: cs },
        {
            wireAsPublicMessage: true,
            extraProposals: [...extra, custom(LISTED)],
        },
    )
    return resignMemberCommit(group.alice,
        group.aliceKeys.privatePackage.signaturePrivateKey,
        honest.commit, retype(to), cs)
}

function receive (state:ClientState, msg:PublicMessage, cs:CiphersuiteImpl) {
    return processPublicMessage(state, msg, makePskIndex(state, {}), cs)
}

run('control: a re-signed but unchanged custom commit is accepted',
    async (t, cs) => {
        const group = await threeMembers(cs)
        const forged = await forgedCustomCommit(group, LISTED, cs)

        for (const [name, state] of [
            ['bob', group.bob],
            ['charlie', group.charlie],
        ] as const) {
            const result = await receive(state, forged, cs)
            t.equal(result.newState.groupContext.epoch,
                state.groupContext.epoch + 1n,
                `${name} reaches the next epoch`)
        }
    })

run('a custom type one member does not list is refused by everyone',
    async (t, cs) => {
        const group = await threeMembers(cs)

        const own = await refusal(() => createCommit(
            { state: group.alice, cipherSuite: cs },
            { extraProposals: [custom(UNLISTED_BY_CHARLIE)] }))
        t.ok(own instanceof ValidationError, 'the committer refuses')

        const forged = await forgedCustomCommit(group,
            UNLISTED_BY_CHARLIE, cs)
        for (const [name, state] of [
            ['bob', group.bob],
            ['charlie', group.charlie],
        ] as const) {
            const error = await refusal(() => receive(state, forged, cs))
            t.ok(error instanceof ValidationError,
                `${name} refuses with a ValidationError`)
        }
    })

run('a GREASE custom type is refused even when every leaf lists it',
    async (t, cs) => {
        const group = await threeMembers(cs)

        const own = await refusal(() => createCommit(
            { state: group.alice, cipherSuite: cs },
            { extraProposals: [custom(GREASE)] }))
        t.ok(own instanceof ValidationError, 'the committer refuses')

        const forged = await forgedCustomCommit(group, GREASE, cs)
        for (const [name, state] of [
            ['bob', group.bob],
            ['charlie', group.charlie],
        ] as const) {
            const error = await refusal(() => receive(state, forged, cs))
            t.ok(error instanceof ValidationError,
                `${name} refuses with a ValidationError`)
        }
    })

run('the same custom type is accepted when its commit removes charlie',
    async (t, cs) => {
        const group = await threeMembers(cs)
        const removeCharlie:Proposal = {
            proposalType: 'remove',
            remove: { removed: group.charlie.privatePath.leafIndex },
        }

        const committed = await createCommit(
            { state: group.alice, cipherSuite: cs },
            {
                wireAsPublicMessage: true,
                extraProposals: [removeCharlie, custom(UNLISTED_BY_CHARLIE)],
            },
        )
        if (committed.commit.wireformat !== 'mls_public_message') {
            throw new Error('Expected a public message')
        }

        const bob = await receive(group.bob, committed.commit.publicMessage,
            cs)
        t.equal(bob.newState.groupContext.epoch,
            group.bob.groupContext.epoch + 1n, 'bob reaches the next epoch')
        await testEveryoneCanMessageEveryone(
            [committed.newState, bob.newState], cs, t)
    })

run('an Update in the same commit does not make charlie support the type',
    async (t, cs) => {
        const group = await threeMembers(cs)

        // charlie proposes an Update that lists the type
        const update = await createUpdateProposal(group.charlie, true, cs, {
            leafNodePatch: {
                capabilities: caps(cs,
                    [LISTED, UNLISTED_BY_CHARLIE, GREASE]),
            },
        })
        if (update.message.wireformat !== 'mls_public_message') {
            throw new Error('Expected a public message')
        }
        const withUpdate = {
            ...group,
            alice: (await receive(group.alice,
                update.message.publicMessage, cs)).newState,
            bob: (await receive(group.bob,
                update.message.publicMessage, cs)).newState,
            charlie: update.newState,
        }

        const own = await refusal(() => createCommit(
            { state: withUpdate.alice, cipherSuite: cs },
            { extraProposals: [custom(UNLISTED_BY_CHARLIE)] }))
        t.ok(own instanceof ValidationError, 'the committer refuses')

        const honest = await createCommit(
            { state: withUpdate.alice, cipherSuite: cs },
            { wireAsPublicMessage: true, extraProposals: [custom(LISTED)] },
        )
        if (honest.commit.wireformat !== 'mls_public_message' ||
            honest.commit.publicMessage.content.contentType !== 'commit') {
            throw new Error('Expected a public commit')
        }
        t.ok(honest.commit.publicMessage.content.commit.proposals.some(
            (p) => p.proposalOrRefType === 'reference'),
        'the commit carries charlie\'s Update')

        const forged = await resignMemberCommit(withUpdate.alice,
            group.aliceKeys.privatePackage.signaturePrivateKey,
            honest.commit, retype(UNLISTED_BY_CHARLIE), cs)
        const error = await refusal(() =>
            receive(withUpdate.bob, forged, cs))
        t.ok(error instanceof ValidationError,
            'bob refuses with a ValidationError')

        const control = await resignMemberCommit(withUpdate.alice,
            group.aliceKeys.privatePackage.signaturePrivateKey,
            honest.commit, retype(LISTED), cs)
        const accepted = await receive(withUpdate.bob, control, cs)
        t.equal(accepted.newState.groupContext.epoch,
            withUpdate.bob.groupContext.epoch + 1n,
            'control: bob accepts the unchanged commit')
    })

/**
 * dave joins by external commit, and the commit is re-signed after
 * `edit` changes its proposals. As with `resignMemberCommit`, the
 * confirmation tag is the honest one.
 */
async function forgedExternalCommit (
    group:Awaited<ReturnType<typeof threeMembers>>,
    edit:(proposals:ProposalOrRef[]) => ProposalOrRef[],
    cs:CiphersuiteImpl,
):Promise<PublicMessage> {
    const dave = await member('dave', [LISTED], cs)
    const groupInfo = await createGroupInfoWithExternalPubAndRatchetTree(
        group.alice, [], cs)
    const joined = await joinGroupExternal(groupInfo, dave.publicPackage,
        dave.privatePackage, false, cs, undefined, permissiveConfig)

    const { content, auth } = joined.publicMessage
    if (content.contentType !== 'commit' || auth.contentType !== 'commit') {
        throw new Error('Expected a commit')
    }
    const commit = {
        ...content.commit,
        proposals: edit(content.commit.proposals),
    }
    const { signature } = await createContentCommitSignature(
        group.alice.groupContext,
        'mls_public_message',
        commit,
        content.sender,
        content.authenticatedData,
        dave.privatePackage.signaturePrivateKey,
        cs.signature,
    )
    return protectPublicMessage(
        new Uint8Array(),
        group.alice.groupContext,
        {
            wireformat: 'mls_public_message',
            content: { ...content, commit },
            auth: { ...auth, signature },
        },
        cs,
    )
}

run('an external commit carrying a custom proposal is refused',
    async (t, cs) => {
        const group = await threeMembers(cs)

        const control = await forgedExternalCommit(group, (p) => p, cs)
        const accepted = await receive(group.bob, control, cs)
        t.equal(accepted.newState.groupContext.epoch,
            group.bob.groupContext.epoch + 1n,
            'control: bob accepts the re-signed external commit')

        const forged = await forgedExternalCommit(group, (p) => [
            ...p,
            { proposalOrRefType: 'proposal', proposal: custom(LISTED) },
        ], cs)
        for (const [name, state] of [
            ['alice', group.alice],
            ['bob', group.bob],
        ] as const) {
            const error = await refusal(() => receive(state, forged, cs))
            t.ok(error instanceof ValidationError,
                `${name} refuses with a ValidationError`)
        }
    })

run('a custom proposal charlie does not list is still stored on receipt',
    async (t, cs) => {
        const group = await threeMembers(cs)

        const proposed = await createProposal(group.bob, true,
            custom(UNLISTED_BY_CHARLIE), cs)
        if (proposed.message.wireformat !== 'mls_public_message') {
            throw new Error('Expected a public message')
        }

        for (const [name, state] of [
            ['alice', group.alice],
            ['charlie', group.charlie],
        ] as const) {
            const received = await receive(state,
                proposed.message.publicMessage, cs)
            const stored = Object.values(received.newState.unappliedProposals)
            t.equal(stored.length, 1, `${name} stores the proposal`)
        }
    })
