import { test } from '@substrate-system/tapzero'
import { getCiphersuiteFromId } from '../src/crypto/ciphersuite.js'
import { getCipherSuite } from '../src/crypto/get-ciphersuite-impl.js'
import { nextEpochContext } from '../src/client-state.js'
import { createConfirmedHash } from '../src/transcript-hash.js'
import type { GroupContext } from '../src/group-context.js'
import type { FramedContentCommit } from '../src/framed-content.js'

const content:FramedContentCommit = {
    groupId: new Uint8Array([1]),
    epoch: 0n,
    sender: { senderType: 'member', leafIndex: 0 },
    authenticatedData: new Uint8Array([2]),
    contentType: 'commit',
    commit: { proposals: [], path: undefined },
}

// RFC 9420 11: the creator computes the epoch-0 confirmation tag over the
// empty confirmed transcript hash, then the interim transcript hash from
// that tag, as at every other epoch. OpenMLS and MLS++ do the same, so an
// external commit at epoch 0 derives the epoch-1 secrets they do.
test('nextEpochContext hashes the epoch-0 confirmation tag', async (t) => {
    const impl = await getCipherSuite(getCiphersuiteFromId(1))

    const groupContext:GroupContext = {
        version: 'mls10',
        cipherSuite: impl.name,
        groupId: new Uint8Array([1]),
        epoch: 0n,
        treeHash: new Uint8Array([9]),
        confirmedTranscriptHash: new Uint8Array(),
        extensions: [],
    }

    const signature = new Uint8Array([5])
    const confirmationTag = new Uint8Array([6])
    const updatedTreeHash = new Uint8Array([7])

    const updated = await nextEpochContext(
        groupContext,
        'mls_public_message',
        content,
        signature,
        updatedTreeHash,
        confirmationTag,
        impl.hash,
    )

    // interim_transcript_hash[0] = Hash("" || opaque<V> tag), written out
    // by hand: a one-byte tag takes a one-byte length prefix
    const interim0 = await impl.hash.digest(new Uint8Array([1, 6]))
    const expectedConfirmedHash = await createConfirmedHash(
        interim0,
        { wireformat: 'mls_public_message', content, signature },
        impl.hash,
    )

    t.deepEqual(
        updated.confirmedTranscriptHash,
        expectedConfirmedHash,
        'confirmed_transcript_hash[1] is derived from the ' +
            'interim_transcript_hash[0] over the epoch-0 tag',
    )
})
