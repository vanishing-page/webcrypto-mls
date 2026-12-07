// What the adapter keeps between RPCs. The runner names every group
// state, pending key package and so on by a uint32 id it got from an
// earlier response, so each map here is keyed by the id this store
// handed out.
//
// Structure after ts-mls's interop/src/state.ts (MIT, see NOTICE.md).
import type {
    CiphersuiteImpl,
    ClientState,
    ExternalSender,
    KeyPackage,
    PrivateKeyPackage,
} from '@vanishing.page/webcrypto-mls'

export interface GroupEntry {
    state:ClientState
    cipherSuite:CiphersuiteImpl
    wireAsPublicMessage:boolean
    /**
     * The state a commit this member created moves to, held until the
     * runner says the commit was accepted (HandlePendingCommit).
     */
    pendingState?:ClientState
    /**
     * Base64 of every handshake message this member sent in the current
     * epoch. The runner hands a committer its own proposals back by
     * reference; those are already in its state and are skipped.
     */
    ownMessages:Set<string>
    /**
     * External PSK secrets this member holds, keyed by the base64 of the
     * PSK id, as `makePskIndex` reads them.
     */
    externalPsks:Record<string, Uint8Array>
}

export interface KeyPackageEntry {
    publicPackage:KeyPackage
    privatePackage:PrivateKeyPackage
    cipherSuite:CiphersuiteImpl
    externalPsks:Record<string, Uint8Array>
}

/**
 * A member between a ReInit commit and the new group: the suspended
 * state of the old group and the key package it joins the new one with.
 */
export interface ReinitEntry {
    suspended:GroupEntry
    publicPackage:KeyPackage
    privatePackage:PrivateKeyPackage
    cipherSuite:CiphersuiteImpl
}

/**
 * An external signer: a signature key pair named in a group's
 * external_senders extension, which sends proposals from outside it.
 */
export interface SignerEntry {
    sender:ExternalSender
    signaturePrivateKey:PrivateKeyPackage['signaturePrivateKey']
    cipherSuite:CiphersuiteImpl
}

export class UnknownIdError extends Error {
    constructor (kind:string, id:number) {
        super(`Unknown ${kind}: ${id}`)
        this.name = 'UnknownIdError'
    }
}

export class Store {
    private groups = new Map<number, GroupEntry>()
    private keyPackages = new Map<number, KeyPackageEntry>()
    private reinits = new Map<number, ReinitEntry>()
    private signers = new Map<number, SignerEntry>()
    private nextId = 1

    insertGroup (entry:GroupEntry):number {
        const id = this.nextId++
        this.groups.set(id, entry)
        return id
    }

    getGroup (id:number):GroupEntry {
        const entry = this.groups.get(id)
        if (!entry) throw new UnknownIdError('state_id', id)
        return entry
    }

    /** The most recently stored group entry `match` accepts. */
    findGroup (match:(entry:GroupEntry) => boolean):GroupEntry | undefined {
        return [...this.groups.values()].reverse().find(match)
    }

    setGroup (id:number, entry:GroupEntry):void {
        this.getGroup(id)
        this.groups.set(id, entry)
    }

    deleteGroup (id:number):void {
        this.groups.delete(id)
    }

    insertKeyPackage (entry:KeyPackageEntry):number {
        const id = this.nextId++
        this.keyPackages.set(id, entry)
        return id
    }

    /** A key package joins at most one group, so it leaves the store. */
    takeKeyPackage (id:number):KeyPackageEntry {
        const entry = this.keyPackages.get(id)
        if (!entry) throw new UnknownIdError('transaction_id', id)
        this.keyPackages.delete(id)
        return entry
    }

    deleteKeyPackage (id:number):void {
        this.keyPackages.delete(id)
    }

    /**
     * Records an external PSK under a state id or a transaction id:
     * the runner installs PSKs at joiners before they hold a state.
     */
    storePsk (id:number, pskId:string, secret:Uint8Array):void {
        const group = this.groups.get(id)
        if (group) {
            this.groups.set(id, {
                ...group,
                externalPsks: { ...group.externalPsks, [pskId]: secret },
            })
            return
        }
        const kp = this.keyPackages.get(id)
        if (kp) {
            this.keyPackages.set(id, {
                ...kp,
                externalPsks: { ...kp.externalPsks, [pskId]: secret },
            })
            return
        }
        throw new UnknownIdError('state_or_transaction_id', id)
    }

    insertReinit (entry:ReinitEntry):number {
        const id = this.nextId++
        this.reinits.set(id, entry)
        return id
    }

    /** A pending ReInit resumes into at most one new group. */
    takeReinit (id:number):ReinitEntry {
        const entry = this.reinits.get(id)
        if (!entry) throw new UnknownIdError('reinit_id', id)
        this.reinits.delete(id)
        return entry
    }

    insertSigner (entry:SignerEntry):number {
        const id = this.nextId++
        this.signers.set(id, entry)
        return id
    }

    getSigner (id:number):SignerEntry {
        const entry = this.signers.get(id)
        if (!entry) throw new UnknownIdError('signer_id', id)
        return entry
    }
}
