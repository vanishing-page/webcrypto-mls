import { test } from '@substrate-system/tapzero'
import { skipReason } from '../helpers/skip.js'
import {
    createGroup,
    joinGroup,
    makePskIndex,
    nextEpochContext,
    type ClientState,
} from '../../src/client-state.js'
import { createCommit } from '../../src/create-commit.js'
import {
    createConfirmationTag,
    createContentCommitSignature,
} from '../../src/framed-content.js'
import { initializeEpoch } from '../../src/key-schedule.js'
import { constantTimeEqual } from '../../src/util/constant-time-compare.js'
import {
    protectPublicMessage,
} from '../../src/message-protection-public.js'
import { processMessage } from '../../src/process-messages.js'
import { emptyPskIndex } from '../../src/psk-index.js'
import type { Credential } from '../../src/credential.js'
import type { CiphersuiteName } from '../../src/crypto/ciphersuite.js'
import { getCiphersuiteFromName } from '../../src/crypto/ciphersuite.js'
import type { CiphersuiteImpl } from '../../src/crypto/ciphersuite.js'
import { getCipherSuite } from '../../src/crypto/get-ciphersuite-impl.js'
import { generateKeyPackage } from '../../src/key-package.js'
import type { PrivateKeyPackage } from '../../src/key-package.js'
import type { ProposalAdd } from '../../src/proposal.js'
import { defaultLifetime } from '../../src/lifetime.js'
import { defaultCapabilities } from '../../src/default-capabilities.js'
import type {
    FramedContentAuthDataCommit,
} from '../../src/framed-content.js'
import type {
    AuthenticatedContentCommit,
} from '../../src/authenticated-content.js'
import type { MlsPublicMessage } from '../../src/message.js'
import { ValidationError } from '../../src/mls-error.js'
import { testCiphersuites } from '../helpers/suite-filter.js'
import { testClientConfig } from '../helpers/client-config.js'

// A malicious committer can send an UpdatePathNode whose
// encrypted_path_secret vector is shorter than the copath resolution
// it encrypts to. Every member must refuse such a commit, not only the
// members in the short subtree: if the others accept it, the group
// forks.
//
// The group is alice, bob, charlie and dave in a four-leaf tree.
// Alice's filtered direct path is node 1 (copath: bob's leaf) and the
// root (copath: the subtree holding charlie and dave), so bob decrypts
// at the first UpdatePathNode and charlie at the second.

interface Setup {
    impl:CiphersuiteImpl
    alice:ClientState
    alicePrivate:PrivateKeyPackage
    bob:ClientState
    charlie:ClientState
}

async function setup (cipherSuite:CiphersuiteName):Promise<Setup> {
    const impl = await getCipherSuite(getCiphersuiteFromName(cipherSuite))

    async function makeMember (name:string) {
        const credential:Credential = {
            credentialType: 'basic',
            identity: new TextEncoder().encode(name),
        }
        return generateKeyPackage(
            credential,
            defaultCapabilities(),
            defaultLifetime(),
            [],
            impl,
        )
    }

    const alice = await makeMember('alice')
    const bob = await makeMember('bob')
    const charlie = await makeMember('charlie')
    const dave = await makeMember('dave')

    const groupId = new TextEncoder().encode('group1')

    const aliceGroup = await createGroup(
        groupId,
        alice.publicPackage,
        alice.privatePackage,
        [],
        impl,
        testClientConfig,
    )

    const add = (kp:typeof bob.publicPackage):ProposalAdd => ({
        proposalType: 'add',
        add: { keyPackage: kp },
    })

    const addAll = await createCommit(
        { state: aliceGroup, cipherSuite: impl },
        {
            extraProposals: [
                add(bob.publicPackage),
                add(charlie.publicPackage),
                add(dave.publicPackage),
            ],
        },
    )

    const join = (pkg:typeof bob) => joinGroup(
        addAll.welcome!,
        pkg.publicPackage,
        pkg.privatePackage,
        emptyPskIndex,
        impl,
        addAll.newState.ratchetTree,
        undefined,
        testClientConfig,
    )

    return {
        impl,
        alice: addAll.newState,
        alicePrivate: alice.privatePackage,
        bob: await join(bob),
        charlie: await join(charlie),
    }
}

/**
 * Alice's next commit, an empty one that still carries an UpdatePath,
 * re-signed and re-tagged with her real keys. With `shortNode`, the
 * UpdatePathNode at that index loses its last ciphertext; without it,
 * the content is unchanged and the result must be accepted.
 *
 * The confirmation tag covers the signature through the confirmed
 * transcript hash, and some signature algorithms are randomized, so
 * the tag is recomputed from the new epoch's key schedule. That needs
 * the commit secret, which the wrapped KDF captures where the key
 * schedule extracts it under alice's init secret.
 */
async function forgeCommit (
    s:Setup,
    shortNode?:number,
):Promise<{ forged:MlsPublicMessage; honest:MlsPublicMessage }> {
    const { alice, impl } = s
    const initSecret = alice.keySchedule.initSecret
    let commitSecret:Uint8Array|undefined
    const capturing:CiphersuiteImpl = {
        ...impl,
        kdf: {
            ...impl.kdf,
            extract (salt, ikm) {
                if (constantTimeEqual(salt, initSecret)) {
                    commitSecret = ikm.slice()
                }
                return impl.kdf.extract(salt, ikm)
            },
        },
    }
    const result = await createCommit(
        { state: alice, cipherSuite: capturing },
        { wireAsPublicMessage: true },
    )
    if (commitSecret === undefined) {
        throw new Error('Expected the commit secret to be captured')
    }
    if (result.commit.wireformat !== 'mls_public_message') {
        throw new Error('Expected public message')
    }

    const content = result.commit.publicMessage.content
    if (content.contentType !== 'commit' ||
        content.commit.path === undefined) {
        throw new Error('Expected a commit with an UpdatePath')
    }

    const nodes = content.commit.path.nodes.map((n, i) => (i === shortNode ?
        { ...n, encryptedPathSecret: n.encryptedPathSecret.slice(0, -1) } :
        n))

    const forgedContent = {
        ...content,
        commit: {
            ...content.commit,
            path: { ...content.commit.path, nodes },
        },
    }

    const { signature, framedContent } = await createContentCommitSignature(
        alice.groupContext,
        'mls_public_message',
        forgedContent.commit,
        forgedContent.sender,
        forgedContent.authenticatedData,
        s.alicePrivate.signaturePrivateKey,
        impl.signature,
    )

    const nextContext = await nextEpochContext(
        alice.groupContext,
        'mls_public_message',
        framedContent,
        signature,
        result.newState.groupContext.treeHash,
        alice.confirmationTag,
        impl.hash,
    )
    const epochSecrets = await initializeEpoch(
        initSecret,
        commitSecret,
        nextContext,
        new Uint8Array(impl.kdf.size),
        impl.kdf,
    )
    const confirmationTag = await createConfirmationTag(
        epochSecrets.keySchedule.confirmationKey,
        nextContext.confirmedTranscriptHash,
        impl.hash,
    )

    const authData:FramedContentAuthDataCommit = {
        contentType: 'commit',
        signature,
        confirmationTag,
    }

    const authenticatedContent:AuthenticatedContentCommit = {
        wireformat: 'mls_public_message',
        content: forgedContent,
        auth: authData,
    }

    const publicMessage = await protectPublicMessage(
        alice.keySchedule.membershipKey,
        alice.groupContext,
        authenticatedContent,
        impl,
    )

    return {
        forged: { wireformat: 'mls_public_message', publicMessage },
        honest: result.commit,
    }
}

async function receive (
    s:Setup,
    member:ClientState,
    message:MlsPublicMessage,
):Promise<ClientState> {
    const result = await processMessage(
        message,
        member,
        makePskIndex(member, {}),
        undefined,
        s.impl,
    )
    if (result.kind !== 'newState') throw new Error('Expected a new state')
    return result.newState
}

async function refusal (
    s:Setup,
    member:ClientState,
    message:MlsPublicMessage,
):Promise<unknown> {
    try {
        await receive(s, member, message)
    } catch (error) {
        return error
    }
    return undefined
}

function forEachSuite (
    name:string,
    body:(cs:CiphersuiteName, t:any) => Promise<void>,
) {
    for (const cs of testCiphersuites()) {
        test(`${name} ${cs}`, async (t) => {
            try {
                await body(cs as CiphersuiteName, t)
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

forEachSuite('forged commit with honest content is accepted',
    async (cs, t) => {
        const s = await setup(cs)
        const { forged } = await forgeCommit(s)
        const epoch = s.alice.groupContext.epoch

        const bob = await receive(s, s.bob, forged)
        const charlie = await receive(s, s.charlie, forged)

        t.ok(bob.groupContext.epoch === epoch + 1n,
            'bob accepts the re-signed honest commit')
        t.ok(charlie.groupContext.epoch === epoch + 1n,
            'charlie accepts the re-signed honest commit')
    })

forEachSuite('UpdatePath short in own subtree is refused', async (cs, t) => {
    const s = await setup(cs)
    // node 0 encrypts to bob
    const { forged } = await forgeCommit(s, 0)

    t.ok(await refusal(s, s.bob, forged) instanceof ValidationError,
        'bob refuses a commit short in its own subtree')
})

forEachSuite('UpdatePath short anywhere is refused by every member',
    async (cs, t) => {
        const s = await setup(cs)
        // node 1 encrypts to the subtree holding charlie and dave
        const { forged, honest } = await forgeCommit(s, 1)
        const epoch = s.alice.groupContext.epoch

        t.ok(await refusal(s, s.charlie, forged) instanceof ValidationError,
            'charlie, inside the short subtree, refuses the commit')
        t.ok(await refusal(s, s.bob, forged) instanceof ValidationError,
            'bob, outside the short subtree, refuses the commit too')

        const bob = await receive(s, s.bob, honest)
        const charlie = await receive(s, s.charlie, honest)
        t.ok(bob.groupContext.epoch === epoch + 1n,
            'bob still processes the honest commit for the same epoch')
        t.ok(charlie.groupContext.epoch === epoch + 1n,
            'charlie still processes the honest commit for the same epoch')
    })
