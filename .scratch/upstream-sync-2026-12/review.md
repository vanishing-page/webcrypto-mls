<!-- nightralph:review from=9cdf917b02c85281291d753207c721195660e517 to=6a9fba0f28cae731017165160c96c875ab6d7649 status=fixed -->
## 2026-12-06 15:53 -- review 9cdf917..6a9fba0 -- 3 of 3 fixed
- [x] External commits at epoch 0 derive the wrong epoch secrets: nextEpochContext leaves the interim transcript hash empty at epoch 0
    src/client-state.ts:1423 -- `groupContext.epoch === 0n ? <empty> : createInterimHash(confirmedTranscriptHash, confirmationTag)`. RFC 9420 SS8.2/SS11 compute the epoch-0 interim hash from the empty confirmed hash and the epoch-0 confirmation tag. A group created by OpenMLS or MLS++ and joined by this package through joinGroupExternal at epoch 0 (or the reverse) derives different epoch-1 secrets, and each side refuses the other's confirmation tag. The new interop run found this. It lists 96 cases in interop/mls-client/known-failures.json (the first two entries) under "candidate new ticket", but no ticket exists under .scratch/ and no fix landed. The spec requires each known-failure reason to point at a spec item or a deliberate difference, and this is neither. A self-interop test cannot catch it because both sides share the bug.
- [x] The interop adapter leaves mls_client.proto RPCs unimplemented, and the known-failure list carries them as "No ticket yet"
    interop/mls-client/known-failures.json (entries 5-7, 222 MLS++ cases) and interop/mls-client/src/service.ts. CreateExternalSigner, AddExternalSigner, ExternalSignerProposal, NewMemberAddProposal and GroupContextExtensionsProposal are not implemented. The spec asks for an adapter implementing mls_client.proto, and for every known-failure reason to point at a spec item or a deliberate difference. These entries do neither, so the MLS++ run never exercises external senders, new-member proposals or GroupContextExtensions proposals against another implementation. Those receive paths are exactly the ones this spec changed (GCE receipt and filter, external-sender auth).
- [x] The commit-time filter rescans the whole tree once per pending custom proposal
    src/create-commit.ts:522-527 -- `customProposalTypeListedByAll(p.proposalType, state.ratchetTree, leaves)` omits the `leaves` summary argument, so its default `summarizeLeaves(tree)` runs once per custom proposal and base64-encodes every leaf's HPKE and signature keys each time. A member of a group with N leaves holding P pending custom proposals does O(P*N) encoding work in every createCommit. The spec says the check goes "through the existing per-tree leaf summary rather than a new scan per proposal". Compute the summary once before the filter and pass it in.

### Fix
- attempts: 1 of 4
- effort: medium
- agent exit code: 0
- result: merged

# Review-fix notes

## Finding 3: filter rescans tree per custom proposal -- done
- src/create-commit.ts filterPendingProposals now builds one
  `summarizeLeaves(state.ratchetTree)` lazily (only when a custom proposal
  is pending) and passes it to every `customProposalTypeListedByAll` call.
- src/client-state.ts: exported `summarizeLeaves` and `LeafSummary`, and
  made the `leaves` parameter of `customProposalTypeListedByAll` required,
  so a caller can no longer fall back to a per-call scan. Typecheck is the
  guard.
- No new runtime test: the finding is an efficiency defect with no
  observable behavior change; a timing test would be brittle. The existing
  filter and custom-proposal tests (commit-filters-pending-proposals,
  custom-proposal-rejection) still pass.

## Finding 1: epoch-0 interim transcript hash -- done
- src/client-state.ts nextEpochContext: removed the `epoch === 0n` branch;
  the interim hash always hashes the current confirmation tag
  (createGroup already computes the epoch-0 tag over the empty hash).
- test/transcript-hash-epoch0.ts pinned the old, wrong behavior; rewritten
  to expect interim[0] = Hash(opaque<V> tag), the varint prefix written by
  hand. Red before the fix, green after.
- Verified live: `npm run interop:openmls` (PROTOC pointed at a standalone
  protoc 29.3 under node_modules/.cache/protoc-dl because Homebrew protoc
  is broken by an abseil upgrade). ci-1/2/3 0 failures; the only problems
  reported were exactly the 48 listed epoch-0 OpenMLS cases now passing.
- Removed both epoch-0 known-failure entries (openmls and mlspp). The
  MLS++ entry was removed without a local MLS++ run (see below); its
  reason said MLS++ fails exactly the cases OpenMLS failed, with the same
  confirmation-tag mismatch.

## Finding 2: adapter RPCs unimplemented -- done
- interop/mls-client/src/service.ts: implemented
  GroupContextExtensionsProposal, NewMemberAddProposal,
  CreateExternalSigner, AddExternalSigner, ExternalSignerProposal; by-value
  `groupContextExtensions` in Commit; `reinit` descriptions for external
  signers. Removed UNIMPLEMENTED_RPCS. Forwarded proposals now go through
  an accept-all IncomingMessageCallback (the default refuses
  new_member_proposal, which joiner_signed_add commits by reference).
  state.ts gained SignerEntry and insertSigner/getSigner.
- TDD at the agreed seam (the runner): red = the listed known failures
  (entries 5-7, including all-adapter cases); green = live runs.
- Verified live, locally on macOS:
  - extended configs against OpenMLS with an empty known-failures list:
    every all-webcrypto-mls case of all 18 extended scripts passes.
  - `npm run interop:mlspp`: 3120 cases, 3114 passed, 6 failed, all 6
    listed; "matches known-failures.json", exit 0.
  - `npm run interop:openmls`: matches known-failures.json, exit 0.
- MLS++ local build: gRPC v1.71.0 from source into
  node_modules/.cache/grpc-prefix (bundled protobuf/abseil,
  -DgRPC_ZLIB_PROVIDER=package -DgRPC_SSL_PROVIDER=package
  -DCMAKE_POLICY_VERSION_MINIMUM=3.5), nlohmann-json 3.11.3 headers into
  the same prefix, then CMAKE_PREFIX_PATH="$P:/opt/homebrew/opt/gflags:
  /opt/homebrew/opt/icu4c@79" (colons!), OPENSSL_ROOT_DIR, ICU_ROOT,
  PROTOC=$P/bin/protoc.
- known-failures.json: entries 5-7 ("No ticket yet") removed entirely.
  Six MLS++ cases (ci/external_join_removing_prior/*/alice=webcrypto-mls,
  bob=mlspp) still fail once the epoch-0 bug stopped masking them: MLS++
  rejoins with a fresh signature key and this package's receiver accepts
  an external commit Remove only of the leaf with the joiner's own
  signature key (src/client-state.ts ~1340). Listed under a new entry as a
  deliberate difference. NOTE for the user: RFC 9420 12.4.3.2 only asks
  that the new leaf meet the Update criteria for the removed leaf
  (AS-based identity), so this rule is stricter than the RFC; it may
  deserve its own ticket. Not changed here (out of scope).

## Wrap-up
- Final gate: `npm test` 65642/65642 pass, exit 0; `npm run typecheck`,
  the Worker and interop adapter typechecks clean; eslint clean on touched
  files. check:style reports 40 violations, all pre-existing in .scratch/.
- Build caches left under node_modules/.cache (gitignored): protoc-dl,
  grpc, grpc-prefix, nlohmann-json, webcrypto-mls-interop. No processes
  left running.
---
