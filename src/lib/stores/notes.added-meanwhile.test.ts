import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let thumbMade: (thumb: string) => void = () => undefined;
vi.mock('#lib/imageThumb.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/imageThumb.js')>();
	return {
		...actual,
		makeImageThumbDataUrl: vi.fn(() => new Promise<string>((resolve) => (thumbMade = resolve)))
	};
});

import * as idb from '#lib/db/idb.js';
import { makeImageThumbDataUrl } from '#lib/imageThumb.js';
import { notesStore } from './notes.svelte';
import { syncScheduler } from './syncScheduler';
import type { Note } from '#lib/types.js';
import { unlinkTestWorkspace } from '../../tests/syncing';
import { emptyWorkspace, seedTestKeyring, TEST_WORKSPACE } from '../../tests/workspace';

function note(id: string, updatedAt: number, photo: string): Note {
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
		updatedAt,
		reminder: null,
		labels: [],
		images: [{ id: photo, mime: 'image/png', dataUrl: '', createdAt: 1, contentHash: photo }]
	};
}

const ids = () => notesStore.notes.map((item) => item.id);

describe('a note added while earlier work on the list is still under way', () => {
	beforeEach(async () => {
		vi.mocked(makeImageThumbDataUrl).mockClear();
		unlinkTestWorkspace();
		await emptyWorkspace(TEST_WORKSPACE);
		notesStore.notes = [];
	});

	afterEach(() => {
		notesStore.saving.cancelScheduledMirror();
		localStorage.clear();
		seedTestKeyring();
		vi.restoreAllMocks();
		syncScheduler.reset();
		notesStore.notes = [];
	});

	it("fills a photo's note, not the one moved into its place", async () => {
		const photo = note('photo', 1, 'shot');
		notesStore.notes = [note('newer', 2, 'other'), photo];
		vi.spyOn(idb, 'hydrateNoteAttachments').mockImplementation(async (_pid, listing) => ({
			...listing,
			images: listing.images?.map((image) => ({ ...image, dataUrl: 'data:image/png;base64,AA' }))
		}));

		const filling = notesStore.ensureNoteAttachments(photo.id);
		await vi.waitFor(() => expect(makeImageThumbDataUrl).toHaveBeenCalled());
		const added = notesStore.createNote({ title: 'Added', labels: [], reminder: null });
		thumbMade('data:image/png;base64,thumb');
		await filling;

		expect(ids()).toEqual([added.id, 'newer', 'photo']);
		expect(notesStore.notes[1].images?.[0].dataUrl).toBe('');
		expect(notesStore.notes[2].images?.[0]).toMatchObject({
			dataUrl: 'data:image/png;base64,AA',
			thumbUrl: 'data:image/png;base64,thumb'
		});
	});

	it('fills a photo whose note a sync replaced while its preview was made', async () => {
		const photo = note('photo', 1, 'shot');
		notesStore.notes = [photo];
		vi.spyOn(idb, 'hydrateNoteAttachments').mockImplementation(async (_pid, listing) => ({
			...listing,
			images: listing.images?.map((image) => ({ ...image, dataUrl: 'data:image/png;base64,AA' }))
		}));

		const filling = notesStore.ensureNoteAttachments(photo.id);
		await vi.waitFor(() => expect(makeImageThumbDataUrl).toHaveBeenCalled());
		// A sync lands the same note as new objects.
		notesStore.notes = [{ ...photo, images: photo.images!.map((image) => ({ ...image })) }];
		thumbMade('data:image/png;base64,thumb');
		await filling;

		expect(notesStore.notes[0].images?.[0]).toMatchObject({
			dataUrl: 'data:image/png;base64,AA',
			thumbUrl: 'data:image/png;base64,thumb'
		});
	});

	it('leaves a photo replaced while its preview was made to its own bytes', async () => {
		const photo = note('photo', 1, 'shot');
		notesStore.notes = [photo];
		vi.spyOn(idb, 'hydrateNoteAttachments').mockImplementation(async (_pid, listing) => ({
			...listing,
			images: listing.images?.map((image) => ({ ...image, dataUrl: 'data:image/png;base64,AA' }))
		}));

		const filling = notesStore.ensureNoteAttachments(photo.id);
		await vi.waitFor(() => expect(makeImageThumbDataUrl).toHaveBeenCalled());
		notesStore.notes = [
			{ ...photo, images: [{ ...photo.images![0], contentHash: 'another crop' }] }
		];
		thumbMade('data:image/png;base64,thumb');
		await filling;

		expect(notesStore.notes[0].images?.[0]).toMatchObject({
			dataUrl: '',
			contentHash: 'another crop'
		});
		expect(notesStore.notes[0].images?.[0].thumbUrl).toBeUndefined();
	});

	it('gives a photo replaced while another was previewed no thumb of the old one', async () => {
		const shown = note('photo', 1, 'shot');
		const old = { ...note('photo', 1, 'crop').images![0], thumbUrl: 'data:image/png;base64,old' };
		notesStore.notes = [{ ...shown, images: [...shown.images!, old] }];
		vi.spyOn(idb, 'hydrateNoteAttachments').mockImplementation(async (_pid, listing) => ({
			...listing,
			images: listing.images?.map((image) =>
				image.id === 'shot' ? { ...image, dataUrl: 'data:image/png;base64,AA' } : image
			)
		}));

		const filling = notesStore.ensureNoteAttachments('photo');
		await vi.waitFor(() => expect(makeImageThumbDataUrl).toHaveBeenCalled());
		// Another device's crop of the second photo arrives, its bytes not here yet.
		const { thumbUrl: _thumb, ...recropped } = { ...old, contentHash: 'new crop' };
		notesStore.notes = [{ ...shown, images: [...shown.images!, recropped] }];
		thumbMade('data:image/png;base64,thumb');
		await filling;

		expect(notesStore.notes[0].images?.[1]).toEqual(recropped);
	});

	it('settles each note without a relay in its own place', async () => {
		await idb.putNote(TEST_WORKSPACE, note('first', 2, 'lost-1'));
		await idb.putNote(TEST_WORKSPACE, note('second', 1, 'lost-2'));
		const save = idb.mergeNote;
		let added: Note | undefined;
		vi.spyOn(idb, 'mergeNote').mockImplementation((...args) => {
			added ??= notesStore.createNote({ title: 'Added', labels: [], reminder: null });
			return save(...args);
		});
		notesStore.loaded = false;

		await notesStore.init();

		expect(ids()).toEqual([added!.id, 'first', 'second']);
		expect(notesStore.notes.slice(1).map((item) => item.images)).toEqual([[], []]);
	});
});
