# 13: ML-DSA-44, ML-DSA-65 and the six ts-mls 2.0.0 X-Wing suites

**What to build:** spec story 15 (upstream `b597ad7`). A post-quantum
group that ts-mls 2.0.0 creates under one of its six new suites cannot
be joined by this package. The previous spec's decision that
post-quantum code points follow ts-mls 2.x requires that it can.

Add ML-DSA-44 and ML-DSA-65 as signature algorithms beside ML-DSA-87
in the shared noble signer, with the same length checks ticket 12
added. Then add the six suites to both ciphersuite tables (the
name-to-code-point table and the code-point-to-parameters table),
using ts-mls 2.0.0's names and code points verbatim:

- `0xf013` `MLS_256_XWING_AES128GCM_SHA256_Ed25519`
- `0xf014` `MLS_256_XWING_CHACHA20POLY1305_SHA256_Ed25519`
- `0xf015` `MLS_256_XWING_AES128GCM_SHA256_MLDSA44`
- `0xf016` `MLS_256_XWING_CHACHA20POLY1305_SHA256_MLDSA44`
- `0xf017` `MLS_256_XWING_AES256GCM_SHA256_MLDSA65`
- `0xf018` `MLS_256_XWING_CHACHA20POLY1305_SHA256_MLDSA65`

All six use X-Wing, HKDF-SHA256 and SHA-256. `0xf017` pairs
AES-256-GCM with HKDF-SHA256, which is unusual; copy it as upstream
wrote it. Each suite also needs a line in the code-point pin and in
the suite cost table, or the existing tests fail.

**Blocked by:** 12 (same noble signer, and 12's `Record` test requires
the new algorithms to bring their own cases)

**Touches:** `src/crypto/ciphersuite.ts` (both tables),
`src/crypto/implementation/default/make-noble-signature-impl.ts`,
`src/crypto/signature.ts`, both providers' `provider.ts` if they list
algorithms, `test/helpers/ciphersuite-code-points.ts`,
`test/helpers/suite-filter.ts` (cost table); tests extend
`test/crypto/signature.ts`, `test/ciphersuite.ts`,
`test/ciphersuite-key-package.ts`

**Status:** done

- [x] ML-DSA-44 and ML-DSA-65 each sign and verify.
- [x] Each refuses a signature made under another key.
- [x] Each passes the wrong-length cases from ticket 12.
- [x] Each of the six suite names maps to its ts-mls code point, pinned
      by hand in `test/helpers/ciphersuite-code-points.ts`.
- [x] A KeyPackage encoded under each of the six suites carries that
      code point on the wire.
- [x] A group created under each new suite reaches a second epoch and
      exchanges application messages, through `sampleCiphersuites()`
      if the suites are costly.
- [x] `npm run typecheck` is clean and `npm run test:fast` passes.
