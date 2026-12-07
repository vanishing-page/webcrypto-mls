# 12: Signature verify returns false for a wrong-length key or signature

**What to build:** spec story 14 (upstream `57f583e`, shaped
differently). The noble signature providers pass peer-supplied keys
and signatures straight to noble, which throws a raw `RangeError` for
a wrong length under Ed448 and ML-DSA-87, and probably under Ed25519
by the same code path. A KeyPackage, leaf node or framed message with
a truncated key or signature breaks the error contract that anything a
peer can trigger is a `ValidationError`.

In both the WebCrypto and the noble provider, every signature
provider's `verify` returns `false` for a public key or signature
whose length is wrong for its algorithm. Check the length before
calling the dependency. For the algorithms with variable-length
encodings (the DER-encoded P-curve signatures), rely on the dependency
returning `false`, and pin that with a test. Do not add a catch-all
that turns any exception into `false`: it would hide a bug in this
package as a failed signature. The existing paths then turn `false`
into a `ValidationError`.

**Blocked by:** None (can start immediately)

**Touches:** `src/crypto/implementation/default/make-noble-signature-impl.ts`
(shared by the noble provider through a re-export),
`src/crypto/implementation/default/make-webcrypto-signature-impl.ts`,
`src/crypto/implementation/default/make-signature-impl.ts`,
`src/crypto/signature.ts` (the algorithm type); tests extend
`test/crypto/signature.ts` and `test/validation/peer-input-errors.ts`,
following the `Record` shape of `test/crypto/small-order-kem.ts`

**Status:** done

- [x] For every signature algorithm and both providers, `verify` with a
      truncated signature returns `false` and does not throw.
- [x] The same holds for an extended signature, a truncated public key
      and an extended public key.
- [x] The cases are enumerated through a `Record` over the signature
      algorithm type, so adding an algorithm without cases fails
      `npm run typecheck`.
- [x] Through the core seam, a KeyPackage with a truncated signature
      key under Ed448 is refused with a `ValidationError`.
- [x] The same holds under an ML-DSA suite.
- [x] `npm run typecheck` is clean and `npm run test:fast` passes.
