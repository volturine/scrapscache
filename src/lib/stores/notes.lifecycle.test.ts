import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as idb from '#lib/db/idb.js';
import { syncClock } from '#lib/editContext.js';
import { applyNoteEdit, createEditContext, mergeTwoNotes } from '#lib/model/index.js';
import { readStoredTombstones } from '#lib/syncTombstones.js';
import { emptyWorkspace, seedTestKeyring, TEST_WORKSPACE } from '../../tests/workspace';
import { actionUndo } from './actionUndo.svelte.js';
import { notesStore } from './notes.svelte.js';
import { syncStore } from './sync.svelte.js';
import { syncScheduler } from './syncScheduler.js';
import { kanbanStore } from './kanban.svelte.js';

beforeEach(async () => {
	localStorage.clear();
	seedTestKeyring();
	syncStore.activateLocalWorkspace(TEST_WORKSPACE);
	await emptyWorkspace(TEST_WORKSPACE);
	notesStore.notes = [];
	notesStore.labels = [];
	notesStore.deletedNoteIds = {};
	notesStore.deletedLabelIds = {};
	notesStore.loaded = true;
});

afterEach(async () => {
	await notesStore.waitForPendingProfileWrites();
	notesStore.saving.cancelScheduledMirror();
	await syncScheduler.reset();
	actionUndo.clear();
	vi.restoreAllMocks();
});

describe('editing a note while the workspace changes', () => {
	it('authors the draft on its own base and keeps the incoming insertion and title', async () => {
		const base = notesStore.createNote({ body: 'Milk' });
		const remote = applyNoteEdit(
			base,
			{ body: 'Bread\nMilk', title: 'List' },
			createEditContext(() => base.updatedAt + 1)
		);
		notesStore.notes = [remote];
		notesStore.updateNote(base.id, { body: 'Milk and eggs' }, base);
		const merged = notesStore.notes[0];
		expect(merged).toMatchObject({ title: 'List', body: 'Bread\nMilk and eggs' });
		expect(mergeTwoNotes(remote, merged).body).toBe(merged.body);
		await notesStore.waitForPendingProfileWrites();
		expect((await idb.getAllNotesMetadata(TEST_WORKSPACE))[0].body).toBe(merged.body);
	});

	it('does not turn a draft undone back to its base into a remote deletion', () => {
		const base = notesStore.createNote({ body: 'Milk' });
		const remote = applyNoteEdit(base, { body: 'Bread\nMilk' }, createEditContext(Date.now));
		notesStore.notes = [remote];
		notesStore.updateNote(base.id, { body: base.body }, base);
		expect(notesStore.notes[0].body).toBe(remote.body);
	});

	it('keeps a note created after the boot read, without seeding over it', async () => {
		vi.spyOn(kanbanStore, 'hydrateFromDevice').mockImplementationOnce(async () => {
			notesStore.createNote({ title: 'Written during boot' });
		});
		await notesStore.init();
		expect(notesStore.notes.map((note) => note.title)).toEqual(['Written during boot']);
	});

	it('keeps labels made, renamed and deleted after the boot read', async () => {
		const renamed = notesStore.createLabel('Old name')!;
		const deleted = notesStore.createLabel('Deleted')!;
		await notesStore.waitForPendingProfileWrites();
		vi.spyOn(kanbanStore, 'hydrateFromDevice').mockImplementationOnce(async () => {
			notesStore.createLabel('Made');
			notesStore.renameLabel(renamed.id, 'New name');
			notesStore.removeLabel(deleted.id);
		});
		await notesStore.init();
		expect(notesStore.labels.map((label) => label.name)).toEqual(['Made', 'New name']);
		expect(notesStore.deletedLabelIds[deleted.id]).toBeGreaterThan(0);
	});

	it('greets a new device that made a label before its first load was done', async () => {
		localStorage.removeItem('scrapscache-seeded');
		vi.spyOn(kanbanStore, 'hydrateFromDevice').mockImplementationOnce(async () => {
			notesStore.createLabel('To-Do');
		});
		await notesStore.init();
		expect(notesStore.notes.length).toBeGreaterThan(0);
		expect(notesStore.labels.map((label) => label.name)).toEqual(['To-Do']);
	});

	it('counts as loaded only once every load under way has ended', async () => {
		let release: () => void = () => undefined;
		vi.spyOn(syncStore, 'ensureProfilesLoaded')
			.mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
			.mockResolvedValue(undefined);
		const earlier = notesStore.init();
		await notesStore.init();
		expect(notesStore.loading).toBe(true);
		const { boot } = notesStore as unknown as { boot: Promise<void> };
		const ended = vi.fn();
		void boot.then(ended);
		await new Promise((done) => setTimeout(done));
		// Settled by now, whenLoaded would ask it again and again without ever letting go.
		expect(ended).not.toHaveBeenCalled();
		release();
		await notesStore.whenLoaded();
		expect(notesStore.loading).toBe(false);
		await earlier;
	});

	it('does not trash a newly tagged note when redoing label deletion', () => {
		const label = notesStore.createLabel('Work')!;
		const first = notesStore.createNote({ title: 'First', labels: [label.id] });
		notesStore.removeLabel(label.id, { deleteNotes: true });
		actionUndo.undo();
		const second = notesStore.createNote({ title: 'Second', labels: [notesStore.labels[0].id] });
		actionUndo.redo();
		expect(notesStore.notes.find((n) => n.id === second.id)?.trashed).toBe(false);
		expect(notesStore.notes.find((n) => n.id === first.id)?.trashed).toBe(true);
	});

	it('puts the opening text in Trash after clearing and restores it through ordinary Undo', () => {
		const original = notesStore.createNote({ title: 'Title', body: 'Full text', pinned: true });
		notesStore.updateNote(original.id, { title: '', body: '' });
		notesStore.trashIfCleared(original.id, original);
		expect(notesStore.notes[0]).toMatchObject({ title: 'Title', body: 'Full text', trashed: true });
		expect(actionUndo.bar).toBe('Moved to trash');
		actionUndo.undo();
		expect(notesStore.notes[0]).toMatchObject({
			title: 'Title',
			body: 'Full text',
			trashed: false,
			pinned: true
		});
	});

	it('leaves content that arrived while an empty note was closing alone', () => {
		const original = notesStore.createNote({ title: 'Title' });
		notesStore.updateNote(original.id, { title: '', body: 'Added while closing' });
		notesStore.trashIfCleared(original.id, original);
		expect(notesStore.notes[0]).toMatchObject({ body: 'Added while closing', trashed: false });
	});

	it('lets the local move to Trash land before testing the revision for permanent deletion', async () => {
		const original = notesStore.createNote({ title: 'Write first' });
		await notesStore.waitForPendingProfileWrites();
		notesStore.trashNote(original.id);
		await notesStore.deleteNoteForever(original.id);
		expect(notesStore.notes).toHaveLength(0);
		expect((await readStoredTombstones(TEST_WORKSPACE)).notes[original.id]).toBeTruthy();
	});

	it('keeps an older note in place after pinning and changing its colour across reload', async () => {
		const clock = vi.spyOn(syncClock, 'now').mockReturnValue(10);
		const old = notesStore.createNote({ title: 'Old' });
		clock.mockReturnValue(20);
		const recent = notesStore.createNote({ title: 'New' });
		clock.mockReturnValue(30);
		notesStore.togglePin(old.id);
		notesStore.togglePin(old.id);
		notesStore.setColor(old.id, 'yellow');
		await notesStore.waitForPendingProfileWrites();
		await notesStore.reloadForProfile();
		expect(notesStore.notes.map((n) => n.id)).toEqual([recent.id, old.id]);
	});

	it('emptying stale Trash deletes only the records still at their selected revisions', async () => {
		const keep = notesStore.createNote({ title: 'Restored elsewhere' });
		const changed = notesStore.createNote({ title: 'Edited elsewhere' });
		const remove = notesStore.createNote({ title: 'Still in trash' });
		notesStore.trashNotes([keep.id, changed.id, remove.id]);
		await notesStore.waitForPendingProfileWrites();
		for (const note of notesStore.notes) {
			if (note.id === remove.id) continue;
			const patch =
				note.id === keep.id ? { trashed: false, trashedAt: null } : { body: 'New text' };
			await idb.putNote(TEST_WORKSPACE, applyNoteEdit(note, patch, createEditContext(Date.now)));
		}
		notesStore.emptyTrash();
		await vi.waitFor(() => expect(notesStore.deletedNoteIds[remove.id]).toBeTruthy());
		await notesStore.waitForPendingProfileWrites();
		const deleted = (await readStoredTombstones(TEST_WORKSPACE)).notes;
		expect(Object.keys(deleted)).toEqual([remove.id]);
		const rows = await idb.getAllNotesMetadata(TEST_WORKSPACE);
		expect(rows.find((n) => n.id === keep.id)?.trashed).toBe(false);
		expect(rows.find((n) => n.id === changed.id)?.body).toBe('New text');
		expect(await idb.getSyncOutboxKeys(TEST_WORKSPACE)).not.toContain(`note-tombstone:${keep.id}`);
	});

	it('appends converted attachments and photo markers to a closed note in its workspace', async () => {
		const target = notesStore.createNote({ title: 'Photos', body: 'Existing line' });
		const photo = {
			id: 'photo-1',
			mime: 'image/webp',
			dataUrl: 'data:image/webp;base64,YWJj',
			thumbUrl: 'data:image/webp;base64,YWJj',
			name: 'sunset.webp',
			createdAt: 1,
			contentHash: 'hash-1',
			byteSize: 3
		};
		const doc = {
			id: 'file-1',
			mime: 'text/plain',
			dataUrl: 'data:text/plain;base64,YWJj',
			name: 'notes.txt',
			createdAt: 2,
			contentHash: 'hash-2',
			byteSize: 3
		};
		await notesStore.appendAttachments('other-workspace', target.id, [photo]);
		expect(notesStore.notes[0].images).toHaveLength(0);

		await notesStore.appendAttachments(TEST_WORKSPACE, target.id, [photo, doc]);
		expect(notesStore.notes[0].images?.map((a) => a.id)).toEqual(['photo-1', 'file-1']);
		expect(notesStore.notes[0].body).toBe('Existing line\n![sunset.webp](photo:photo-1)\n');

		// Duplicate hash is ignored.
		await notesStore.appendAttachments(TEST_WORKSPACE, target.id, [{ ...photo, id: 'photo-dup' }]);
		expect(notesStore.notes[0].images?.map((a) => a.id)).toEqual(['photo-1', 'file-1']);
		const [stored] = await idb.getAllNotesMetadata(TEST_WORKSPACE);
		expect(stored.body).toBe('Existing line\n![sunset.webp](photo:photo-1)\n');
		const saved = await idb.hydrateNoteAttachments(TEST_WORKSPACE, stored);
		expect(saved.images?.map((image) => image.dataUrl)).toEqual([photo.dataUrl, doc.dataUrl]);
	});
});

it('reports a failed refresh after a stale permanent delete was refused', async () => {
	const keep = notesStore.createNote({ title: 'Restored elsewhere' });
	notesStore.trashNote(keep.id);
	await notesStore.waitForPendingProfileWrites();
	await idb.putNote(TEST_WORKSPACE, keep);
	const failure = new Error('Refresh failed');
	vi.spyOn(
		notesStore as unknown as { show(pid: string): Promise<void> },
		'show'
	).mockRejectedValueOnce(failure);
	const reported = vi.spyOn(notesStore, 'recordPersistenceError').mockImplementation(() => {});
	await notesStore.deleteNoteForever(keep.id);
	expect(reported).toHaveBeenCalledWith('Could not refresh notes after deleting', failure);
	expect((await readStoredTombstones(TEST_WORKSPACE)).notes[keep.id]).toBeUndefined();
});
