// The revisions the interop run builds its reference tools from, and
// the one patch applied to the runner. CI keys its cache of the built
// binaries on this file, the OpenMLS lockfile and mlspp/, so a change
// to any of them rebuilds them. Keep anything that does not change a
// built binary out of this file.
//
// Pins adopted from ts-mls's CI (MIT, see NOTICE.md).

export const RUNNER_REPO = 'https://github.com/mlswg/mls-implementations.git'
export const RUNNER_REV = 'cfd450286d1bfd9cd2519b95c80f9771f94a5b1a'
export const PROTOC_GEN_GO =
    'google.golang.org/protobuf/cmd/protoc-gen-go@v1.33.0'
export const PROTOC_GEN_GO_GRPC =
    'google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.3.0'

/**
 * The runner's `combinationsInner` appends to a shared tuple, so once
 * the tuples' backing arrays have spare capacity (four actors or more,
 * as in branch.json and reinit.json) later appends overwrite earlier
 * assignments: some run twice and others never. The fix copies the
 * tuple before appending.
 */
export const RUNNER_COMBINATIONS_FIX = {
    from: 'out = append(out, append(tuple, v))',
    to: 'out = append(out, append(append([]int{}, tuple...), v))',
}

export const OPENMLS_REPO = 'https://github.com/openmls/openmls.git'
// OpenMLS 0.8.0's interop client
export const OPENMLS_REV = '6b85f0edc560b4fe0f5b9266092947a774614f3f'

export const MLSPP_REPO = 'https://github.com/cisco/mlspp.git'
export const MLSPP_REV = 'fc724c3100ce3b5d8565dbd6d93648a440991a8c'
