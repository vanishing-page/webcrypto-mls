# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/)
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **Breaking change:** `generateKeyPackage` throws `UsageError` when its
  `extensions` argument or `options.leafExtensions` holds a non-default
  extension type that `capabilities.extensions` does not list (RFC 9420
  SS10). It used to build a KeyPackage that conforming peers refuse.
- **Breaking change:** A KeyPackage is refused unless every extension in
  its own `extensions` list is listed in its leaf node's
  `capabilities.extensions` (RFC 9420 SS10). Default extension types are
  exempt, GREASE types are not. This applies to an Add in a commit being
  created, an Add proposal on receipt, and an Add in a received commit.

## [v0.1.0](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.18...v0.1.0) - 2026-12-07

### Changed

- **Breaking change:** A commit with a custom proposal is refused unless
  every remaining member lists its type in `capabilities.proposals`.
  GREASE values are never accepted as custom proposal types.
- **Breaking change:** An external commit can no longer carry custom
  proposals.
- **Breaking change:** A KeyPackage lifetime that ends before it begins, or
  is longer than `maximumTotalLifetime`, is refused even when
  `validateLifetimeOnReceive` is `false`. The option now controls only the
  current-time check.
- **Breaking change:** `applyUpdatePath` (`./update-path`) takes a new
  required `excludeNodes` argument before `isExternal`.
- An `UpdatePath` is refused if any of its nodes has the wrong number of
  encrypted path secrets.
- A leaf node with a signature key of the wrong length is refused.
  Signature `verify` returns `false` for a key or fixed-length signature of
  the wrong length.
- A `group_context_extensions` proposal that does not decode, or names an
  external sender the `AuthenticationService` refuses, is rejected on
  receipt.

### Added

- `createCommit` returns `newStateOnReject` and `consumedOnReject`, for
  when the delivery service rejects the commit.
- `joinGroupExternal` accepts external PSKs (`ExternalJoinPsks`).
- `branchGroup` takes an `extensions` option (`BranchOptions`).
- `branchGroup` and `reinitCreateNewGroup` accept `leafNodePatch`.
- Six X-Wing ciphersuites, `0xf013` to `0xf018`, and ML-DSA-44 and
  ML-DSA-65 signatures.

### Fixed

- **Breaking change:** The epoch 0 confirmation tag is now hashed into the
  interim transcript hash, as RFC 9420 requires. An external join at epoch 0
  does not work between this version and earlier ones.
- A member removed by a commit that also adds a member is now recognized as
  removed.
- `createCommit` drops pending custom and `group_context_extensions`
  proposals that receivers would reject.
- Ratchet tree validation checks that unmerged leaf indices are in range.

## [v0.0.18](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.17...v0.0.18)

### Commits

- **Breaking change:** Squash merge staging [`f39472c`](https://github.com/vanishing-page/webcrypto-mls/commit/f39472cc4b5f8182492f9000c19bc789b5fda9b5)
- Squashed commit of staging [`fb81512`](https://github.com/vanishing-page/webcrypto-mls/commit/fb815124c369c8dac7fc5fb790c01992a73fde9e)
- fix lint [`a8642e4`](https://github.com/vanishing-page/webcrypto-mls/commit/a8642e43fd3c0b81f983d62b864734f9caef4b28)

## [v0.0.17](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.16...v0.0.17) - 2026-10-24

### Commits

- Squashed commit of staging [`3f22586`](https://github.com/vanishing-page/webcrypto-mls/commit/3f2258684b74463c1a734f95750ceb3021ed97ab)
- better text in example [`b79561b`](https://github.com/vanishing-page/webcrypto-mls/commit/b79561b27e9cc86adfacfab8749b69d90ee89e4c)
- better example [`b063d81`](https://github.com/vanishing-page/webcrypto-mls/commit/b063d8152a7e129d990afbdeeb4f05e4d6e56b8e)

## [v0.0.16](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.15...v0.0.16) - 2026-10-13

### Commits

- Merge staging into main (squashed) [`f0bad16`](https://github.com/vanishing-page/webcrypto-mls/commit/f0bad1642be8e22aee3042071a2e26524584a261)

## [v0.0.15](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.14...v0.0.15) - 2026-10-13

### Commits

- fix typecheck [`335a6c8`](https://github.com/vanishing-page/webcrypto-mls/commit/335a6c81b06fa2a48304d051f3fff7b462c66ea3)

## [v0.0.14](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.13...v0.0.14) - 2026-10-13

### Commits

- fix build [`cd8617c`](https://github.com/vanishing-page/webcrypto-mls/commit/cd8617c7c1fe9ec8fec0140414a0f511fd2d6307)

## [v0.0.13](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.12...v0.0.13) - 2026-10-13

### Commits

- fix build [`d958f33`](https://github.com/vanishing-page/webcrypto-mls/commit/d958f33ba29c4118eecef4ca8de4947b2a473dbf)

## [v0.0.12](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.11...v0.0.12) - 2026-10-13

### Merged

- Bump @substrate-system/input from 0.0.27 to 0.0.29 in the dev-dependencies group [`#13`](https://github.com/vanishing-page/webcrypto-mls/pull/13)
- Bump the dev-dependencies group across 1 directory with 21 updates [`#12`](https://github.com/vanishing-page/webcrypto-mls/pull/12)

### Commits

- merge branch wip [`a2f5c1a`](https://github.com/vanishing-page/webcrypto-mls/commit/a2f5c1a1d8a447fcbd6796640e75dd2955b07b07)
- merge staging (squash) [`0a25afb`](https://github.com/vanishing-page/webcrypto-mls/commit/0a25afbc66cb92cafe838b049f29e25559fa7197)
- Squashed commit of the following: [`da9f5f1`](https://github.com/vanishing-page/webcrypto-mls/commit/da9f5f1f2b9979567fff9f88430d9b1e19c50fec)

## [v0.0.11](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.10...v0.0.11) - 2026-08-13

### Commits

- fix docs [`db97520`](https://github.com/vanishing-page/webcrypto-mls/commit/db97520878205e4733d5397945928ea36bad20d3)

## [v0.0.10](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.9...v0.0.10) - 2026-08-13

### Commits

- merge [`eb6b57a`](https://github.com/vanishing-page/webcrypto-mls/commit/eb6b57a63bb589c5783381e95d79229a9e356752)
- Merge staging into main (keeping main .gitignore) [`60c23d9`](https://github.com/vanishing-page/webcrypto-mls/commit/60c23d9c2ce558d35d51e00406bbc7b408e69bfc)
- fix docs [`f6a052f`](https://github.com/vanishing-page/webcrypto-mls/commit/f6a052f9fc1730c7aa8dae534f64aeeb474bb018)

## [v0.0.9](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.8...v0.0.9) - 2026-08-12

### Commits

- fix build [`998b203`](https://github.com/vanishing-page/webcrypto-mls/commit/998b203303c79efb3b062214448df6db797198e2)

## [v0.0.8](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.7...v0.0.8) - 2026-08-12

### Commits

- fix build script [`437c38d`](https://github.com/vanishing-page/webcrypto-mls/commit/437c38dee091b8d59b394611562338fc304b698e)

## [v0.0.7](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.6...v0.0.7) - 2026-08-12

### Commits

- wip [`981663b`](https://github.com/vanishing-page/webcrypto-mls/commit/981663b213eeba3e70bab7bf78e199868452c34f)
- fix build [`22d1318`](https://github.com/vanishing-page/webcrypto-mls/commit/22d13181c7f999e084ec4b85778d1314f8ebe9ba)

## [v0.0.6](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.5...v0.0.6) - 2026-08-12

### Commits

- better example language, fix lint, fix TS [`a01693a`](https://github.com/vanishing-page/webcrypto-mls/commit/a01693abd14a65deca39b40b63bd96eeff804c38)
- security audit [`04e1351`](https://github.com/vanishing-page/webcrypto-mls/commit/04e13513c112c776b65ec93183eebc2ab00c38e4)
- add license and notice file [`faf5c9b`](https://github.com/vanishing-page/webcrypto-mls/commit/faf5c9bd5ccf964f47663eea916d3cb607f7ca0b)

## [v0.0.5](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.4...v0.0.5) - 2026-07-19

### Commits

- rm obsolete dependency, better code style [`0fff653`](https://github.com/vanishing-page/webcrypto-mls/commit/0fff653e2c9fb9488486b6f1bf3e042d25dd05d4)

## [v0.0.4](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.2...v0.0.4) - 2026-07-19

## [v0.0.2](https://github.com/vanishing-page/webcrypto-mls/compare/v0.0.1...v0.0.2) - 2026-07-19

### Commits

- fix exports in package.json [`bb73a17`](https://github.com/vanishing-page/webcrypto-mls/commit/bb73a17ba281ade4a694104ad4b7c9ebafc345ba)

## v0.0.1 - 2026-07-19

### Commits

- test with tapzero, tests pass [`00a32e0`](https://github.com/vanishing-page/webcrypto-mls/commit/00a32e0ca10a5f624b7da38748883dbd02e0be5c)
- Can import a webcrypto sig key [`3734c60`](https://github.com/vanishing-page/webcrypto-mls/commit/3734c60e400cf0f0fe5934e8d9fc0313e37c8289)
- first [`55f5215`](https://github.com/vanishing-page/webcrypto-mls/commit/55f521548ebbc6044ab6317996023c1657faf0e7)
