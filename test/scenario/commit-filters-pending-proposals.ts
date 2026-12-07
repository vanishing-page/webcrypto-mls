import { test } from '@substrate-system/tapzero'
import { skipReason } from '../helpers/skip.js'
import type { ClientState } from '../../src/client-state.js'
import { createGroup, joinGroup } from '../../src/client-state.js'
import { createCommit } from '../../src/create-commit.js'
import {
    createApplicationMessage,
    createProposal
} from '../../src/create-message.js'
import { processMessage } from '../../src/process-messages.js'
import { acceptAll } from '../../src/incoming-message-action.js'
import { emptyPskIndex } from '../../src/psk-index.js'
import type {
    CiphersuiteImpl,
    CiphersuiteName
} from '../../src/crypto/ciphersuite.js'
import { getCiphersuiteFromName } from '../../src/crypto/ciphersuite.js'
import { getCipherSuite } from '../../src/crypto/get-ciphersuite-impl.js'
import { signWithLabel } from '../../src/crypto/signature.js'
import { generateKeyPackage } from '../../src/key-package.js'
import type { LeafNodeUpdate } from '../../src/leaf-node.js'
import { encodeLeafNodeTBS } from '../../src/leaf-node.js'
import type { MLSMessage } from '../../src/message.js'
import type { Proposal } from '../../src/proposal.js'
import type { Extension } from '../../src/extension.js'
import {
    encodeRequiredCapabilities
} from '../../src/required-capabilities.js'
import { defaultLifetime } from '../../src/lifetime.js'
import { defaultCapabilities } from '../../src/default-capabilities.js'
import { ValidationError } from '../../src/mls-error.js'
import { leafToNodeIndex, toLeafIndex } from '../../src/treemath.js'
import type { Capabilities } from '../../src/capabilities.js'
import type { ClientConfig } from '../../src/client-config.js'
import type {
    IncomingMessageCallback
} from '../../src/incoming-message-action.js'
import {
    sampleCiphersuites,
    testCiphersuites
} from '../helpers/suite-filter.js'
import { testClientConfig } from '../helpers/client-config.js'
import { testEveryoneCanMessageEveryone } from './common.js'

// RFC 9420 section 12.2: a committer bundles only the pending proposals
// that survive filtering, so ordinary concurrency between honest members
// cannot make the next commit throw and wedge the group.
const CASES:[string, (t:any, impl:CiphersuiteImpl) => Promise<void>][] = [
    ['two Removes of one member collapse to one', concurrentRemoves],
    ['an Update from a removed leaf is left out', updateOfRemovedLeaf],
    ['the committer\'s own Update is left out', committerOwnUpdate],
    ['identical pending proposals collapse to one', identicalAdds],
    ['an invalid by-value proposal still rejects', invalidByValue],
]

for (const cs of sampleCiphersuites()) {
    for (const [name, run] of CASES) {
        test(name + ' - ' + cs, async (t) => {
            try {
                const impl = await getCipherSuite(
                    getCiphersuiteFromName(cs as CiphersuiteName))
                await run(t, impl)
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

// A pending custom proposal no commit could carry -- its type is outside
// the committer's own configuration, or some member left after the kept
// Removes does not list it -- is dropped rather than wedging the
// committer.
const CUSTOM_CASES:[string, (t:any, impl:CiphersuiteImpl) => Promise<void>][] =
    [
        ['a custom proposal charlie does not list is left out',
            customUnlistedByCharlie],
        ['a custom proposal the committer does not support is left out',
            customUnsupportedByCommitter],
        ['a custom proposal is kept when a kept Remove takes charlie out',
            customKeptWhenCharlieRemoved],
        ['an unsupported by-value custom proposal still rejects',
            customByValue],
    ]

for (const cs of testCiphersuites()) {
    for (const [name, run] of CUSTOM_CASES) {
        test(name + ' - ' + cs, async (t) => {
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
            await run(t, impl)
        })
    }
}

// RFC 9420 12.2 allows one GroupContextExtensions proposal per commit,
// and every member left after the commit must support it. A pending one
// no commit could carry is dropped rather than wedging the committer.
const GCE_CASES:[string, (t:any, impl:CiphersuiteImpl) => Promise<void>][] =
    [
        ['a GCE naming an extension charlie does not list is left out',
            gceUnlistedByCharlie],
        ['a GCE requiring a capability charlie lacks is left out',
            gceRequiringWhatCharlieLacks],
        ['of two pending GCE proposals the first is carried',
            gceFirstOfTwo],
        ['a GCE is kept when a kept Remove takes charlie out',
            gceKeptWhenCharlieRemoved],
        ['a by-value GCE displaces a pending one', gceByValue],
    ]

for (const cs of testCiphersuites()) {
    for (const [name, run] of GCE_CASES) {
        test(name + ' - ' + cs, async (t) => {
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
            await run(t, impl)
        })
    }
}

async function makeMember (name:string, impl:CiphersuiteImpl) {
    return generateKeyPackage(
        {
            credentialType: 'basic',
            identity: new TextEncoder().encode(name)
        },
        defaultCapabilities(),
        defaultLifetime(),
        [],
        impl,
    )
}

/** alice, bob, charlie and dave, at leaves 0 to 3. */
async function fourMembers (impl:CiphersuiteImpl):Promise<ClientState[]> {
    const alice = await makeMember('alice', impl)
    const others = await Promise.all(
        ['bob', 'charlie', 'dave'].map((n) => makeMember(n, impl)))

    const aliceGroup = await createGroup(
        new TextEncoder().encode('filter-group'),
        alice.publicPackage,
        alice.privatePackage,
        [],
        impl,
        testClientConfig,
    )

    const { newState, welcome } = await createCommit(
        { state: aliceGroup, cipherSuite: impl },
        {
            ratchetTreeExtension: true,
            extraProposals: others.map((m):Proposal => ({
                proposalType: 'add',
                add: { keyPackage: m.publicPackage },
            })),
        },
    )

    const joined = await Promise.all(others.map((m) => joinGroup(
        welcome!,
        m.publicPackage,
        m.privatePackage,
        emptyPskIndex,
        impl,
        undefined,
        undefined,
        testClientConfig,
    )))

    return [newState, ...joined]
}

async function receive (
    message:MLSMessage,
    receiver:ClientState,
    impl:CiphersuiteImpl,
):Promise<ClientState> {
    if (message.wireformat !== 'mls_private_message' &&
        message.wireformat !== 'mls_public_message') {
        throw new Error('expected a framed message')
    }
    const result = await processMessage(
        message,
        receiver,
        emptyPskIndex,
        acceptAll,
        impl,
    )
    if (result.kind !== 'newState') throw new Error('expected a new state')
    return result.newState
}

/**
 * `members[from]` proposes, and every other member stores the proposal.
 * Returns the whole group's states afterwards.
 */
async function broadcastProposal (
    members:ClientState[],
    from:number,
    proposal:Proposal,
    impl:CiphersuiteImpl,
):Promise<ClientState[]> {
    const { newState, message } = await createProposal(
        members[from]!, false, proposal, impl)
    return Promise.all(members.map((m, i) => i === from ?
        newState :
        receive(message, m, impl)))
}

/**
 * `members[from]` commits its pending proposals, and every other member
 * still in the group processes the commit.
 */
async function commitAndDeliver (
    t:any,
    members:ClientState[],
    from:number,
    impl:CiphersuiteImpl,
):Promise<ClientState[]> {
    const { newState, commit } = await createCommit(
        { state: members[from]!, cipherSuite: impl })

    t.deepEqual(
        Object.keys(newState.unappliedProposals),
        [],
        'the committer has no pending proposals left',
    )
    const sent = await rejection(() =>
        createApplicationMessage(newState, new Uint8Array([1]), impl))
    t.equal(sent, undefined, 'the committer can send application data')

    const after = await Promise.all(members.map((m, i) => i === from ?
        newState :
        receive(commit, m, impl)))

    t.ok(
        after.every((s) =>
            s.groupContext.epoch === newState.groupContext.epoch),
        'every member processes the commit',
    )
    return after
}

function removeOf (leafIndex:number):Proposal {
    return { proposalType: 'remove', remove: { removed: leafIndex } }
}

function leafCount (state:ClientState):number {
    return state.ratchetTree.filter((n) => n?.nodeType === 'leaf').length
}

function isBlankLeaf (state:ClientState, leafIndex:number):boolean {
    return state.ratchetTree[leafToNodeIndex(toLeafIndex(leafIndex))] ===
        undefined
}

async function freshUpdate (
    state:ClientState,
    impl:CiphersuiteImpl,
):Promise<Proposal> {
    const node = state.ratchetTree[
        leafToNodeIndex(toLeafIndex(state.privatePath.leafIndex))]
    if (node === undefined || node.nodeType !== 'leaf') {
        throw new Error('expected own leaf')
    }
    const { publicKey } = await impl.hpke.generateKeyPair()

    const tbs = {
        leafNodeSource: 'update' as const,
        hpkePublicKey: await impl.hpke.exportPublicKey(publicKey),
        signaturePublicKey: node.leaf.signaturePublicKey,
        credential: node.leaf.credential,
        capabilities: node.leaf.capabilities,
        extensions: node.leaf.extensions,
        info: {
            leafNodeSource: 'update' as const,
            groupId: state.groupContext.groupId,
            leafIndex: state.privatePath.leafIndex,
        },
    }
    const leafNode:LeafNodeUpdate = {
        ...tbs,
        signature: await signWithLabel(
            state.signaturePrivateKey,
            'LeafNodeTBS',
            encodeLeafNodeTBS(tbs),
            impl.signature,
        ),
    }
    return { proposalType: 'update', update: { leafNode } }
}

async function rejection (fn:() => Promise<unknown>):Promise<unknown> {
    try {
        await fn()
    } catch (err) {
        return err
    }
    return undefined
}

async function concurrentRemoves (t:any, impl:CiphersuiteImpl) {
    let group = await fourMembers(impl)
    group = await broadcastProposal(group, 0, removeOf(2), impl)
    group = await broadcastProposal(group, 1, removeOf(2), impl)

    const remaining = [group[0]!, group[1]!, group[3]!]
    const after = await commitAndDeliver(t, remaining, 2, impl)

    t.ok(isBlankLeaf(after[0]!, 2), 'charlie is removed')
    t.equal(leafCount(after[0]!), 3, 'only charlie is removed')
}

async function updateOfRemovedLeaf (t:any, impl:CiphersuiteImpl) {
    let group = await fourMembers(impl)
    group = await broadcastProposal(
        group, 1, await freshUpdate(group[1]!, impl), impl)
    group = await broadcastProposal(group, 0, removeOf(1), impl)

    const remaining = [group[0]!, group[2]!, group[3]!]
    const after = await commitAndDeliver(t, remaining, 2, impl)

    t.ok(isBlankLeaf(after[0]!, 1), 'bob is removed')
}

async function committerOwnUpdate (t:any, impl:CiphersuiteImpl) {
    let group = await fourMembers(impl)
    group = await broadcastProposal(
        group, 3, await freshUpdate(group[3]!, impl), impl)

    const after = await commitAndDeliver(t, group, 3, impl)
    t.equal(leafCount(after[0]!), 4, 'the membership is unchanged')
}

async function identicalAdds (t:any, impl:CiphersuiteImpl) {
    const eve = await makeMember('eve', impl)
    const add:Proposal = {
        proposalType: 'add',
        add: { keyPackage: eve.publicPackage },
    }

    let group = await fourMembers(impl)
    group = await broadcastProposal(group, 0, add, impl)
    group = await broadcastProposal(group, 1, add, impl)

    const after = await commitAndDeliver(t, group, 3, impl)
    t.equal(leafCount(after[0]!), 5, 'eve is added once')
}

async function invalidByValue (t:any, impl:CiphersuiteImpl) {
    let group = await fourMembers(impl)
    group = await broadcastProposal(group, 0, removeOf(2), impl)
    const { newState } = await createCommit(
        { state: group[0]!, cipherSuite: impl })

    const err = await rejection(() => createCommit(
        { state: newState, cipherSuite: impl },
        { extraProposals: [removeOf(2)] },
    ))
    t.ok(err instanceof ValidationError,
        'a by-value Remove of a blank leaf is a ValidationError')
}

// listed by alice and bob, not by charlie
const UNLISTED_BY_CHARLIE = 9
// listed by everyone, supported by alice's and charlie's configuration
// but not bob's
const UNSUPPORTED_BY_BOB = 10

const aliceConfig:ClientConfig = {
    ...testClientConfig,
    supportedCustomProposalTypes: [UNLISTED_BY_CHARLIE, UNSUPPORTED_BY_BOB],
}
const bobConfig:ClientConfig = {
    ...testClientConfig,
    supportedCustomProposalTypes: [UNLISTED_BY_CHARLIE],
}

function customCaps (impl:CiphersuiteImpl, proposals:number[]):Capabilities {
    return { ...defaultCapabilities(), ciphersuites: [impl.name], proposals }
}

function custom (proposalType:number):Proposal {
    return {
        proposalType,
        proposalData: new TextEncoder().encode('custom'),
    }
}

/**
 * alice, bob and charlie, at leaves 0 to 2. Every leaf lists
 * UNSUPPORTED_BY_BOB; only charlie's leaf leaves out UNLISTED_BY_CHARLIE.
 * charlie's configuration is alice's.
 */
async function threeCustomMembers (
    impl:CiphersuiteImpl,
):Promise<ClientState[]> {
    const both = [UNLISTED_BY_CHARLIE, UNSUPPORTED_BY_BOB]
    const pkg = (name:string, proposals:number[]) => generateKeyPackage(
        { credentialType: 'basic', identity: new TextEncoder().encode(name) },
        customCaps(impl, proposals),
        defaultLifetime(),
        [],
        impl,
    )
    const alice = await pkg('alice', both)
    const bob = await pkg('bob', both)
    const charlie = await pkg('charlie', [UNSUPPORTED_BY_BOB])

    const created = await createGroup(
        new TextEncoder().encode('filter-custom-group'),
        alice.publicPackage,
        alice.privatePackage,
        [],
        impl,
        aliceConfig,
    )
    const { newState, welcome } = await createCommit(
        { state: created, cipherSuite: impl },
        {
            ratchetTreeExtension: true,
            extraProposals: [bob, charlie].map((m):Proposal => ({
                proposalType: 'add',
                add: { keyPackage: m.publicPackage },
            })),
        },
    )
    const join = (m:typeof bob, config:ClientConfig) => joinGroup(
        welcome!,
        m.publicPackage,
        m.privatePackage,
        emptyPskIndex,
        impl,
        undefined,
        undefined,
        config,
    )
    return [newState, await join(bob, bobConfig), await join(charlie,
        aliceConfig)]
}

/**
 * `members[from]` commits its pending proposals and every member of
 * `members` processes the commit. Returns the states afterwards and the
 * proposal types each receiver saw in the commit.
 */
async function commitCustom (
    t:any,
    members:ClientState[],
    from:number,
    impl:CiphersuiteImpl,
):Promise<{ after:ClientState[], committed:(string|number)[][] }> {
    const { newState, commit } = await createCommit(
        { state: members[from]!, cipherSuite: impl })
    if (commit.wireformat !== 'mls_private_message' &&
        commit.wireformat !== 'mls_public_message') {
        throw new Error('expected a framed message')
    }

    const committed:(string|number)[][] = []
    const after:ClientState[] = []
    for (const [i, m] of members.entries()) {
        if (i === from) {
            after.push(newState)
            continue
        }
        let types:(string|number)[] = []
        const seeCommit:IncomingMessageCallback = (incoming) => {
            if (incoming.kind === 'commit') {
                types = incoming.proposals.map((p) =>
                    p.proposal.proposalType)
            }
            return 'accept'
        }
        const result = await processMessage(
            commit, m, emptyPskIndex, seeCommit, impl)
        if (result.kind !== 'newState') throw new Error('expected newState')
        after.push(result.newState)
        committed.push(types)
    }

    t.ok(
        after.every((s) =>
            s.groupContext.epoch === newState.groupContext.epoch &&
            s.groupContext.epoch === members[from]!.groupContext.epoch + 1n),
        'every member reaches the next epoch',
    )
    return { after, committed }
}

async function customUnlistedByCharlie (t:any, impl:CiphersuiteImpl) {
    let group = await threeCustomMembers(impl)
    group = await broadcastProposal(
        group, 0, custom(UNLISTED_BY_CHARLIE), impl)

    const { committed } = await commitCustom(t, group, 1, impl)
    t.ok(
        committed.every((types) => !types.includes(UNLISTED_BY_CHARLIE)),
        'the commit does not carry the custom proposal',
    )
}

async function customUnsupportedByCommitter (t:any, impl:CiphersuiteImpl) {
    let group = await threeCustomMembers(impl)
    group = await broadcastProposal(
        group, 0, custom(UNSUPPORTED_BY_BOB), impl)

    const { committed } = await commitCustom(t, group, 1, impl)
    t.ok(
        committed.every((types) => !types.includes(UNSUPPORTED_BY_BOB)),
        'the commit does not carry the custom proposal',
    )
}

async function customKeptWhenCharlieRemoved (t:any, impl:CiphersuiteImpl) {
    let group = await threeCustomMembers(impl)
    group = await broadcastProposal(
        group, 0, custom(UNLISTED_BY_CHARLIE), impl)
    group = await broadcastProposal(group, 0, removeOf(2), impl)

    const { after, committed } = await commitCustom(
        t, [group[0]!, group[1]!], 1, impl)
    t.deepEqual(
        committed[0]!.slice().sort(),
        ['remove', UNLISTED_BY_CHARLIE].sort(),
        'alice sees the Remove and the custom proposal committed',
    )
    t.ok(isBlankLeaf(after[0]!, 2), 'charlie is removed')
}

async function customByValue (t:any, impl:CiphersuiteImpl) {
    const group = await threeCustomMembers(impl)
    const err = await rejection(() => createCommit(
        { state: group[1]!, cipherSuite: impl },
        { extraProposals: [custom(UNLISTED_BY_CHARLIE)] },
    ))
    t.ok(err instanceof ValidationError,
        'a by-value custom type charlie does not list is a ValidationError')
}

// listed by alice and bob, not by charlie
const EXT_AB = 8
// listed by everyone
const EXT_ALL = 9

/**
 * alice, bob and charlie, at leaves 0 to 2, all with `testClientConfig`.
 * Every leaf lists EXT_ALL; only charlie's leaf leaves out EXT_AB.
 */
async function threeExtensionMembers (
    impl:CiphersuiteImpl,
):Promise<ClientState[]> {
    const pkg = (name:string, extensions:number[]) => generateKeyPackage(
        { credentialType: 'basic', identity: new TextEncoder().encode(name) },
        { ...customCaps(impl, []), extensions },
        defaultLifetime(),
        [],
        impl,
    )
    const alice = await pkg('alice', [EXT_AB, EXT_ALL])
    const bob = await pkg('bob', [EXT_AB, EXT_ALL])
    const charlie = await pkg('charlie', [EXT_ALL])

    const created = await createGroup(
        new TextEncoder().encode('filter-gce-group'),
        alice.publicPackage,
        alice.privatePackage,
        [],
        impl,
        testClientConfig,
    )
    const { newState, welcome } = await createCommit(
        { state: created, cipherSuite: impl },
        {
            ratchetTreeExtension: true,
            extraProposals: [bob, charlie].map((m):Proposal => ({
                proposalType: 'add',
                add: { keyPackage: m.publicPackage },
            })),
        },
    )
    const joined = await Promise.all([bob, charlie].map((m) => joinGroup(
        welcome!,
        m.publicPackage,
        m.privatePackage,
        emptyPskIndex,
        impl,
        undefined,
        undefined,
        testClientConfig,
    )))
    return [newState, ...joined]
}

function gce (extensions:Extension[]):Proposal {
    return {
        proposalType: 'group_context_extensions',
        groupContextExtensions: { extensions },
    }
}

function ext (extensionType:number, data:string):Extension {
    return {
        extensionType,
        extensionData: new TextEncoder().encode(data),
    }
}

function requiring (extensionTypes:number[]):Extension {
    return {
        extensionType: 'required_capabilities',
        extensionData: encodeRequiredCapabilities({
            extensionTypes,
            credentialTypes: [],
            proposalTypes: [],
        }),
    }
}

function noGce (committed:(string|number)[][]):boolean {
    return committed.every((types) =>
        !types.includes('group_context_extensions'))
}

async function gceUnlistedByCharlie (t:any, impl:CiphersuiteImpl) {
    let group = await threeExtensionMembers(impl)
    group = await broadcastProposal(
        group, 0, gce([ext(EXT_AB, 'ab')]), impl)

    const { after, committed } = await commitCustom(t, group, 1, impl)
    t.ok(noGce(committed), 'the commit does not carry the GCE')
    t.deepEqual(after[0]!.groupContext.extensions, [],
        'the group context keeps its extensions')
    await testEveryoneCanMessageEveryone(after, impl, t)
}

async function gceRequiringWhatCharlieLacks (t:any, impl:CiphersuiteImpl) {
    let group = await threeExtensionMembers(impl)
    group = await broadcastProposal(
        group, 0, gce([requiring([EXT_AB])]), impl)

    const { committed } = await commitCustom(t, group, 1, impl)
    t.ok(noGce(committed), 'the commit does not carry the GCE')
}

async function gceFirstOfTwo (t:any, impl:CiphersuiteImpl) {
    const first = [ext(EXT_ALL, 'first')]
    let group = await threeExtensionMembers(impl)
    group = await broadcastProposal(group, 0, gce(first), impl)
    group = await broadcastProposal(
        group, 2, gce([ext(EXT_ALL, 'second')]), impl)

    const { after, committed } = await commitCustom(t, group, 1, impl)
    t.ok(committed.every((types) => types.filter((x) =>
        x === 'group_context_extensions').length === 1),
    'the commit carries one GCE')
    t.ok(after.every((s) => equalExtensions(s.groupContext.extensions,
        first)), 'every member has the first GCE\'s extensions')
}

async function gceKeptWhenCharlieRemoved (t:any, impl:CiphersuiteImpl) {
    const required = [requiring([EXT_AB])]
    let group = await threeExtensionMembers(impl)
    group = await broadcastProposal(group, 0, gce(required), impl)
    group = await broadcastProposal(group, 0, removeOf(2), impl)

    const { after, committed } = await commitCustom(
        t, [group[0]!, group[1]!], 1, impl)
    t.deepEqual(
        committed[0]!.slice().sort(),
        ['group_context_extensions', 'remove'],
        'alice sees the Remove and the GCE committed',
    )
    t.ok(isBlankLeaf(after[0]!, 2), 'charlie is removed')
    t.ok(after.every((s) => equalExtensions(s.groupContext.extensions,
        required)), 'every remaining member has the new requirement')
}

async function gceByValue (t:any, impl:CiphersuiteImpl) {
    const byValue = [ext(EXT_ALL, 'by value')]
    let group = await threeExtensionMembers(impl)
    group = await broadcastProposal(
        group, 0, gce([ext(EXT_ALL, 'pending')]), impl)

    const { newState, commit } = await createCommit(
        { state: group[1]!, cipherSuite: impl },
        { extraProposals: [gce(byValue)] },
    )
    t.ok(equalExtensions(newState.groupContext.extensions, byValue),
        'the committer installs the by-value GCE')
    const after = await Promise.all([group[0]!, group[2]!].map((m) =>
        receive(commit, m, impl)))
    t.ok(after.every((s) => equalExtensions(s.groupContext.extensions,
        byValue)), 'every member installs the by-value GCE')
}

function equalExtensions (a:Extension[], b:Extension[]):boolean {
    return a.length === b.length && a.every((e, i) =>
        e.extensionType === b[i]!.extensionType &&
        e.extensionData.length === b[i]!.extensionData.length &&
        e.extensionData.every((x, j) => x === b[i]!.extensionData[j]))
}
