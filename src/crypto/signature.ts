import { encodeVarLenData } from '../codec/variable-length.js'
import { concatUint8Arrays } from '../util/byte-array.js'

// Opaque signature secret key: WebCrypto CryptoKey (Ed25519) or raw seed
// bytes (all other suites). Callers never inspect the internals.
export type SignatureSecretKey = CryptoKey | Uint8Array

export interface Signature {
    sign(signKey:SignatureSecretKey, message:Uint8Array):Promise<Uint8Array>
    verify(publicKey:Uint8Array, message:Uint8Array, signature:Uint8Array):Promise<boolean>
    keygen():Promise<{ publicKey:Uint8Array; signKey:SignatureSecretKey }>
    // Wrap a raw seed into whatever this impl's sign expects.
    // Ed25519 -> imports bytes to a CryptoKey (via PKCS8, extractable:false).
    // noble suites -> returns the bytes unchanged (identity).
    importSignatureKey(seed:Uint8Array):Promise<SignatureSecretKey>
}

export type SignatureAlgorithm =
    | 'Ed25519'
    | 'Ed448'
    | 'P256'
    | 'P384'
    | 'P521'
    | 'ML-DSA-44'
    | 'ML-DSA-65'
    | 'ML-DSA-87'

/**
 * The byte lengths a public key and a signature may have under each
 * algorithm. A P-curve key is SEC1, compressed or uncompressed. A
 * P-curve signature is DER, which has no fixed length: `null` leaves the
 * decision to the dependency, which returns false for a bad encoding.
 */
const SIGNATURE_LENGTHS:Record<SignatureAlgorithm, {
    publicKey:readonly number[]
    signature:number|null
}> = {
    Ed25519: { publicKey: [32], signature: 64 },
    Ed448: { publicKey: [57], signature: 114 },
    P256: { publicKey: [33, 65], signature: null },
    P384: { publicKey: [49, 97], signature: null },
    P521: { publicKey: [67, 133], signature: null },
    'ML-DSA-44': { publicKey: [1312], signature: 2420 },
    'ML-DSA-65': { publicKey: [1952], signature: 3309 },
    'ML-DSA-87': { publicKey: [2592], signature: 4627 },
}

/** Whether `publicKey` has a length `alg` allows. */
export function isSignatureKeyLength (
    alg:SignatureAlgorithm,
    publicKey:Uint8Array,
):boolean {
    return SIGNATURE_LENGTHS[alg].publicKey.includes(publicKey.length)
}

/**
 * Whether a peer's public key and signature have lengths `alg` allows.
 * A provider's `verify` checks this before calling its dependency, which
 * throws for a wrong length; a peer's bytes must answer `false` instead.
 */
export function hasSignatureLengths (
    alg:SignatureAlgorithm,
    publicKey:Uint8Array,
    signature:Uint8Array,
):boolean {
    const expected = SIGNATURE_LENGTHS[alg].signature
    return isSignatureKeyLength(alg, publicKey) &&
        (expected === null || signature.length === expected)
}

export async function signWithLabel (
    signKey:SignatureSecretKey,
    label:string,
    content:Uint8Array,
    s:Signature,
):Promise<Uint8Array> {
    return s.sign(
        signKey,
        concatUint8Arrays(encodeVarLenData(new TextEncoder().encode(`MLS 1.0 ${label}`)), encodeVarLenData(content)),
    )
}

export async function verifyWithLabel (
    publicKey:Uint8Array,
    label:string,
    content:Uint8Array,
    signature:Uint8Array,
    s:Signature,
):Promise<boolean> {
    return s.verify(
        publicKey,
        concatUint8Arrays(encodeVarLenData(new TextEncoder().encode(`MLS 1.0 ${label}`)), encodeVarLenData(content)),
        signature,
    )
}
