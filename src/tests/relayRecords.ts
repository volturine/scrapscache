import { expect } from 'vitest';
import type { SyncStore as RelayStore } from '#lib/server/syncStore.js';
import {
	decryptSyncPayload,
	encryptSyncPayload,
	randomOpaqueId,
	type SyncIdentity
} from '#lib/syncPairing.js';
import { sha256 } from '#lib/syncHash.js';
import type { SyncRecordPayload } from '#lib/syncRecords.js';

/** Every record the relay holds for an account, decrypted. */
export async function readRelayRecords(
	relay: RelayStore,
	{ accountId, syncKey }: SyncIdentity
): Promise<SyncRecordPayload[]> {
	const records: SyncRecordPayload[] = [];
	let cursor = 0;
	for (;;) {
		const page = await relay.sync(accountId, cursor, [], [], 50);
		for (const { ciphertext, slot } of page.envelopes)
			records.push(decryptSyncPayload(syncKey, ciphertext, slot) as SyncRecordPayload);
		cursor = page.cursor;
		if (!page.hasMore) return records;
	}
}

/** Another device of an account writes a record to the relay. */
export async function writeRelayRecord(
	relay: RelayStore,
	{ accountId, syncKey }: SyncIdentity,
	payload: SyncRecordPayload,
	key: string
): Promise<void> {
	const slot = await sha256(`${syncKey}\u0000${key}`);
	const caughtUp = (await relay.sync(accountId, 0, [], [], 50)).cursor;
	const ciphertext = encryptSyncPayload(syncKey, payload, slot);
	const envelope = { id: randomOpaqueId(), slot, expectedId: null, ciphertext };
	const written = await relay.sync(accountId, caughtUp, [envelope], [], 50);
	expect(written.writesAccepted).toBe(true);
}
