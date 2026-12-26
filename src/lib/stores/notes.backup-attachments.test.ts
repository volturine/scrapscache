/**
 * A backup made while an attachment's bytes were not on the device lists it without
 * them. Making one says so, and restoring one never costs the device bytes it has.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackupImportMode, type ScrapsCacheBackup } from '#lib/backup.js';
import * as idb from '#lib/db/idb.js';
import * as canvasFile from '#lib/excalidrawFile.js';
import * as historyClient from '#lib/historyClient.js';
import { photoMarker } from '#lib/photoMarker.js';
import { sha256 } from '#lib/syncHash.js';
import { keepDrawing, keepFiles } from '#lib/unfinishedAttachments.js';
import type { Note, NoteImage } from '#lib/types.js';
import { workspaceRewrites } from '#lib/stores/workspaceRewrites.svelte.js';
import { notesStore } from './notes.svelte';
import { syncStore } from './sync.svelte';
import { linkTestWorkspace, unlinkTestWorkspace } from '../../tests/syncing';
import { emptyWorkspace, TEST_WORKSPACE } from '../../tests/workspace';

const KEPT = 'unfinished-attachment:';

async function photo(id: string, content: string): Promise<NoteImage> {
	const dataUrl = `data:image/png;base64,${btoa(content)}`;
	return {
		id,
		name: `${id}.png`,
		mime: 'image/png',
		dataUrl,
		createdAt: 1,
		contentHash: await sha256(dataUrl)
	};
}

function note(id: string, images: NoteImage[], body = ''): Note {
	return {
		id,
		title: id,
		body,
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 1,
		reminder: null,
		labels: [],
		images
	};
}

function backupOf(...notes: Note[]): ScrapsCacheBackup {
	return {
		version: 5,
		exportedAt: 1,
		notes,
		labels: [],
		boards: [],
		activeBoardId: '',
		tombstones: {},
		labelTombstones: {},
		boardTombstones: {},
		canvasLibrary: [],
		reminderHistory: [],
		ui: { sidebarOpen: true, dark: null, layout: 'grid', rawMarkdown: false }
	};
}

const lacking = (image: NoteImage): NoteImage => ({ ...image, dataUrl: '' });

/** Every note the device stores with the bytes it holds, by title. */
async function stored() {
	const rows = await idb.getAllNotesMetadata(TEST_WORKSPACE);
	return Promise.all(rows.map((row) => idb.hydrateNoteAttachments(TEST_WORKSPACE, row)));
}

async function open(...notes: Note[]) {
	for (const item of notes) await idb.putNote(TEST_WORKSPACE, item);
	await notesStore.reloadForProfile();
	await notesStore.waitForPendingProfileWrites();
}

async function restore(backup: ScrapsCacheBackup, mode: BackupImportMode) {
	expect(await workspaceRewrites.importBackup(backup, mode)).toEqual({ success: true });
	await notesStore.waitForPendingProfileWrites();
}

/**
 * What another window does while the next import runs, as late as it can: right after
 * the import first reads which bytes are here, or as it lands when it reads none.
 */
function meanwhile(act: () => Promise<unknown>) {
	let done = false;
	const once = async () => {
		if (done) return;
		done = true;
		await act();
	};
	const { readStoredAttachmentVersions: read, rewriteWorkspace: land } = idb;
	vi.spyOn(idb, 'readStoredAttachmentVersions').mockImplementation(async (pid) => {
		const before = await read(pid);
		await once();
		return before;
	});
	vi.spyOn(idb, 'rewriteWorkspace').mockImplementation(async (...args) => {
		await once();
		return land(...args);
	});
}

beforeEach(async () => {
	localStorage.clear();
	localStorage.setItem('scrapscache-seeded', '1');
	await emptyWorkspace(TEST_WORKSPACE);
	notesStore.notes = [];
	notesStore.labels = [];
	notesStore.deletedNoteIds = {};
	notesStore.deviceReadFailed = false;
	syncStore.profiles = [{ id: TEST_WORKSPACE, name: 'Test', syncKey: '', createdAt: 0 }];
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	unlinkTestWorkspace();
	syncStore.account = null;
});

describe('restoring a backup that lists an attachment without its bytes', () => {
	it('keeps the bytes this device holds when it replaces the notes', async () => {
		const shot = await photo('shot', 'the photo');
		await open(note('trip', [shot]));

		await restore(
			backupOf(note('trip', [lacking(shot)], photoMarker(shot))),
			BackupImportMode.Replace
		);

		const [restored, ...others] = await stored();
		expect(others).toEqual([]);
		expect(restored.id).not.toBe('trip');
		expect(restored.body).toBe(photoMarker(shot));
		expect(restored.images).toMatchObject([
			{ id: 'shot', dataUrl: shot.dataUrl, contentHash: shot.contentHash }
		]);

		// The same file again: the note has the id the first restore gave it by now.
		await restore(backupOf(note('trip', [lacking(shot)])), BackupImportMode.Replace);
		expect((await stored())[0].images).toMatchObject([{ dataUrl: shot.dataUrl }]);
	});

	it('keeps the version this device holds when the backup lists another', async () => {
		const crop = await photo('shot', 'cropped');
		const listed = { ...lacking(await photo('shot', 'before')), thumbUrl: 'data:image/png,old' };
		await open(note('trip', [crop]));

		await restore(backupOf(note('trip', [listed])), BackupImportMode.Replace);

		const [image] = (await stored())[0].images!;
		expect(image).toMatchObject({ dataUrl: crop.dataUrl, contentHash: crop.contentHash });
		expect(image.thumbUrl).not.toBe(listed.thumbUrl);
	});

	it('puts the bytes this device holds in the copy it adds, and leaves the note alone', async () => {
		const shot = await photo('shot', 'the photo');
		await open(note('trip', [shot]));

		await restore(backupOf(note('trip', [lacking(shot)])), BackupImportMode.Keep);

		const notes = await stored();
		expect(notes).toHaveLength(2);
		for (const item of notes)
			expect(item.images).toMatchObject([{ dataUrl: shot.dataUrl, name: 'shot.png' }]);
		expect(new Set(notes.map((item) => item.images![0].id)).size).toBe(2);
	});

	it('uses the bytes in the backup when it has them', async () => {
		await open(note('trip', [await photo('shot', 'on the device')]));
		const backedUp = await photo('shot', 'in the backup');

		await restore(backupOf(note('trip', [backedUp])), BackupImportMode.Replace);

		expect((await stored())[0].images).toMatchObject([{ dataUrl: backedUp.dataUrl }]);
	});

	it('still puts in what was on its way into a note the backup has', async () => {
		await open(note('trip', []), note('other', []));
		const files = [new File(['one'], 'one.txt')];
		await keepFiles(TEST_WORKSPACE, 'trip', files, 'hd').release(files);
		await keepFiles(TEST_WORKSPACE, 'other', files, 'hd').release(files);

		await restore(backupOf(note('trip', [])), BackupImportMode.Replace);

		await vi.waitFor(async () =>
			expect((await stored()).map(({ title, images }) => [title, images?.[0]?.name])).toEqual([
				['trip', 'one.txt']
			])
		);
		await vi.waitFor(async () =>
			expect(await idb.getSyncStateEntries(TEST_WORKSPACE, KEPT)).toEqual([])
		);
	});

	describe.each([BackupImportMode.Replace, BackupImportMode.Keep])(
		'while another window saves, to %s',
		(mode) => {
			/** The restored note: a replacement leaves no other, a copy has an id of its own. */
			const restored = async () => {
				const notes = (await stored()).filter(({ id }) => id !== 'trip');
				expect(notes).toHaveLength(1);
				return notes[0];
			};

			it('keeps a photo that is cropped', async () => {
				const [shot, crop] = [await photo('shot', 'the photo'), await photo('shot', 'cropped')];
				await open(note('trip', [shot]));
				meanwhile(() => idb.saveNote(TEST_WORKSPACE, { ...note('trip', [crop]), updatedAt: 2 }));

				await restore(backupOf(note('trip', [lacking(shot)])), mode);

				expect((await restored()).images).toMatchObject([
					{ dataUrl: crop.dataUrl, contentHash: crop.contentHash }
				]);
			});

			it('keeps a photo whose note is typed in all the time', async () => {
				const shot = await photo('shot', 'the photo');
				await open(note('trip', [shot]));
				const land = idb.rewriteWorkspace;
				let typed = 1;
				const landing = vi.spyOn(idb, 'rewriteWorkspace').mockImplementation(async (...args) => {
					typed += 1;
					const edited = { ...note('trip', [lacking(shot)], 'x'.repeat(typed)), updatedAt: typed };
					await idb.saveNote(TEST_WORKSPACE, edited, ['note:trip']);
					return land(...args);
				});

				await restore(backupOf(note('trip', [lacking(shot)])), mode);

				expect(landing).toHaveBeenCalledTimes(1);
				expect((await restored()).images).toMatchObject([{ dataUrl: shot.dataUrl }]);
			});

			it('keeps a photo that finishes going into its note', async () => {
				await open(note('trip', []));
				const files = [new File(['one'], 'one.txt')];
				const kept = keepFiles(TEST_WORKSPACE, 'trip', files, 'hd');
				await kept.saved;
				const shot = await photo(kept.idOf(files[0])!, 'one');
				meanwhile(async () => {
					await idb.putNote(TEST_WORKSPACE, note('trip', [shot]));
					await kept.release();
				});

				await restore(backupOf(note('trip', [lacking(shot)])), mode);

				await vi.waitFor(async () =>
					expect((await restored()).images).toMatchObject([
						{ dataUrl: expect.stringContaining(btoa('one')) }
					])
				);
			});
		}
	);

	it('still puts in what another window accepts for a note the backup has', async () => {
		await open(note('trip', [await photo('shot', 'the photo')]));
		const files = [new File(['one'], 'one.txt')];
		meanwhile(() => keepFiles(TEST_WORKSPACE, 'trip', files, 'hd').release(files));

		await restore(backupOf(note('trip', [])), BackupImportMode.Replace);

		await vi.waitFor(async () =>
			expect((await stored()).map(({ images }) => images?.map(({ name }) => name))).toEqual([
				['one.txt']
			])
		);
	});

	it('puts the original this device still has to finish in the copy it adds too', async () => {
		await open(note('trip', []));
		const files = [new File(['one'], 'one.txt')];
		const kept = keepFiles(TEST_WORKSPACE, 'trip', files, 'hd');
		await kept.release(files);
		const id = kept.idOf(files[0])!;
		const listed = { ...lacking(await photo(id, 'one')), name: 'one.txt', mime: 'text/plain' };
		const backup = backupOf(note('trip', [listed], photoMarker(listed)));

		expect(await workspaceRewrites.attachmentsNowhere(backup)).toBe(0);
		await restore(backup, BackupImportMode.Keep);

		await vi.waitFor(async () => {
			const copy = (await stored()).find((item) => item.id !== 'trip')!;
			expect(copy.images).toMatchObject([
				{ name: 'one.txt', dataUrl: expect.stringContaining(btoa('one')) }
			]);
			expect(copy.images![0].id).not.toBe(id);
			expect(copy.body).toBe(photoMarker({ ...listed, id: copy.images![0].id }));
		});
		// The note it was meant for still gets it: the window at work on it is this one.
		await vi.waitFor(async () =>
			expect((await idb.getSyncStateEntries(TEST_WORKSPACE, KEPT)).map(([key]) => key)).toEqual([
				`${KEPT}trip:${id}`
			])
		);
	});

	it.each([BackupImportMode.Replace, BackupImportMode.Keep])(
		'puts in a drawing that was going over its canvas, to %s',
		async (mode) => {
			const drawing = await photo('drawing', 'drawn since');
			vi.spyOn(canvasFile, 'canvasFromScene').mockResolvedValue(drawing);
			const canvas = await photo('canvas', 'as it was');
			await open(note('trip', [canvas]));
			const box = { id: 'box', type: 'rectangle', x: 0, y: 0, width: 5, height: 5 };
			const scene = { elements: [box], appState: {} };
			await keepDrawing(TEST_WORKSPACE, 'trip', 'Canvas').leave(scene, drawing.contentHash);
			const listed = lacking({ ...canvas, contentHash: drawing.contentHash });

			await restore(backupOf(note('older id', [listed])), mode);

			await vi.waitFor(async () => {
				const restored = (await stored()).filter(({ id }) => id !== 'trip');
				expect(restored.map(({ images }) => images?.map(({ dataUrl }) => dataUrl))).toEqual([
					[canvas.dataUrl, drawing.dataUrl]
				]);
				const ids = (await stored()).flatMap(({ images }) => images!.map(({ id }) => id));
				expect(new Set(ids).size).toBe(ids.length);
			});
		}
	);

	it('puts it in by the attachment it is when an earlier restore renamed its note', async () => {
		await open(note('trip', []));
		const files = [new File(['one'], 'one.txt')];
		const kept = keepFiles(TEST_WORKSPACE, 'trip', files, 'hd');
		await kept.release(files);
		const id = kept.idOf(files[0])!;
		const empty = { ...lacking(await photo(id, 'one')), name: 'one.txt', mime: 'text/plain' };

		await restore(backupOf(note('older id', [empty])), BackupImportMode.Replace);

		await vi.waitFor(async () => {
			expect((await stored())[0].images).toMatchObject([
				{ id, dataUrl: expect.stringContaining(btoa('one')) }
			]);
		});
	});

	it('does not bring back one the backup had taken out of its note', async () => {
		await open(note('trip', []));
		const files = [new File(['one'], 'one.txt')];
		const kept = keepFiles(TEST_WORKSPACE, 'trip', files, 'hd');
		await kept.release(files);
		const taken = { ...note('trip', []), imageTombstones: { [kept.idOf(files[0])!]: 5 } };
		notesStore.notes = [taken];
		expect((await notesStore.exportBackup()).missing).toBe(0);

		await restore(backupOf(taken), BackupImportMode.Replace);
		await notesStore.reloadForProfile();
		await notesStore.waitForPendingProfileWrites();

		expect((await stored()).map(({ images }) => images)).toEqual([[]]);
	});

	it('leaves the notes and their bytes as they were when it cannot be written', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const shot = await photo('shot', 'the photo');
		await open(note('trip', [shot]));
		const files = [new File(['one'], 'one.txt')];
		await keepFiles(TEST_WORKSPACE, 'trip', files, 'hd').release(files);
		const before = await idb.getSyncStateEntries(TEST_WORKSPACE, KEPT);
		const realPut = IDBObjectStore.prototype.put;
		vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
			this: IDBObjectStore,
			...args: Parameters<IDBObjectStore['put']>
		) {
			if (this.name === 'notes') throw new DOMException('Full', 'QuotaExceededError');
			return realPut.apply(this, args);
		});

		const result = await workspaceRewrites.importBackup(
			backupOf(note('trip', [lacking(shot)])),
			BackupImportMode.Replace
		);

		vi.mocked(IDBObjectStore.prototype.put).mockRestore();
		expect(result.success).toBe(false);
		expect(await stored()).toMatchObject([{ id: 'trip', images: [{ dataUrl: shot.dataUrl }] }]);
		expect(await idb.getSyncStateEntries(TEST_WORKSPACE, KEPT)).toEqual(before);
	});

	it('stops listing one that is nowhere, and counts it before the restore', async () => {
		const [here, gone] = [await photo('here', 'here'), await photo('gone', 'gone')];
		await open(note('trip', [here]));
		const files = [new File(['one'], 'one.txt')];
		const coming = keepFiles(TEST_WORKSPACE, 'trip', files, 'hd');
		const comingId = coming.idOf(files[0])!;
		await coming.release(files);
		const backup = backupOf(
			note(
				'trip',
				[lacking(here), lacking(gone), { ...lacking(here), id: comingId }],
				`a\n${photoMarker(gone)}\nb`
			)
		);

		expect(await workspaceRewrites.attachmentsNowhere(backup)).toBe(1);
		await restore(backup, BackupImportMode.Replace);
		await notesStore.reloadForProfile();
		await notesStore.waitForPendingProfileWrites();

		const [restored] = await stored();
		expect(restored.images?.map((image) => image.id).sort()).toEqual(['here', comingId].sort());
		expect(restored.images?.every((image) => image.dataUrl)).toBe(true);
		expect(restored.body).toBe('a\nb');
	});
});

describe('making a backup while an attachment is not on the device', () => {
	const relayRecord = (image: NoteImage) => ({
		id: image.id,
		mime: image.mime,
		hash: image.contentHash!,
		createdAt: 1,
		dataUrl: image.dataUrl
	});

	it('says how many are listed without bytes or still on their way in', async () => {
		const [here, away] = [await photo('here', 'here'), await photo('away', 'away')];
		await open(note('trip', [here]));
		notesStore.notes = [
			{ ...notesStore.notes[0], images: [lacking(here), lacking(away)] },
			note('other', [])
		];
		const kept = keepFiles(TEST_WORKSPACE, 'other', [new File(['one'], 'one.txt')], 'hd');
		await kept.saved;

		const { backup, missing } = await notesStore.exportBackup();

		expect(missing).toBe(2);
		expect(backup.notes[0].images).toMatchObject([{ dataUrl: here.dataUrl }, { dataUrl: '' }]);
		await kept.release();
	});

	it('does not count what is in the note already', async () => {
		const files = [new File(['one'], 'one.txt')];
		const kept = keepFiles(TEST_WORKSPACE, 'trip', files, 'hd');
		await kept.saved;
		await open(note('trip', [await photo(kept.idOf(files[0])!, 'one')]));
		expect((await notesStore.exportBackup()).missing).toBe(0);
		await kept.release();
	});

	it('is still made when the database cannot be read, without claiming that nothing is missing', async () => {
		notesStore.notes = [note('trip', [])];
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		vi.spyOn(idb, 'getSyncStateEntries').mockRejectedValueOnce(
			new Error('IndexedDB is not available')
		);

		const { backup, missing } = await notesStore.exportBackup();

		expect(backup.notes.map(({ id }) => id)).toEqual(['trip']);
		expect(missing).toBeNull();
	});

	it('takes from the server what the database cannot hand over, without claiming that nothing is missing', async () => {
		const shot = await photo('shot', 'the photo');
		linkTestWorkspace();
		notesStore.notes = [note('trip', [lacking(shot)])];
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		vi.spyOn(idb, 'hydrateNoteAttachments').mockRejectedValueOnce(
			new Error('IndexedDB is not available')
		);
		vi.spyOn(historyClient, 'loadCurrentAttachment').mockResolvedValueOnce(relayRecord(shot));

		const { backup, missing } = await notesStore.exportBackup();

		expect(backup.notes[0].images).toMatchObject([{ dataUrl: shot.dataUrl }]);
		expect(missing).toBeNull();
	});

	it('does not claim that nothing is missing after the notes themselves could not be read', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		vi.spyOn(idb, 'getAllNotesMetadata').mockRejectedValueOnce(new Error('Could not read'));
		await open();
		expect(notesStore.deviceReadFailed).toBe(true);

		expect((await notesStore.exportBackup()).missing).toBeNull();
	});

	it('asks the server of a synced workspace for them', async () => {
		const away = await photo('away', 'away');
		const changed = await photo('changed', 'as listed');
		linkTestWorkspace();
		notesStore.notes = [note('trip', [lacking(away), lacking(changed)])];
		const load = vi
			.spyOn(historyClient, 'loadCurrentAttachment')
			.mockResolvedValueOnce(relayRecord(away))
			.mockResolvedValueOnce(relayRecord(await photo('changed', 'another version')));

		const { backup, missing } = await notesStore.exportBackup();

		expect(load.mock.calls.map(([, id]) => id)).toEqual(['away', 'changed']);
		expect(backup.notes[0].images).toMatchObject([{ dataUrl: away.dataUrl }, { dataUrl: '' }]);
		expect(missing).toBe(1);
	});

	it('is made without them when the server cannot be reached, or never answers', async () => {
		const images = [lacking(await photo('one', 'one')), lacking(await photo('two', 'two'))];
		linkTestWorkspace();
		notesStore.notes = [note('trip', images)];
		const load = vi
			.spyOn(historyClient, 'loadCurrentAttachment')
			.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		expect((await notesStore.exportBackup()).missing).toBe(2);
		// One answer is enough to know that the rest will not come either.
		expect(load).toHaveBeenCalledTimes(1);

		load.mockImplementation(
			(_account, _id, signal) =>
				new Promise((_, reject) =>
					signal!.addEventListener('abort', () => reject(signal!.reason as Error))
				)
		);
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const exported = notesStore.exportBackup();
		await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
		await vi.advanceTimersByTimeAsync(15_000);
		expect((await exported).missing).toBe(2);
	});
});
