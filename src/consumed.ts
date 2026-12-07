import type { ClientState } from './client-state.js'
import type { GenerationSecret, SecretTree } from './secret-tree.js'

/**
 * The secret buffers `before` references and `after` does not: what an
 * operation that turned `before` into `after` hands back as `consumed`.
 *
 * Computed as a difference rather than recorded where each secret is
 * dropped, so the rule holds exactly whatever path the operation took:
 * a buffer `after` shares with `before` (through `updateArray`, or a
 * secret moved into historical receiver data) is never listed, and a
 * buffer the call allocated is never listed because `before` cannot
 * reference it. Nothing here wipes anything -- the caller still holds
 * `before`, and wipes the list once `after` is persisted.
 */
export function consumedSecrets (
    before:ClientState,
    after:ClientState,
):Uint8Array[] {
    if (before === after) return []
    return droppedSecrets([before], after)
}

/**
 * The secret buffers any of `discarded` references and `kept` does not,
 * each listed once. `createCommit` reports its reject path with this:
 * the application drops both the input state and the commit's new
 * state, and continues from the state on reject.
 *
 * `except` names buffers the caller supplied rather than the operation
 * created, such as a patch's signature key, which the application may
 * still hold for a retry and so are never listed.
 */
export function droppedSecrets (
    discarded:ClientState[],
    kept:ClientState,
    except:Uint8Array[] = [],
):Uint8Array[] {
    const keep = stateSecrets(kept)
    for (const b of except) keep.add(b)
    const out = new Set<Uint8Array>()
    for (const state of discarded) {
        for (const b of stateSecrets(state)) {
            if (!keep.has(b)) out.add(b)
        }
    }
    return [...out]
}

/**
 * Every secret buffer a state references. A non-extractable `CryptoKey`
 * is not a buffer, and an empty buffer holds no secret.
 */
function stateSecrets (state:ClientState):Set<Uint8Array> {
    const out = new Set<Uint8Array>()
    const add = (b:Uint8Array) => { if (b.length > 0) out.add(b) }

    for (const b of Object.values(state.keySchedule)) add(b)
    addSecretTree(state.secretTree, add)
    for (const b of Object.values(state.privatePath.privateKeys)) add(b)
    for (const pending of Object.values(state.pendingUpdateKeys ?? {})) {
        add(pending.hpkePrivateKey)
        if (pending.signaturePrivateKey instanceof Uint8Array) {
            add(pending.signaturePrivateKey)
        }
    }
    if (state.signaturePrivateKey instanceof Uint8Array) {
        add(state.signaturePrivateKey)
    }
    for (const epoch of state.historicalReceiverData.values()) {
        add(epoch.resumptionPsk)
        add(epoch.senderDataSecret)
        addSecretTree(epoch.secretTree, add)
    }

    return out
}

function addSecretTree (
    tree:SecretTree,
    add:(b:Uint8Array) => void,
):void {
    for (const node of tree) {
        if (node === undefined) continue
        addRatchet(node.application, add)
        addRatchet(node.handshake, add)
    }
}

function addRatchet (
    ratchet:GenerationSecret,
    add:(b:Uint8Array) => void,
):void {
    add(ratchet.secret)
    for (const retained of Object.values(ratchet.unusedGenerations)) {
        add(retained.key)
        add(retained.nonce)
    }
}
