import { describe, expect, it } from 'vitest';
import {
	SYNC_DELTA_PATH,
	SYNC_PROTOCOL_HEADER,
	SYNC_PROTOCOL_VERSION
} from '#lib/model/protocol.js';
import { stableStringify } from '#lib/model/stableStringify.js';
import {
	parseRecordKey,
	PROFILE_META_KEY,
	recordKey,
	syncRecordKey,
	type RecordKind
} from '#lib/syncRecords.js';
import { encryptBackup } from '#lib/backupCrypto.js';

describe('wire protocol and storage contracts (golden)', () => {
	it('pins the sync protocol header, version, and delta endpoint path', () => {
		expect({
			header: SYNC_PROTOCOL_HEADER,
			version: SYNC_PROTOCOL_VERSION,
			deltaPath: SYNC_DELTA_PATH
		}).toEqual({
			header: 'x-scrapscache-sync-version',
			version: '3',
			deltaPath: '/api/sync/v2/delta'
		});
	});

	it('pins every canonical RecordKind key encoding and round-trip parsing', () => {
		const kinds: RecordKind[] = [
			'note',
			'attachment',
			'label',
			'board',
			'library-item',
			'note-tombstone',
			'label-tombstone',
			'board-tombstone',
			'library-item-tombstone'
		];
		expect(kinds.map((kind) => recordKey(kind, 'id-1'))).toEqual([
			'note:id-1',
			'attachment:id-1',
			'label:id-1',
			'board:id-1',
			'library-item:id-1',
			'note-tombstone:id-1',
			'label-tombstone:id-1',
			'board-tombstone:id-1',
			'library-item-tombstone:id-1'
		]);
		for (const kind of kinds) {
			expect(parseRecordKey(recordKey(kind, 'a:b:c'))).toEqual({ kind, id: 'a:b:c' });
		}
		expect(PROFILE_META_KEY).toBe('profile-meta');
		expect(parseRecordKey(PROFILE_META_KEY)).toBeNull();
		expect(syncRecordKey({ kind: 'profile-meta', value: { name: 'Main' } })).toBe('profile-meta');
	});

	it('pins canonical stableStringify output for deterministic tie-breaking across devices', () => {
		expect(stableStringify({ z: 1, a: { c: true, b: [2, 1] } })).toBe(
			'{"a":{"b":[2,1],"c":true},"z":1}'
		);
	});

	it('pins the encrypted backup envelope contract shape', async () => {
		const envelope = await encryptBackup({ notes: [] }, 'correct horse battery staple', {
			memoryKiB: 8 * 1024,
			iterations: 2,
			parallelism: 1,
			chunkBytes: 1024
		});
		expect({
			format: envelope.format,
			version: envelope.version,
			kdfName: envelope.kdf.name,
			kdfKeys: Object.keys(envelope.kdf).toSorted(),
			envelopeKeys: Object.keys(envelope).toSorted(),
			chunkKeys: Object.keys(envelope.chunks[0]).toSorted()
		}).toEqual({
			format: 'scraps-cache-encrypted-backup',
			version: 1,
			kdfName: 'argon2id',
			kdfKeys: ['iterations', 'memoryKiB', 'name', 'parallelism', 'salt'],
			envelopeKeys: ['chunkBytes', 'chunkCount', 'chunks', 'format', 'kdf', 'version'],
			chunkKeys: ['ciphertext', 'nonce']
		});
	});
});
