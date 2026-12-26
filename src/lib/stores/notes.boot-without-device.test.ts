import { afterEach, describe, expect, it, vi } from 'vitest';
import * as idb from '#lib/db/idb.js';
import type { NoteImage } from '#lib/types.js';
import { seedTestKeyring, TEST_WORKSPACE } from '../../tests/workspace';
import { kanbanStore } from './kanban.svelte';
import { notesStore } from './notes.svelte';

describe('booting without a readable device store', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		notesStore.notes = [];
		notesStore.labels = [];
		notesStore.lastPersistError = null;
	});

	it('finishes the boot when the boards cannot be read, and says so', async () => {
		vi.spyOn(kanbanStore, 'hydrateFromDevice').mockRejectedValueOnce(
			new Error('IndexedDB is not available')
		);
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		notesStore.loaded = false;

		await expect(notesStore.init()).resolves.toBeUndefined();

		expect(notesStore.loaded).toBe(true);
		expect(notesStore.lastPersistError).toMatch(/boards.*IndexedDB is not available/);
	});

	it('tells notes that could not be read from none, and reads them again when asked', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		localStorage.clear();
		seedTestKeyring();
		localStorage.setItem('scrapscache-seeded', '1');
		const stored = notesStore.createNote({ title: 'Still on the device' });
		await notesStore.saving.saveNow(stored);
		notesStore.saving.cancelScheduledMirror();
		notesStore.notes = [];
		vi.spyOn(idb, 'getAllNotesMetadata').mockRejectedValueOnce(new Error('Internal error'));
		vi.spyOn(idb, 'saveNote').mockRejectedValue(new Error('Internal error'));

		await notesStore.init();
		expect(notesStore.notes).toEqual([]);
		expect(notesStore.deviceReadFailed).toBe(true);

		// Written meanwhile with a photo whose bytes only this window has.
		const photo: NoteImage = {
			id: 'p',
			mime: 'image/png',
			dataUrl: 'data:image/png;base64,AA==',
			createdAt: 1
		};
		const added = notesStore.createNote({ title: 'Written since', images: [photo] });
		await notesStore.saving.waitForNote(added.id);
		vi.mocked(idb.saveNote).mockRestore();

		await notesStore.readDeviceAgain();
		expect(notesStore.deviceReadFailed).toBe(false);
		expect(notesStore.notes.map((note) => note.title).sort()).toEqual([
			'Still on the device',
			'Written since'
		]);
		const held = await idb.getAllNotesMetadata(TEST_WORKSPACE);
		const written = held.find((note) => note.id === added.id)!;
		expect((await idb.hydrateNoteAttachments(TEST_WORKSPACE, written)).images?.[0].dataUrl).toBe(
			photo.dataUrl
		);
		notesStore.saving.forgetNotes();
	});
});
