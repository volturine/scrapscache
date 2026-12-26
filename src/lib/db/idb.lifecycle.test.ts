/**
 * Closing and deleting a database are the two moments a queued write can be
 * lost, and the two moments a caller can be told their data is gone while it
 * is still on the device. Both are checked here rather than trusted to the
 * callers that happen to await the right thing.
 */

import { describe, expect, it, vi } from 'vitest';
import { openDB } from 'idb';
import {
	closeDeviceDatabase,
	DeleteBlockedError,
	DEVICE_DB_NAME,
	setRegisteredWorkspaces,
	deleteProfileDatabase,
	dropDatabase,
	getAllLabels,
	getAllNotesMetadata,
	getDeviceDB,
	getSyncState,
	isProfileReleased,
	saveLabel,
	putNote,
	releaseProfile,
	resolveDbName,
	resumeProfile,
	setSyncState
} from './idb';
import { readProfiles, removeProfileRecord, saveProfile } from '../profiles';
import type { Label, Note } from '#lib/types.js';
import { TEST_WORKSPACE } from '../../tests/workspace';

const PROFILE = 'workspace-lifecycle';
const PROFILE_DB = resolveDbName(PROFILE);

function note(id: string): Note {
	return {
		id,
		title: id,
		body: '',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 1,
		reminder: null,
		labels: []
	};
}

function label(id: string): Label {
	return { id, name: id, createdAt: 1, updatedAt: 1 };
}

async function databaseNames(): Promise<string[]> {
	const databases = await indexedDB.databases();
	return databases.map((entry) => entry.name).filter((name): name is string => !!name);
}

describe('closeDeviceDatabase', () => {
	it('lets a write that was never awaited finish before closing', async () => {
		// The stores queue writes and move on, so the close has to cover them.
		void putNote(PROFILE, note('unawaited'));
		void saveLabel(PROFILE, label('unawaited-tag'));

		await closeDeviceDatabase();

		expect((await getAllNotesMetadata(PROFILE)).map((item) => item.id)).toEqual(['unawaited']);
		expect((await getAllLabels(PROFILE)).map((item) => item.id)).toEqual(['unawaited-tag']);
	});

	it('leaves no connection of its own behind for a delete to trip over', async () => {
		await putNote(PROFILE, note('kept'));

		await closeDeviceDatabase();
		await dropDatabase(PROFILE_DB);

		expect(await databaseNames()).not.toContain(PROFILE_DB);
	});
});

describe('the device database across builds', () => {
	it('steps aside when a newer build in another window upgrades it', async () => {
		await getDeviceDB();
		const newer = await Promise.race([
			openDB(DEVICE_DB_NAME, 99),
			new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000))
		]);
		expect(newer).not.toBeNull();
		newer?.close();
	});

	it('keeps workspace writes moving while its own upgrade waits on an older window', async () => {
		await closeDeviceDatabase();
		await dropDatabase(DEVICE_DB_NAME);
		// An older build that never lets go of version 1.
		const older = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open(DEVICE_DB_NAME, 1);
			request.onupgradeneeded = () =>
				request.result.createObjectStore('workspaces', { keyPath: 'id' });
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const registry = setRegisteredWorkspaces([{ id: PROFILE, syncKey: '' }]);

		await expect(
			Promise.race([
				setSyncState(PROFILE, 'still-moving', 1).then(() => 'written'),
				new Promise((resolve) => setTimeout(() => resolve('stuck'), 1000))
			])
		).resolves.toBe('written');

		older.close();
		await registry;
	});
});

describe('dropDatabase', () => {
	it('waits out a blocked delete instead of reporting success early', async () => {
		await putNote(PROFILE, note('blocking'));
		await closeDeviceDatabase();
		// A connection this module does not own, as another tab would hold.
		const other = await openDB(PROFILE_DB);

		let settled = false;
		const deletion = dropDatabase(PROFILE_DB).then(() => {
			settled = true;
		});
		await Promise.resolve();
		expect(settled).toBe(false);

		other.close();
		await deletion;

		expect(settled).toBe(true);
		expect(await databaseNames()).not.toContain(PROFILE_DB);
	});

	it('fails when the block never clears, rather than claiming the data is gone', async () => {
		await putNote(PROFILE, note('stuck'));
		await closeDeviceDatabase();
		const other = await openDB(PROFILE_DB);

		try {
			const failure = await dropDatabase(PROFILE_DB, 20).catch((error: Error) => error);

			expect(failure).toBeInstanceOf(Error);
			expect((failure as Error).message).toMatch(/still open/);
			// The name a database is built from carries the workspace id.
			expect((failure as Error).message).not.toContain(PROFILE);
			expect(await databaseNames()).toContain(PROFILE_DB);
		} finally {
			other.close();
		}
	});

	// The browser cannot call a delete off. Past the grace it is still queued, and
	// it lands the moment the last connection closes.
	it('still reports when a delete it stopped waiting on finally lands', async () => {
		await putNote(PROFILE, note('put-off'));
		await closeDeviceDatabase();
		const other = await openDB(PROFILE_DB);

		const failure = await dropDatabase(PROFILE_DB, 20).catch((error: Error) => error);
		expect(failure).toBeInstanceOf(DeleteBlockedError);

		other.close();
		await (failure as DeleteBlockedError).completion;

		expect(await databaseNames()).not.toContain(PROFILE_DB);
	});
});

describe('deleteProfileDatabase', () => {
	it('removes the workspace database once its queued writes have landed', async () => {
		void putNote(PROFILE, note('in-flight'));

		await deleteProfileDatabase(PROFILE);

		expect(await databaseNames()).not.toContain(PROFILE_DB);
	});

	it('leaves every other workspace and the device database alone', async () => {
		await putNote(TEST_WORKSPACE, note('other'));
		await putNote(PROFILE, note('scoped'));
		await setRegisteredWorkspaces([
			{ id: TEST_WORKSPACE, syncKey: '' },
			{ id: PROFILE, syncKey: '' }
		]);

		await deleteProfileDatabase(PROFILE);

		expect(await databaseNames()).toContain(DEVICE_DB_NAME);
		expect((await getAllNotesMetadata(TEST_WORKSPACE)).map((item) => item.id)).toEqual(['other']);
	});
});

describe('deleteStoredProfile', () => {
	it('takes the workspace off the keyring once its data is gone', async () => {
		await saveProfile({ id: PROFILE, name: 'Removed', syncKey: '', createdAt: 1 });
		await putNote(PROFILE, note('removed'));

		await removeProfileRecord(PROFILE);

		expect(readProfiles().map((entry) => entry.id)).not.toContain(PROFILE);
		expect(await databaseNames()).not.toContain(PROFILE_DB);
	});

	// The keyring entry is the only way back to a workspace's database. Removed
	// while the data stayed, it would leave every note on the device with nothing
	// able to reach or remove it; kept after the data went, it would name nothing.
	it('keeps the keyring entry while a delete is held up, and drops it when it lands', async () => {
		await saveProfile({ id: PROFILE, name: 'Held up', syncKey: '', createdAt: 1 });
		await putNote(PROFILE, note('kept-for-now'));
		await closeDeviceDatabase();
		// A connection this module does not own, as another tab would hold.
		const other = await openDB(PROFILE_DB);

		const failure = await removeProfileRecord(PROFILE).catch((error: Error) => error);

		expect(failure).toBeInstanceOf(DeleteBlockedError);
		expect(readProfiles().map((entry) => entry.id)).toContain(PROFILE);
		expect(await databaseNames()).toContain(PROFILE_DB);

		other.close();
		await (failure as DeleteBlockedError).completion;
		await Promise.resolve();

		expect(readProfiles().map((entry) => entry.id)).not.toContain(PROFILE);
		expect(await databaseNames()).not.toContain(PROFILE_DB);
	});

	it('does not call a held-up delete complete while the keyring still names the workspace', async () => {
		await saveProfile({ id: PROFILE, name: 'Held up', syncKey: '', createdAt: 1 });
		await putNote(PROFILE, note('kept-for-now'));
		await closeDeviceDatabase();
		const other = await openDB(PROFILE_DB);
		const failure = await removeProfileRecord(PROFILE).catch((error: Error) => error);
		const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new DOMException('full', 'QuotaExceededError');
		});

		other.close();

		await expect((failure as DeleteBlockedError).completion).rejects.toThrow(/could not be saved/);
		full.mockRestore();
		expect(readProfiles().map((entry) => entry.id)).toContain(PROFILE);
	});
});

describe('releasing a workspace another window removed', () => {
	it('refuses to open it again, and leaves the shared device database alone', async () => {
		await putNote(PROFILE, note('released'));
		await putNote(TEST_WORKSPACE, note('device'));

		releaseProfile(PROFILE);

		await expect(getAllNotesMetadata(PROFILE)).rejects.toThrow(/no longer on this device/);
		expect((await getAllNotesMetadata(TEST_WORKSPACE)).map((item) => item.id)).toEqual(['device']);
	});

	it('serves it again once a keyring entry names it', async () => {
		await putNote(PROFILE, note('restored'));

		releaseProfile(PROFILE);
		resumeProfile(PROFILE);

		expect((await getAllNotesMetadata(PROFILE)).map((item) => item.id)).toEqual(['restored']);
	});

	// Without this the delete waits out its whole grace and fails, and the user
	// is told a workspace could not be removed with no way to see why.
	it('steps out of the way of a delete another window started', async () => {
		await putNote(PROFILE, note('holding'));

		await dropDatabase(PROFILE_DB, 50);

		expect(await databaseNames()).not.toContain(PROFILE_DB);
		expect(isProfileReleased(PROFILE)).toBe(true);
	});

	// The keyring still names a workspace until its delete lands. Serving it again
	// on that word would let a queued write rebuild the database behind the delete.
	it('keeps refusing a workspace whose delete was asked for, whatever the keyring says', async () => {
		await putNote(PROFILE, note('holding'));
		await dropDatabase(PROFILE_DB, 50);

		resumeProfile(PROFILE);

		expect(isProfileReleased(PROFILE)).toBe(true);
		await expect(getAllNotesMetadata(PROFILE)).rejects.toThrow(/no longer on this device/);
		expect(await databaseNames()).not.toContain(PROFILE_DB);
	});
});
