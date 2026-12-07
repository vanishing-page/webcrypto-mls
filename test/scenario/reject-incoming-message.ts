import { test } from '@substrate-system/tapzero'
import { skipReason } from '../helpers/skip.js'
import { createGroup, joinGroup } from '../../src/client-state.js'
import { createCommit } from '../../src/create-commit.js'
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
import { defaultCapabilities } from '../../src/default-capabilities.js'
import { createProposal } from '../../src/index.js'
import { createApplicationMessage } from '../../src/create-message.js'
import type { CiphersuiteImpl } from '../../src/crypto/ciphersuite.js'
import type { MLSMessage } from '../../src/message.js'
import { decodeMlsMessage, encodeMlsMessage } from '../../src/message.js'
import { decryptSenderData } from '../../src/private-message.js'
import type { SenderData } from '../../src/sender.js'
import { testEveryoneCanMessageEveryone } from './common.js'
import { processMessage } from '../../src/process-messages.js'
import { encodeExternalSenders } from '../../src/external-sender.js'
import type { WireformatName } from '../../src/wireformat.js'
import { testCiphersuites } from '../helpers/suite-filter.js'
import { testClientConfig } from '../helpers/client-config.js'

for (const cs of testCiphersuites()) {
    test('Reject incoming message ' + cs, async (t) => {
        try {
            await rejectIncomingMessagesTest(t, cs as CiphersuiteName, true)
        } catch (error:any) {
            // Skip ciphersuites not supported in the current environment (e.g., X448/Ed448 in browsers)
            if (error?.name === 'NotSupportedError' || error?.name === 'DependencyError') {
                t.comment(`Skipping ${cs}: ${skipReason(error)}`)
                return
            }
            throw error
        }
        await rejectIncomingMessagesTest(t, cs as CiphersuiteName, false)
    })
}

async function rejectIncomingMessagesTest (t:any, cipherSuite:CiphersuiteName, publicMessage:boolean) {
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
    const preferredWireformat:WireformatName = publicMessage ? 'mls_public_message' : 'mls_private_message'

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
            wireAsPublicMessage: publicMessage,
            extraProposals: [addBobProposal],
        },
    )

    aliceGroup = addBobCommitResult.newState

    let bobGroup = await joinGroup(
        addBobCommitResult.welcome!,
        bob.publicPackage,
        bob.privatePackage,
        emptyPskIndex,
        impl,
        aliceGroup.ratchetTree,
        undefined,
        testClientConfig
    )

    const bobProposeExtensions:Proposal = {
        proposalType: 'group_context_extensions',
        groupContextExtensions: {
            extensions: [
                {
                    extensionType: 'external_senders',
                    extensionData: encodeExternalSenders([{
                        credential: { credentialType: 'basic', identity: new Uint8Array() },
                        signaturePublicKey: new Uint8Array(),
                    }]),
                },
            ],
        },
    }

    const createExtensionsProposalResults = await createProposal(bobGroup, publicMessage, bobProposeExtensions, impl)

    bobGroup = createExtensionsProposalResults.newState

    if (createExtensionsProposalResults.message.wireformat !== preferredWireformat) { throw new Error(`Expected ${preferredWireformat} message`) }

    // alice rejects the proposal
    const aliceRejectsProposalResult = await processMessage(
        createExtensionsProposalResults.message,
        aliceGroup,
        emptyPskIndex,
        () => 'reject',
        impl,
    )

    aliceGroup = aliceRejectsProposalResult.newState

    t.deepEqual(aliceGroup.unappliedProposals, {}, 'alice should have no unapplied proposals after rejecting')

    // alice commits without the proposal
    const aliceCommitResult = await createCommit(
        {
            state: aliceGroup,
            cipherSuite: impl,
        },
        {
            wireAsPublicMessage: publicMessage,
        },
    )

    aliceGroup = aliceCommitResult.newState

    if (aliceCommitResult.commit.wireformat !== preferredWireformat) { throw new Error(`Expected ${preferredWireformat} message`) }

    const bobRejectsAliceCommitResult = await processMessage(
        aliceCommitResult.commit,
        bobGroup,
        emptyPskIndex,
        () => 'reject',
        impl,
    )

    // group context and keySchedule haven't changed since bob rejected the commit
    t.deepEqual(bobRejectsAliceCommitResult.newState.groupContext, bobGroup.groupContext, 'group context should not change after rejecting commit')
    t.deepEqual(bobRejectsAliceCommitResult.newState.keySchedule, bobGroup.keySchedule, 'key schedule should not change after rejecting commit')
}

for (const cs of testCiphersuites()) {
    test('a rejected commit leaves a usable state ' + cs, async (t) => {
        try {
            await rejectedCommitTest(t, cs as CiphersuiteName, false)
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
        await rejectedCommitTest(t, cs as CiphersuiteName, true)
    })
}

/** Every buffer reachable from `value`, walking objects and Maps. */
function collectBuffers (
    value:unknown,
    out = new Set<Uint8Array>(),
    seen = new Set<unknown>(),
):Set<Uint8Array> {
    if (value === null || typeof value !== 'object') return out
    if (seen.has(value)) return out
    seen.add(value)
    if (value instanceof Uint8Array) {
        out.add(value)
        return out
    }
    const children = value instanceof Map ?
        [...value.keys(), ...value.values()] :
        Object.values(value)
    for (const child of children) collectBuffers(child, out, seen)
    return out
}

function framed (message:MLSMessage) {
    if (
        message.wireformat !== 'mls_private_message' &&
        message.wireformat !== 'mls_public_message'
    ) throw new Error('Expected a framed message')
    return message
}

/**
 * The sender data of a private message as it crossed the wire: encoded,
 * decoded, and decrypted with the epoch's sender data secret.
 */
async function wireSenderData (
    message:MLSMessage,
    senderDataSecret:Uint8Array,
    impl:CiphersuiteImpl,
):Promise<SenderData | undefined> {
    const decoded = decodeMlsMessage(encodeMlsMessage(message), 0)?.[0]
    if (decoded?.wireformat !== 'mls_private_message') {
        throw new Error('Expected a private message on the wire')
    }
    return decryptSenderData(decoded.privateMessage, senderDataSecret, impl)
}

async function rejectedCommitTest (
    t:any,
    cipherSuite:CiphersuiteName,
    publicMessage:boolean,
) {
    const impl = await getCipherSuite(getCiphersuiteFromName(cipherSuite))
    const mode = publicMessage ? 'public' : 'private'
    const member = (name:string) => generateKeyPackage(
        { credentialType: 'basic', identity: new TextEncoder().encode(name) },
        defaultCapabilities(),
        defaultLifetime(),
        [],
        impl,
    )
    const alice = await member('alice')
    const bob = await member('bob')
    const charlie = await member('charlie')

    const created = await createGroup(
        new TextEncoder().encode('group'),
        alice.publicPackage,
        alice.privatePackage,
        [],
        impl,
        testClientConfig,
    )
    const addBob = await createCommit(
        { state: created, cipherSuite: impl },
        {
            wireAsPublicMessage: publicMessage,
            extraProposals: [{
                proposalType: 'add',
                add: { keyPackage: bob.publicPackage },
            }],
        },
    )
    let aliceGroup = addBob.newState
    let bobGroup = await joinGroup(
        addBob.welcome!,
        bob.publicPackage,
        bob.privatePackage,
        emptyPskIndex,
        impl,
        aliceGroup.ratchetTree,
        undefined,
        testClientConfig,
    )

    // the delivery service drops this commit, so bob never sees it
    const rejected = await createCommit(
        { state: aliceGroup, cipherSuite: impl },
        { wireAsPublicMessage: publicMessage },
    )
    const onReject = rejected.newStateOnReject
    t.ok(onReject.groupContext.epoch === aliceGroup.groupContext.epoch,
        `${mode}: the state on reject stays in the current epoch`)

    const reachable = collectBuffers(onReject)
    t.ok(rejected.consumedOnReject.length > 0,
        `${mode}: a rejected commit lists secrets to wipe`)
    t.ok(rejected.consumedOnReject.every((b) => !reachable.has(b)),
        `${mode}: no buffer listed on reject is reachable from the state ` +
        'on reject')
    const senderDataKey = aliceGroup.keySchedule.senderDataSecret.slice()
    for (const buffer of rejected.consumedOnReject) buffer.fill(0)
    aliceGroup = onReject

    // an application message, then a handshake message, both processed
    // by bob in the epoch the rejected commit would have left (a member
    // holding a proposal may not send application messages)
    const sent = await createApplicationMessage(
        aliceGroup, new TextEncoder().encode('after reject'), impl)
    aliceGroup = sent.newState
    const bobGotMessage = await processMessage(
        {
            wireformat: 'mls_private_message',
            privateMessage: sent.privateMessage,
        },
        bobGroup,
        emptyPskIndex,
        undefined,
        impl,
    )
    t.equal(bobGotMessage.kind, 'applicationMessage',
        `${mode}: bob reads the message alice sent after the reject`)
    bobGroup = bobGotMessage.newState

    const proposed = await createProposal(aliceGroup, publicMessage, {
        proposalType: 'add',
        add: { keyPackage: charlie.publicPackage },
    }, impl)
    aliceGroup = proposed.newState

    if (!publicMessage) {
        const commitSender = await wireSenderData(
            rejected.commit, senderDataKey, impl)
        const proposalSender = await wireSenderData(
            proposed.message, senderDataKey, impl)
        t.ok(commitSender !== undefined && proposalSender !== undefined,
            `${mode}: both sender data decrypt`)
        t.ok(commitSender!.generation !== proposalSender!.generation,
            `${mode}: the rejected commit and the next handshake message ` +
            'carry different generations')
    }

    const bobGotProposal = await processMessage(
        framed(proposed.message), bobGroup, emptyPskIndex, undefined, impl)
    bobGroup = bobGotProposal.newState

    // the next commit carries alice's proposal, and bob follows it
    const accepted = await createCommit(
        { state: aliceGroup, cipherSuite: impl },
        { wireAsPublicMessage: publicMessage },
    )
    const bobGotCommit = await processMessage(
        framed(accepted.commit), bobGroup, emptyPskIndex, undefined, impl)
    aliceGroup = accepted.newState
    bobGroup = bobGotCommit.newState
    t.ok(bobGroup.groupContext.epoch === aliceGroup.groupContext.epoch,
        `${mode}: bob follows alice's next commit`)
    const charlieGroup = await joinGroup(
        accepted.welcome!,
        charlie.publicPackage,
        charlie.privatePackage,
        emptyPskIndex,
        impl,
        aliceGroup.ratchetTree,
        undefined,
        testClientConfig,
    )
    await testEveryoneCanMessageEveryone(
        [aliceGroup, bobGroup, charlieGroup], impl, t)
}
