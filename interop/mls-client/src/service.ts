// The MLSClient service of the MLS working group's mls_client.proto,
// written against this package's public API as a consumer sees it: the
// root export and the `./*` subpaths of the built dist/.
//
// It covers groups, key packages, Welcome and external joins, Add /
// Update / Remove, PSK and GroupContextExtensions proposals, external
// signers, new-member Add proposals, commits, branches, ReInit,
// application messages and state inspection.
//
// Structure after ts-mls's interop/src/service.ts (MIT, see NOTICE.md).
import * as grpc from '@grpc/grpc-js'
import {
    branchGroup,
    ciphersuites,
    createApplicationMessage,
    createCommit,
    createGroup,
    createGroupInfoWithExternalPub,
    createGroupInfoWithExternalPubAndRatchetTree,
    createProposal,
    createUpdateProposal,
    decodeExternalSender,
    decodeExternalSenders,
    decodeMlsMessage,
    defaultCapabilities,
    defaultClientConfig,
    defaultExtensionTypes,
    defaultLifetime,
    encodeExternalSender,
    encodeExternalSenders,
    encodeMlsMessage,
    generateKeyPackage,
    getCipherSuite,
    getCiphersuiteFromName,
    getOwnLeafNode,
    joinGroup,
    joinGroupExternal,
    joinGroupFromBranch,
    joinGroupFromReinit,
    makePskIndex,
    processMessage,
    proposeAddExternal,
    proposeExternal,
    reinitCreateNewGroup,
    unsafeAcceptAllAuthenticationService,
    bytesToBase64,
    type CiphersuiteImpl,
    type CiphersuiteName,
    type ClientConfig,
    type ClientState,
    type Credential,
    type Extension,
    type ExternalJoinPsks,
    type ExternalSender,
    type GroupInfo,
    type IncomingMessageCallback,
    type KeyPackage,
    type LeafNodePatch,
    type SignatureKeyPair,
    type MlsPrivateMessage,
    type MlsPublicMessage,
    type PrivateKeyPackage,
    type Proposal,
} from '@vanishing.page/webcrypto-mls'
import { mlsExporter } from '@vanishing.page/webcrypto-mls/key-schedule'
import {
    decodeRatchetTree,
    encodeRatchetTree,
    type RatchetTree,
} from '@vanishing.page/webcrypto-mls/ratchet-tree'
import { IMPLEMENTATION_NAME } from './name.ts'
import {
    type GroupEntry,
    type KeyPackageEntry,
    type Store,
    UnknownIdError,
} from './state.ts'

/**
 * Test-harness policy, not a library default: the runner's peers issue
 * key packages valid for longer than `defaultLifetimeConfig` allows
 * (OpenMLS uses about twelve weeks, MLS++ the whole uint64 range), and
 * the interop question is the protocol, not the lifetime policy. The
 * accept-all authentication service is the same kind of choice: the
 * runner's basic credentials carry nothing to authenticate.
 *
 * For the same reason a branch's members are matched to the old group's
 * by their basic credential's identity rather than by signature key:
 * the runner has every member of a branch generate a fresh key package,
 * with a fresh signature key, so only the identity links the new leaf
 * to the old one.
 */
const sameIdentity = (a:Credential, b:Credential):boolean =>
    a.credentialType === 'basic' && b.credentialType === 'basic' &&
    sameBytes(a.identity, b.identity)

/**
 * The runner commits a joiner's self-signed Add (NewMemberAddProposal)
 * by reference. The library's default callback refuses every
 * new_member_proposal, since anyone can sign one; the harness accepts
 * them, as it accepts every credential.
 */
const acceptEveryProposal:IncomingMessageCallback = () => 'accept'

const clientConfig:ClientConfig = {
    ...defaultClientConfig,
    authService: unsafeAcceptAllAuthenticationService,
    keyPackageEqualityConfig: {
        ...defaultClientConfig.keyPackageEqualityConfig,
        compareLeafNodes: (a, b) => sameIdentity(a.credential, b.credential),
    },
    lifetimeConfig: {
        ...defaultClientConfig.lifetimeConfig,
        maximumTotalLifetime: (1n << 64n) - 1n,
    },
}

/** RPC failure the runner should read as "this client cannot do that". */
class UnimplementedError extends Error {
    constructor (what:string) {
        super(`${what} is not implemented by the webcrypto-mls adapter`)
        this.name = 'UnimplementedError'
    }
}

// --- request field conversions ---------------------------------------

/**
 * A copy of a protobuf bytes field as a plain Uint8Array. grpc-js hands
 * out Buffers, whose `slice` shares memory where Uint8Array's copies.
 */
function bytes (v:unknown):Uint8Array {
    if (v === undefined || v === null) return new Uint8Array()
    if (v instanceof Uint8Array) return new Uint8Array(v)
    throw new TypeError(`Expected bytes, got ${typeof v}`)
}

function suiteName (id:number):CiphersuiteName {
    for (const [name, value] of Object.entries(ciphersuites)) {
        if (value === id) return name as CiphersuiteName
    }
    throw new UnimplementedError(`Ciphersuite ${id}`)
}

async function suiteImpl (id:number):Promise<CiphersuiteImpl> {
    return getCipherSuite(getCiphersuiteFromName(suiteName(id)))
}

function basicCredential (identity:Uint8Array):Credential {
    return { credentialType: 'basic', identity }
}

function sameBytes (a:Uint8Array, b:Uint8Array):boolean {
    return a.length === b.length && a.every((x, i) => x === b[i])
}

function decodeMessage (raw:unknown) {
    const decoded = decodeMlsMessage(bytes(raw), 0)
    if (decoded === undefined) throw new Error('Could not decode MLSMessage')
    return decoded[0]
}

function decodeKeyPackage (raw:unknown):KeyPackage {
    const msg = decodeMessage(raw)
    if (msg.wireformat !== 'mls_key_package') {
        throw new Error(`Expected a KeyPackage, got ${msg.wireformat}`)
    }
    return msg.keyPackage
}

function decodeFramed (raw:unknown):MlsPrivateMessage | MlsPublicMessage {
    const msg = decodeMessage(raw)
    if (
        msg.wireformat !== 'mls_private_message' &&
        msg.wireformat !== 'mls_public_message'
    ) {
        throw new Error(`Expected a framed message, got ${msg.wireformat}`)
    }
    return msg
}

function decodeTree (raw:unknown):RatchetTree | undefined {
    const b = bytes(raw)
    if (b.length === 0) return undefined
    const decoded = decodeRatchetTree(b, 0)
    if (decoded === undefined || decoded[1] !== b.length) {
        throw new Error('Could not decode ratchet_tree')
    }
    return decoded[0]
}

function extensions (raw:unknown):Extension[] {
    const list = (raw ?? []) as {
        extension_type:number
        extension_data:unknown
    }[]
    const names = Object.entries(defaultExtensionTypes)
    return list.map((e) => ({
        extensionType: names.find(([, v]) => v === e.extension_type)?.[0] as
            keyof typeof defaultExtensionTypes | undefined ??
            e.extension_type,
        extensionData: bytes(e.extension_data),
    }))
}

function groupInfoOf (raw:unknown):GroupInfo {
    const msg = decodeMessage(raw)
    if (msg.wireformat !== 'mls_group_info') {
        throw new Error(`Expected a GroupInfo, got ${msg.wireformat}`)
    }
    return msg.groupInfo
}

function decodeSender (raw:unknown):ExternalSender {
    const b = bytes(raw)
    const decoded = decodeExternalSender(b, 0)
    if (decoded === undefined || decoded[1] !== b.length) {
        throw new Error('Could not decode external_sender')
    }
    return decoded[0]
}

/** The external senders `list` names, empty when it has none. */
function externalSendersIn (list:Extension[]):ExternalSender[] {
    const ext = list.find((e) => e.extensionType === 'external_senders')
    if (ext === undefined) return []
    const decoded = decodeExternalSenders(ext.extensionData, 0)
    if (decoded === undefined) {
        throw new Error('Could not decode external_senders')
    }
    return decoded[0]
}

function ownIdentity (state:ClientState):Uint8Array {
    const cred = getOwnLeafNode(state).credential
    if (cred.credentialType !== 'basic') {
        throw new Error('Own leaf has no basic credential')
    }
    return cred.identity
}

async function newKeyPackage (
    identity:Uint8Array,
    cs:CiphersuiteImpl,
    signatureKeys?:SignatureKeyPair,
):Promise<{ publicPackage:KeyPackage, privatePackage:PrivateKeyPackage }> {
    return generateKeyPackage(
        basicCredential(identity),
        defaultCapabilities(),
        defaultLifetime(),
        [],
        cs,
        // generateKeyPackage resolves the key pair with the same helper
        // as LeafNodePatch, which takes raw keys for every suite, but its
        // option is typed for a WebCrypto Ed25519 pair only.
        signatureKeys === undefined ?
            undefined :
            { signatureKeyPair: signatureKeys as CryptoKeyPair },
    )
}

function encodeKeyPackage (keyPackage:KeyPackage):Uint8Array {
    return encodeMlsMessage({
        version: 'mls10',
        wireformat: 'mls_key_package',
        keyPackage,
    })
}

/** A leaf patch that changes nothing but makes the commit carry a path. */
const forcePath = (force:boolean):LeafNodePatch | undefined =>
    force ? {} : undefined

function leafIndexOf (state:ClientState, identity:Uint8Array):number {
    return leafIndexIn(state.ratchetTree, identity)
}

function leafIndexIn (tree:RatchetTree, identity:Uint8Array):number {
    // leaves sit at the even node indexes
    for (let i = 0; i < tree.length; i += 2) {
        const node = tree[i]
        if (node?.nodeType !== 'leaf') continue
        const cred = node.leaf.credential
        if (cred.credentialType === 'basic' &&
            sameBytes(cred.identity, identity)) {
            return i / 2
        }
    }
    throw new Error('No member with that identity')
}

function welcomeOf (raw:unknown) {
    const msg = decodeMessage(raw)
    if (msg.wireformat !== 'mls_welcome') {
        throw new Error(`Expected a Welcome, got ${msg.wireformat}`)
    }
    return msg.welcome
}

/** The new group's parameters a ReInit commit left in `state`. */
function suspendedReinit (state:ClientState) {
    if (state.groupActiveState.kind !== 'suspendedPendingReinit') {
        throw new Error('The commit did not suspend the group for ReInit')
    }
    return state.groupActiveState.reinit
}

// --- state transitions -------------------------------------------------

const pskIndex = (entry:GroupEntry) =>
    makePskIndex(entry.state, entry.externalPsks)

/** A fresh entry for a state this member just joined or started. */
function newEntry (
    state:ClientState,
    cipherSuite:CiphersuiteImpl,
    wireAsPublicMessage:boolean,
    externalPsks:Record<string, Uint8Array>,
):GroupEntry {
    return {
        state,
        cipherSuite,
        wireAsPublicMessage,
        ownMessages: new Set(),
        externalPsks,
    }
}

/**
 * The entry for a state in a new epoch. Messages sent in the previous
 * epoch can no longer come back as this member's own.
 */
function advanced (entry:GroupEntry, state:ClientState):GroupEntry {
    const epochChanged =
        state.groupContext.epoch !== entry.state.groupContext.epoch
    return {
        ...entry,
        state,
        pendingState: undefined,
        ownMessages: epochChanged ? new Set() : entry.ownMessages,
    }
}

/**
 * Process a proposal the runner forwards, unless this member sent it:
 * a sender's own proposal is already in its state.
 */
async function ingestProposal (
    entry:GroupEntry,
    raw:unknown,
):Promise<GroupEntry> {
    const b = bytes(raw)
    if (entry.ownMessages.has(bytesToBase64(b))) return entry
    const result = await processMessage(
        decodeFramed(b),
        entry.state,
        pskIndex(entry),
        acceptEveryProposal,
        entry.cipherSuite,
    )
    if (result.kind !== 'newState') {
        throw new Error('Expected a proposal, got an application message')
    }
    return advanced(entry, result.newState)
}

function sent (entry:GroupEntry, state:ClientState, message:Uint8Array) {
    const ownMessages = new Set(entry.ownMessages)
    ownMessages.add(bytesToBase64(message))
    return { ...entry, state, ownMessages }
}

/** A by-value proposal description from a Commit request. */
interface ProposalDescription {
    proposal_type?:unknown
    key_package?:unknown
    removed_id?:unknown
    psk_id?:unknown
    epoch_id?:number
    extensions?:unknown
    group_id?:unknown
    cipher_suite?:number
}

function externalPskProposal (
    cs:CiphersuiteImpl,
    pskId:Uint8Array,
):Proposal {
    return {
        proposalType: 'psk',
        psk: {
            preSharedKeyId: {
                psktype: 'external',
                pskId,
                pskNonce: cs.rng.randomBytes(cs.kdf.size),
            },
        },
    }
}

function resumptionPskProposal (entry:GroupEntry, epoch:number):Proposal {
    const cs = entry.cipherSuite
    return {
        proposalType: 'psk',
        psk: {
            preSharedKeyId: {
                psktype: 'resumption',
                usage: 'application',
                pskGroupId: entry.state.groupContext.groupId,
                pskEpoch: BigInt(epoch),
                pskNonce: cs.rng.randomBytes(cs.kdf.size),
            },
        },
    }
}

function groupContextExtensionsProposal (list:Extension[]):Proposal {
    return {
        proposalType: 'group_context_extensions',
        groupContextExtensions: { extensions: list },
    }
}

function reinitProposal (d:ProposalDescription):Proposal {
    return {
        proposalType: 'reinit',
        reinit: {
            groupId: bytes(d.group_id),
            version: 'mls10',
            cipherSuite: suiteName(d.cipher_suite ?? 0),
            extensions: extensions(d.extensions),
        },
    }
}

/**
 * The proposal a description names, for a member (`entry`) or an
 * external signer (no entry: it reads leaf indexes from `tree`).
 */
function describedProposal (
    d:ProposalDescription,
    cs:CiphersuiteImpl,
    tree:RatchetTree,
    entry?:GroupEntry,
):Proposal {
    const type = new TextDecoder().decode(bytes(d.proposal_type))
    switch (type) {
        case 'add':
            return {
                proposalType: 'add',
                add: { keyPackage: decodeKeyPackage(d.key_package) },
            }
        case 'remove':
            return {
                proposalType: 'remove',
                remove: { removed: leafIndexIn(tree, bytes(d.removed_id)) },
            }
        case 'externalPSK':
            return externalPskProposal(cs, bytes(d.psk_id))
        case 'groupContextExtensions':
            return groupContextExtensionsProposal(extensions(d.extensions))
        case 'resumptionPSK':
            if (entry === undefined) break
            return resumptionPskProposal(entry, d.epoch_id ?? 0)
        case 'reinit':
            if (entry !== undefined) break
            return reinitProposal(d)
    }
    throw new UnimplementedError(`Described ${type} proposal`)
}

function byValueProposal (
    entry:GroupEntry,
    d:ProposalDescription,
):Proposal {
    return describedProposal(
        d, entry.cipherSuite, entry.state.ratchetTree, entry)
}

// --- handlers --------------------------------------------------------

type Handler = (req:any) => Promise<object>

function unary (fn:Handler):grpc.handleUnaryCall<any, object> {
    return (call, callback) => {
        fn(call.request).then(
            (res) => callback(null, res),
            (err:unknown) => {
                const message = err instanceof Error ?
                    `${err.name}: ${err.message}` :
                    String(err)
                const code = err instanceof UnimplementedError ?
                    grpc.status.UNIMPLEMENTED :
                    err instanceof UnknownIdError ?
                        grpc.status.NOT_FOUND :
                        grpc.status.INTERNAL
                if (code === grpc.status.INTERNAL) {
                    console.error('[rpc error]', err)
                }
                callback(Object.assign(new Error(message), {
                    code,
                    details: message,
                }))
            },
        )
    }
}

export function makeService (
    store:Store,
):grpc.UntypedServiceImplementation {
    const handlers:Record<string, Handler> = {
        Name: async () => ({ name: IMPLEMENTATION_NAME }),

        SupportedCiphersuites: async () => ({
            ciphersuites: [1, 2, 3, 4, 5, 6, 7],
        }),

        CreateGroup: async (req) => {
            const cs = await suiteImpl(req.cipher_suite)
            const { publicPackage, privatePackage } = await generateKeyPackage(
                basicCredential(bytes(req.identity)),
                defaultCapabilities(),
                defaultLifetime(),
                [],
                cs,
            )
            const state = await createGroup(
                bytes(req.group_id),
                publicPackage,
                privatePackage,
                [],
                cs,
                clientConfig,
            )
            const stateId = store.insertGroup(
                newEntry(state, cs, !req.encrypt_handshake, {}))
            return { state_id: stateId }
        },

        CreateKeyPackage: async (req) => {
            const cs = await suiteImpl(req.cipher_suite)
            const { publicPackage, privatePackage } = await generateKeyPackage(
                basicCredential(bytes(req.identity)),
                defaultCapabilities(),
                defaultLifetime(),
                [],
                cs,
            )
            const transactionId = store.insertKeyPackage({
                publicPackage,
                privatePackage,
                cipherSuite: cs,
                externalPsks: {},
            })
            return {
                transaction_id: transactionId,
                key_package: encodeKeyPackage(publicPackage),
                init_priv: privatePackage.initPrivateKey,
                encryption_priv: privatePackage.hpkePrivateKey,
                signature_priv: privatePackage.signaturePrivateKey,
            }
        },

        JoinGroup: async (req) => {
            const kp = store.takeKeyPackage(req.transaction_id)
            const msg = decodeMessage(req.welcome)
            if (msg.wireformat !== 'mls_welcome') {
                throw new Error(`Expected a Welcome, got ${msg.wireformat}`)
            }
            const state = await joinGroup(
                msg.welcome,
                kp.publicPackage,
                kp.privatePackage,
                makePskIndex(undefined, kp.externalPsks),
                kp.cipherSuite,
                decodeTree(req.ratchet_tree),
                undefined,
                clientConfig,
            )
            const stateId = store.insertGroup(newEntry(
                state,
                kp.cipherSuite,
                !req.encrypt_handshake,
                kp.externalPsks,
            ))
            return {
                state_id: stateId,
                epoch_authenticator: state.keySchedule.epochAuthenticator,
            }
        },

        ExternalJoin: async (req) => {
            const msg = decodeMessage(req.group_info)
            if (msg.wireformat !== 'mls_group_info') {
                throw new Error(`Expected a GroupInfo, got ${msg.wireformat}`)
            }
            const groupInfo = msg.groupInfo
            const cs = await getCipherSuite(getCiphersuiteFromName(
                groupInfo.groupContext.cipherSuite))
            const identity = bytes(req.identity)
            const { publicPackage, privatePackage } = await newKeyPackage(
                identity,
                cs,
                req.remove_prior ?
                    priorSignatureKeys(
                        groupInfo.groupContext.groupId, identity) :
                    undefined,
            )
            const psks:ExternalJoinPsks = { pskIds: [], externalPsks: {} }
            for (const psk of req.psks ?? []) {
                const pskId = bytes(psk.psk_id)
                psks.pskIds.push({
                    psktype: 'external',
                    pskId,
                    pskNonce: cs.rng.randomBytes(cs.kdf.size),
                })
                psks.externalPsks[bytesToBase64(pskId)] = bytes(psk.psk_secret)
            }
            const { publicMessage, newState } = await joinGroupExternal(
                groupInfo,
                publicPackage,
                privatePackage,
                req.remove_prior,
                cs,
                decodeTree(req.ratchet_tree),
                clientConfig,
                undefined,
                psks,
            )
            const stateId = store.insertGroup(newEntry(
                newState,
                cs,
                !req.encrypt_handshake,
                psks.externalPsks,
            ))
            return {
                state_id: stateId,
                commit: encodeMlsMessage({
                    version: 'mls10',
                    wireformat: 'mls_public_message',
                    publicMessage,
                }),
                epoch_authenticator: newState.keySchedule.epochAuthenticator,
            }
        },

        GroupInfo: async (req) => {
            const { state, cipherSuite } = store.getGroup(req.state_id)
            const groupInfo = req.external_tree ?
                await createGroupInfoWithExternalPub(state, [], cipherSuite) :
                await createGroupInfoWithExternalPubAndRatchetTree(
                    state, [], cipherSuite)
            return {
                group_info: encodeMlsMessage({
                    version: 'mls10',
                    wireformat: 'mls_group_info',
                    groupInfo,
                }),
                ratchet_tree: req.external_tree ?
                    encodeRatchetTree(state.ratchetTree) :
                    new Uint8Array(),
            }
        },

        StorePSK: async (req) => {
            store.storePsk(
                req.state_or_transaction_id,
                bytesToBase64(bytes(req.psk_id)),
                bytes(req.psk_secret),
            )
            return {}
        },

        StateAuth: async (req) => {
            const { state } = store.getGroup(req.state_id)
            return { state_auth_secret: state.keySchedule.epochAuthenticator }
        },

        Export: async (req) => {
            const { state, cipherSuite } = store.getGroup(req.state_id)
            const exportedSecret = await mlsExporter(
                state.keySchedule.exporterSecret,
                req.label,
                bytes(req.context),
                req.key_length,
                cipherSuite,
            )
            return { exported_secret: exportedSecret }
        },

        Protect: async (req) => {
            const entry = store.getGroup(req.state_id)
            const result = await createApplicationMessage(
                entry.state,
                bytes(req.plaintext),
                entry.cipherSuite,
                bytes(req.authenticated_data),
            )
            store.setGroup(req.state_id, { ...entry, state: result.newState })
            return {
                ciphertext: encodeMlsMessage({
                    version: 'mls10',
                    wireformat: 'mls_private_message',
                    privateMessage: result.privateMessage,
                }),
            }
        },

        Unprotect: async (req) => {
            const entry = store.getGroup(req.state_id)
            const result = await processMessage(
                decodeFramed(req.ciphertext),
                entry.state,
                pskIndex(entry),
                undefined,
                entry.cipherSuite,
            )
            if (result.kind !== 'applicationMessage') {
                throw new Error('Expected an application message')
            }
            store.setGroup(req.state_id, { ...entry, state: result.newState })
            return {
                authenticated_data: result.authenticatedData,
                plaintext: result.message,
            }
        },

        AddProposal: async (req) => {
            const entry = store.getGroup(req.state_id)
            return propose(req.state_id, entry, {
                proposalType: 'add',
                add: { keyPackage: decodeKeyPackage(req.key_package) },
            })
        },

        RemoveProposal: async (req) => {
            const entry = store.getGroup(req.state_id)
            return propose(req.state_id, entry, {
                proposalType: 'remove',
                remove: {
                    removed: leafIndexOf(entry.state, bytes(req.removed_id)),
                },
            })
        },

        ExternalPSKProposal: async (req) => {
            const entry = store.getGroup(req.state_id)
            return propose(req.state_id, entry,
                externalPskProposal(entry.cipherSuite, bytes(req.psk_id)))
        },

        ResumptionPSKProposal: async (req) => {
            const entry = store.getGroup(req.state_id)
            return propose(req.state_id, entry,
                resumptionPskProposal(entry, req.epoch_id))
        },

        ReInitProposal: async (req) => {
            const entry = store.getGroup(req.state_id)
            return propose(req.state_id, entry, reinitProposal(req))
        },

        GroupContextExtensionsProposal: async (req) => {
            const entry = store.getGroup(req.state_id)
            return propose(req.state_id, entry,
                groupContextExtensionsProposal(extensions(req.extensions)))
        },

        NewMemberAddProposal: async (req) => {
            const groupInfo = groupInfoOf(req.group_info)
            const cs = await getCipherSuite(getCiphersuiteFromName(
                groupInfo.groupContext.cipherSuite))
            const { publicPackage, privatePackage } =
                await newKeyPackage(bytes(req.identity), cs)
            const proposal = await proposeAddExternal(
                groupInfo, publicPackage, privatePackage, cs)
            const transactionId = store.insertKeyPackage({
                publicPackage,
                privatePackage,
                cipherSuite: cs,
                externalPsks: {},
            })
            return {
                transaction_id: transactionId,
                proposal: encodeMlsMessage(proposal),
                init_priv: privatePackage.initPrivateKey,
                encryption_priv: privatePackage.hpkePrivateKey,
                signature_priv: privatePackage.signaturePrivateKey,
            }
        },

        // An external signer is a signature key pair with a basic
        // credential; a key package's pair serves, unused otherwise.
        CreateExternalSigner: async (req) => {
            const cs = await suiteImpl(req.cipher_suite)
            const identity = bytes(req.identity)
            const { publicPackage, privatePackage } =
                await newKeyPackage(identity, cs)
            const sender:ExternalSender = {
                signaturePublicKey: publicPackage.leafNode.signaturePublicKey,
                credential: basicCredential(identity),
            }
            const signerId = store.insertSigner({
                sender,
                signaturePrivateKey: privatePackage.signaturePrivateKey,
                cipherSuite: cs,
            })
            return {
                signer_id: signerId,
                external_sender: encodeExternalSender(sender),
            }
        },

        // A GroupContextExtensions proposal that keeps the group's
        // extensions and appends the signer to its external senders.
        AddExternalSigner: async (req) => {
            const entry = store.getGroup(req.state_id)
            const current = entry.state.groupContext.extensions
            const senders = [
                ...externalSendersIn(current),
                decodeSender(req.external_sender),
            ]
            const list:Extension[] = [
                ...current.filter(
                    (e) => e.extensionType !== 'external_senders'),
                {
                    extensionType: 'external_senders',
                    extensionData: encodeExternalSenders(senders),
                },
            ]
            return propose(req.state_id, entry,
                groupContextExtensionsProposal(list))
        },

        // The library finds the signer's index in the GroupInfo's
        // external senders by its key, so `signer_index` goes unread.
        ExternalSignerProposal: async (req) => {
            const signer = store.getSigner(req.signer_id)
            const groupInfo = groupInfoOf(req.group_info)
            const tree = decodeTree(req.ratchet_tree)
            if (tree === undefined) {
                throw new Error('ExternalSignerProposal needs ratchet_tree')
            }
            const proposal = describedProposal(
                req.description ?? {}, signer.cipherSuite, tree)
            const message = await proposeExternal(
                groupInfo,
                proposal,
                signer.sender.signaturePublicKey,
                signer.signaturePrivateKey,
                signer.cipherSuite,
            )
            return { proposal: encodeMlsMessage(message) }
        },

        UpdateProposal: async (req) => {
            const entry = store.getGroup(req.state_id)
            const result = await createUpdateProposal(
                entry.state,
                entry.wireAsPublicMessage,
                entry.cipherSuite,
            )
            const proposal = encodeMlsMessage(result.message)
            store.setGroup(
                req.state_id,
                sent(entry, result.newState, proposal),
            )
            return { proposal }
        },

        Commit: (req) => commit(req),

        ReInitCommit: (req) => commit(req),

        HandleCommit: async (req) => {
            const next = await handleCommit(req)
            return {
                state_id: req.state_id,
                epoch_authenticator: next.state.keySchedule.epochAuthenticator,
            }
        },

        HandlePendingReInitCommit: async (req) => {
            const entry = store.getGroup(req.state_id)
            if (entry.pendingState === undefined) {
                throw new Error('No pending commit')
            }
            return suspend(req.state_id, advanced(entry, entry.pendingState))
        },

        HandleReInitCommit: async (req) => {
            const entry = await handleCommit(req)
            return suspend(req.state_id, entry)
        },

        ReInitWelcome: async (req) => {
            const reinit = store.takeReinit(req.reinit_id)
            const { suspended } = reinit
            const params = suspendedReinit(suspended.state)
            const result = await reinitCreateNewGroup(
                suspended.state,
                reinit.publicPackage,
                reinit.privatePackage,
                (req.key_package ?? []).map(decodeKeyPackage),
                params.groupId,
                params.cipherSuite,
                params.extensions,
                undefined,
                {
                    ratchetTreeExtension: !req.external_tree,
                    wireAsPublicMessage: suspended.wireAsPublicMessage,
                    leafNodePatch: forcePath(req.force_path),
                },
            )
            return subgroup(newEntry(
                result.newState,
                reinit.cipherSuite,
                suspended.wireAsPublicMessage,
                suspended.externalPsks,
            ), result, req.external_tree)
        },

        HandleReInitWelcome: async (req) => {
            const reinit = store.takeReinit(req.reinit_id)
            const state = await joinGroupFromReinit(
                reinit.suspended.state,
                welcomeOf(req.welcome),
                reinit.publicPackage,
                reinit.privatePackage,
                decodeTree(req.ratchet_tree),
            )
            const stateId = store.insertGroup(newEntry(
                state,
                reinit.cipherSuite,
                reinit.suspended.wireAsPublicMessage,
                reinit.suspended.externalPsks,
            ))
            return {
                state_id: stateId,
                epoch_authenticator: state.keySchedule.epochAuthenticator,
            }
        },

        CreateBranch: async (req) => {
            const entry = store.getGroup(req.state_id)
            const cs = entry.cipherSuite
            const { publicPackage, privatePackage } =
                await newKeyPackage(ownIdentity(entry.state), cs)
            const result = await branchGroup(
                entry.state,
                publicPackage,
                privatePackage,
                (req.key_packages ?? []).map(decodeKeyPackage),
                bytes(req.group_id),
                cs,
                {
                    ratchetTreeExtension: !req.external_tree,
                    wireAsPublicMessage: entry.wireAsPublicMessage,
                    leafNodePatch: forcePath(req.force_path),
                    extensions: extensions(req.extensions),
                },
            )
            return subgroup(newEntry(
                result.newState,
                cs,
                entry.wireAsPublicMessage,
                entry.externalPsks,
            ), result, req.external_tree)
        },

        HandleBranch: async (req) => {
            const entry = store.getGroup(req.state_id)
            const kp:KeyPackageEntry = store.takeKeyPackage(req.transaction_id)
            const state = await joinGroupFromBranch(
                entry.state,
                welcomeOf(req.welcome),
                kp.publicPackage,
                kp.privatePackage,
                decodeTree(req.ratchet_tree),
                kp.cipherSuite,
            )
            const stateId = store.insertGroup(newEntry(
                state,
                kp.cipherSuite,
                entry.wireAsPublicMessage,
                { ...entry.externalPsks, ...kp.externalPsks },
            ))
            return {
                state_id: stateId,
                epoch_authenticator: state.keySchedule.epochAuthenticator,
            }
        },

        HandlePendingCommit: async (req) => {
            const entry = store.getGroup(req.state_id)
            if (entry.pendingState === undefined) {
                throw new Error('No pending commit')
            }
            const next = advanced(entry, entry.pendingState)
            store.setGroup(req.state_id, next)
            return {
                state_id: req.state_id,
                epoch_authenticator: next.state.keySchedule.epochAuthenticator,
            }
        },

        Free: async (req) => {
            store.deleteGroup(req.state_id)
            return {}
        },
    }

    async function commit (req:any):Promise<object> {
        let entry = store.getGroup(req.state_id)
        for (const raw of req.by_reference ?? []) {
            entry = await ingestProposal(entry, raw)
        }
        const extraProposals = (req.by_value ?? []).map(
            (d:ProposalDescription) => byValueProposal(entry, d),
        )
        const result = await createCommit(
            {
                state: entry.state,
                cipherSuite: entry.cipherSuite,
                pskIndex: pskIndex(entry),
            },
            {
                wireAsPublicMessage: entry.wireAsPublicMessage,
                extraProposals,
                ratchetTreeExtension: !req.external_tree,
                leafNodePatch: forcePath(req.force_path),
            },
        )
        // The input state is not to be reused once createCommit has
        // run, so the entry keeps it only as the base the pending
        // state is compared against; HandlePendingCommit swaps.
        store.setGroup(req.state_id, {
            ...entry,
            pendingState: result.newState,
        })
        return {
            commit: encodeMlsMessage(result.commit),
            welcome: result.welcomeMessage === undefined ?
                new Uint8Array() :
                encodeMlsMessage(result.welcomeMessage),
            ratchet_tree: req.external_tree ?
                encodeRatchetTree(result.newState.ratchetTree) :
                new Uint8Array(),
        }
    }

    /** Processes a commit and the proposals it references. */
    async function handleCommit (req:any):Promise<GroupEntry> {
        let entry = store.getGroup(req.state_id)
        for (const raw of req.proposal ?? []) {
            entry = await ingestProposal(entry, raw)
        }
        const result = await processMessage(
            decodeFramed(req.commit),
            entry.state,
            pskIndex(entry),
            undefined,
            entry.cipherSuite,
        )
        if (result.kind !== 'newState') {
            throw new Error('Expected a commit, got an application message')
        }
        const next = advanced(entry, result.newState)
        store.setGroup(req.state_id, next)
        return next
    }

    /**
     * Parks a member whose state a ReInit commit suspended, with the key
     * package it joins the new group with.
     */
    async function suspend (
        stateId:number,
        entry:GroupEntry,
    ):Promise<object> {
        store.setGroup(stateId, entry)
        const params = suspendedReinit(entry.state)
        const cipherSuite = await getCipherSuite(
            getCiphersuiteFromName(params.cipherSuite))
        const { publicPackage, privatePackage } =
            await newKeyPackage(ownIdentity(entry.state), cipherSuite)
        const reinitId = store.insertReinit({
            suspended: entry,
            publicPackage,
            privatePackage,
            cipherSuite,
        })
        return {
            reinit_id: reinitId,
            key_package: encodeKeyPackage(publicPackage),
            epoch_authenticator: entry.state.keySchedule.epochAuthenticator,
        }
    }

    /** The CreateSubgroupResponse for a branch or ReInit Welcome. */
    function subgroup (
        entry:GroupEntry,
        result:{ welcomeMessage?:Parameters<typeof encodeMlsMessage>[0] },
        externalTree:boolean,
    ):object {
        if (result.welcomeMessage === undefined) {
            throw new Error('The resumption commit produced no Welcome')
        }
        return {
            state_id: store.insertGroup(entry),
            welcome: encodeMlsMessage(result.welcomeMessage),
            ratchet_tree: externalTree ?
                encodeRatchetTree(entry.state.ratchetTree) :
                new Uint8Array(),
            epoch_authenticator: entry.state.keySchedule.epochAuthenticator,
        }
    }

    async function propose (
        stateId:number,
        entry:GroupEntry,
        proposal:Proposal,
    ):Promise<{ proposal:Uint8Array }> {
        const result = await createProposal(
            entry.state,
            entry.wireAsPublicMessage,
            proposal,
            entry.cipherSuite,
        )
        const encoded = encodeMlsMessage(result.message)
        store.setGroup(stateId, sent(entry, result.newState, encoded))
        return { proposal: encoded }
    }

    /**
     * The signature keys this member held in `groupId`. A resync external
     * join keeps them: this package accepts an external commit's Remove
     * only of a leaf with the joiner's signature key.
     */
    function priorSignatureKeys (
        groupId:Uint8Array,
        identity:Uint8Array,
    ):SignatureKeyPair {
        const prior = store.findGroup(({ state }) =>
            sameBytes(state.groupContext.groupId, groupId) &&
            sameBytes(ownIdentity(state), identity))
        if (prior === undefined) {
            throw new Error('No prior state in this group to resync from')
        }
        return {
            publicKey: getOwnLeafNode(prior.state).signaturePublicKey,
            signKey: prior.state.signaturePrivateKey,
        }
    }

    return Object.fromEntries(
        Object.entries(handlers).map(([name, fn]) => [name, unary(fn)]),
    )
}
