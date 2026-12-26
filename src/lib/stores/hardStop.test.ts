/**
 * A change outlives the app being stopped before its save to the database landed,
 * whatever kind of record it is. Each test stops the app at that moment: the save
 * never finishes, the copies kept only for a quicker start are gone, and a fresh
 * start has to bring the change back and save it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as canvasLibrary from '#lib/canvasLibrary.js';
import { readCanvasLibrary } from '#lib/canvasLibrary.js';
import * as idb from '#lib/db/idb.js';
import { clearSyncOutbox, getSyncOutboxKeys, setSyncState } from '#lib/db/idb.js';
import { createCanvasAttachment, decodeCanvasAttachment } from '#lib/canvasAttachment.js';
import * as canvasFile from '#lib/excalidrawFile.js';
import * as noteImages from '#lib/noteImages.js';
import {
	attachmentIdOf,
	isAwaitingAttachment,
	keepDrawing,
	keepFiles
} from '#lib/unfinishedAttachments.js';
import type { Note, NoteImage } from '#lib/types.js';
import { photoMarker } from '#lib/photoMarker.js';
import { sha256 } from '#lib/syncHash.js';
import { normalizeBoard, type KanbanBoard } from '#lib/kanban.js';
import {
	dropNotesMirror,
	LABELS_MIRROR_KEY,
	pendingLabels,
	pendingNoteDeletes
} from '#lib/noteStorage.js';
import * as syncTombstones from '#lib/syncTombstones.js';
import { BOARDS_IDB, loadBoardsFromDevice, readStoredTombstones } from '#lib/syncTombstones.js';
import { CanvasLibraryStore } from './canvasLibrary';
import { KanbanStore } from './kanban.svelte';
import { notesStore } from './notes.svelte';
import { syncStore } from './sync.svelte';
import { linkTestWorkspace, unlinkTestWorkspace } from '../../tests/syncing';
import { emptyWorkspace, TEST_WORKSPACE } from '../../tests/workspace';

/** A save the app is stopped before the end of. */
const neverLands = () => new Promise<never>(() => undefined);

/** The entries a journal still holds for a workspace: `journal` is its name and the workspace. */
function journalKeys(journal: string): string[] {
	return Object.keys(localStorage).filter((key) => key.startsWith(`${journal}:`));
}

/** Only what was written for a restart is left: the copies for a quicker start are not. */
function dropFastStartCopies(): void {
	for (const key of Object.keys(localStorage)) {
		if (key.startsWith('scrapscache-kanban-') || key.startsWith(LABELS_MIRROR_KEY))
			localStorage.removeItem(key);
	}
}

beforeEach(async () => {
	localStorage.clear();
	await emptyWorkspace(TEST_WORKSPACE);
	notesStore.notes = [];
	notesStore.labels = [];
	notesStore.deletedNoteIds = {};
	notesStore.deletedLabelIds = {};
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('a label', () => {
	it('comes back and is saved when the app stopped before its save landed', async () => {
		vi.spyOn(idb, 'saveLabel').mockImplementationOnce(neverLands);
		const label = notesStore.createLabel('Kept through a stop')!;
		dropFastStartCopies();
		vi.mocked(idb.saveLabel).mockRestore();

		await notesStore.reloadForProfile();

		expect(notesStore.labels.map(({ name }) => name)).toEqual(['Kept through a stop']);
		await vi.waitFor(async () =>
			expect((await idb.getAllLabels(TEST_WORKSPACE)).map(({ id }) => id)).toEqual([label.id])
		);
		expect(await getSyncOutboxKeys(TEST_WORKSPACE)).toContain(`label:${label.id}`);
		await vi.waitFor(() => expect(pendingLabels.read(TEST_WORKSPACE)).toEqual({}));
	});

	it('stays deleted when the app stopped before its delete landed', async () => {
		const label = notesStore.createLabel('Deleted before a stop')!;
		await vi.waitFor(async () =>
			expect((await idb.getAllLabels(TEST_WORKSPACE)).map(({ id }) => id)).toEqual([label.id])
		);
		vi.spyOn(syncTombstones, 'deleteLabelWithTombstone').mockImplementationOnce(neverLands);
		notesStore.removeLabel(label.id);
		dropFastStartCopies();
		vi.mocked(syncTombstones.deleteLabelWithTombstone).mockRestore();

		await notesStore.reloadForProfile();

		expect(notesStore.labels).toEqual([]);
		await vi.waitFor(async () => expect(await idb.getAllLabels(TEST_WORKSPACE)).toEqual([]));
		expect((await readStoredTombstones(TEST_WORKSPACE)).labels).toHaveProperty(label.id);
		expect(await getSyncOutboxKeys(TEST_WORKSPACE)).toContain(`label-tombstone:${label.id}`);
		await vi.waitFor(() => expect(pendingLabels.read(TEST_WORKSPACE)).toEqual({}));
	});
});

describe('a note deleted for good', () => {
	const trashed = async (title: string) => {
		const note = notesStore.createNote({ title });
		notesStore.trashNote(note.id);
		await idb.waitForDeviceWrites(TEST_WORKSPACE);
		return note;
	};

	it('stays deleted when the app stopped before its delete landed', async () => {
		const note = await trashed('Gone for good');
		vi.spyOn(syncTombstones, 'addTombstones').mockImplementation(neverLands);
		void notesStore.deleteNoteForever(note.id);
		await vi.waitFor(() => expect(syncTombstones.addTombstones).toHaveBeenCalled());
		vi.mocked(syncTombstones.addTombstones).mockRestore();

		await notesStore.reloadForProfile();

		expect(notesStore.notes.map(({ id }) => id)).not.toContain(note.id);
		await vi.waitFor(async () =>
			expect((await readStoredTombstones(TEST_WORKSPACE)).notes).toHaveProperty(note.id)
		);
		expect(await getSyncOutboxKeys(TEST_WORKSPACE)).toContain(`note-tombstone:${note.id}`);
		await vi.waitFor(async () =>
			expect((await idb.getAllNotesMetadata(TEST_WORKSPACE)).map(({ id }) => id)).not.toContain(
				note.id
			)
		);
		await vi.waitFor(() => expect(pendingNoteDeletes.read(TEST_WORKSPACE)).toEqual({}));
	});

	it('leaves nothing of itself on the device when the app stopped before its row went', async () => {
		const note = await trashed('Gone for good');
		const stored = (await idb.getAllNotesMetadata(TEST_WORKSPACE)).find(
			({ id }) => id === note.id
		)!;
		await syncTombstones.addTombstones(
			TEST_WORKSPACE,
			{ [note.id]: Date.now() },
			{ expected: new Map([[note.id, stored]]) }
		);
		expect((await idb.getAllNotesMetadata(TEST_WORKSPACE)).map(({ id }) => id)).toContain(note.id);

		await notesStore.reloadForProfile();

		expect(notesStore.notes.map(({ id }) => id)).not.toContain(note.id);
		await vi.waitFor(async () =>
			expect((await idb.getAllNotesMetadata(TEST_WORKSPACE)).map(({ id }) => id)).not.toContain(
				note.id
			)
		);
	});

	it('does not take the same note from a workspace opened while this one was loading', async () => {
		const other = 'other-workspace';
		await emptyWorkspace(other);
		const note = await trashed('In both');
		await idb.putNote(other, { ...note, trashed: false, trashedAt: null });
		await syncTombstones.addTombstones(TEST_WORKSPACE, { [note.id]: Date.now() });
		const home = syncStore.activeId;
		vi.spyOn(idb, 'getStoredAttachmentVersions').mockImplementationOnce(async () => {
			syncStore.activeId = other;
			return new Map();
		});
		const removed = vi.spyOn(idb, 'deleteNote');
		try {
			await notesStore.reloadForProfile();
			expect(syncStore.activeId).toBe(other);
			await Promise.all(removed.mock.results.map(({ value }) => value));
			expect((await idb.getAllNotesMetadata(other)).map(({ id }) => id)).toContain(note.id);
		} finally {
			syncStore.activeId = home;
		}
	});

	it('is kept when it was taken out of the trash before the next start', async () => {
		const note = await trashed('Restored after all');
		// A delete that a stop left in the journal.
		pendingNoteDeletes.add(TEST_WORKSPACE, { [note.id]: Date.now() });
		await new Promise((resolve) => setTimeout(resolve, 2));
		notesStore.restoreNote(note.id);
		await idb.waitForDeviceWrites(TEST_WORKSPACE);

		await notesStore.reloadForProfile();

		expect(notesStore.notes.map(({ id }) => id)).toContain(note.id);
		expect((await readStoredTombstones(TEST_WORKSPACE)).notes).not.toHaveProperty(note.id);
		await vi.waitFor(() => expect(pendingNoteDeletes.read(TEST_WORKSPACE)).toEqual({}));
	});

	it('takes its entry out of the journal when the delete could not be saved', async () => {
		const note = await trashed('Still here after a failed delete');
		vi.spyOn(syncTombstones, 'addTombstones').mockRejectedValueOnce(new Error('Storage full'));

		await expect(notesStore.deleteNoteForever(note.id)).rejects.toThrow('Storage full');

		// The note is still shown, so nothing may delete it behind the person's back later.
		expect(notesStore.notes.map(({ id }) => id)).toContain(note.id);
		expect(pendingNoteDeletes.read(TEST_WORKSPACE)).toEqual({});
	});
});

describe('a label change left in the journal', () => {
	it('does not go over a later rename the database already holds', async () => {
		const label = { id: 'renamed-elsewhere', name: 'Before', createdAt: 1, updatedAt: 10 };
		await idb.saveLabel(TEST_WORKSPACE, { ...label, name: 'Later, by a sync', updatedAt: 50 });
		pendingLabels.add(TEST_WORKSPACE, { [label.id]: { kind: 'put', value: label } });

		await notesStore.reloadForProfile();

		expect(notesStore.labels.map(({ name }) => name)).toEqual(['Later, by a sync']);
		await vi.waitFor(() => expect(pendingLabels.read(TEST_WORKSPACE)).toEqual({}));
		expect((await idb.getAllLabels(TEST_WORKSPACE)).map(({ name }) => name)).toEqual([
			'Later, by a sync'
		]);
	});

	it('does not write a label back that was deleted since the change was journaled', async () => {
		const label = {
			id: 'deleted-since',
			name: 'Renamed before a stop',
			createdAt: 1,
			updatedAt: 10
		};
		await syncTombstones.deleteLabelWithTombstone(TEST_WORKSPACE, label.id, 50);
		pendingLabels.add(TEST_WORKSPACE, { [label.id]: { kind: 'put', value: label } });

		await notesStore.reloadForProfile();
		await notesStore.waitForPendingProfileWrites();

		expect(notesStore.labels).toEqual([]);
		expect(await idb.getAllLabels(TEST_WORKSPACE)).toEqual([]);
		expect(await getSyncOutboxKeys(TEST_WORKSPACE)).not.toContain(`label:${label.id}`);
		expect(pendingLabels.read(TEST_WORKSPACE)).toEqual({});
	});

	it('leaves a newer change another window journaled while it is saved again', async () => {
		const older = { id: 'two-windows', name: 'Older', createdAt: 1, updatedAt: 10 };
		const newer = { ...older, name: 'Newer, from the other window', updatedAt: 20 };
		pendingLabels.add(TEST_WORKSPACE, { [older.id]: { kind: 'put', value: older } });
		const save = idb.saveLabel;
		vi.spyOn(idb, 'saveLabel').mockImplementationOnce(async (...args) => {
			// The other window changes the label again while this start is saving.
			pendingLabels.add(TEST_WORKSPACE, { [older.id]: { kind: 'put', value: newer } });
			return save(...args);
		});

		await notesStore.reloadForProfile();
		await vi.waitFor(async () =>
			expect((await idb.getAllLabels(TEST_WORKSPACE)).map(({ id }) => id)).toEqual([older.id])
		);
		await notesStore.waitForPendingProfileWrites();

		// Its save has not landed yet, so its entry is still there for a start to replay.
		expect(pendingLabels.read(TEST_WORKSPACE)).toEqual({
			[older.id]: { kind: 'put', value: newer }
		});
	});
});

describe('a board', () => {
	const pid = () => syncStore.activePid;
	const storedBoards = async () =>
		(await loadBoardsFromDevice<Array<{ id: string }>>(pid(), [])).map(({ id }) => id);

	it('comes back and is saved when the app stopped before its save landed', async () => {
		const store = new KanbanStore();
		await store.hydrateFromDevice(pid());
		vi.spyOn(syncTombstones, 'writeKanbanState').mockImplementation(neverLands);
		const board = store.createBoard('Kept through a stop');
		// The save has started, and the app is stopped before it ends.
		await vi.waitFor(() => expect(syncTombstones.writeKanbanState).toHaveBeenCalled());
		dropFastStartCopies();
		vi.mocked(syncTombstones.writeKanbanState).mockRestore();

		const restarted = new KanbanStore();
		await restarted.hydrateFromDevice(pid());

		expect(restarted.boards.map(({ name }) => name)).toContain('Kept through a stop');
		await restarted.waitForPendingWrites();
		expect(await storedBoards()).toContain(board.id);
		expect(await getSyncOutboxKeys(pid())).toContain(`board:${board.id}`);
		await vi.waitFor(() => expect(journalKeys(`scrapscache-boards-pending:${pid()}`)).toEqual([]));
	});

	it('stays deleted when the app stopped before its delete landed', async () => {
		const store = new KanbanStore();
		await store.hydrateFromDevice(pid());
		const board = store.createBoard('Deleted before a stop');
		await store.waitForPendingWrites();
		expect(await storedBoards()).toContain(board.id);
		vi.spyOn(syncTombstones, 'writeKanbanState').mockImplementation(neverLands);
		store.deleteBoard(board.id);
		// The save has started, and the app is stopped before it ends.
		await vi.waitFor(() => expect(syncTombstones.writeKanbanState).toHaveBeenCalled());
		dropFastStartCopies();
		vi.mocked(syncTombstones.writeKanbanState).mockRestore();

		const restarted = new KanbanStore();
		await restarted.hydrateFromDevice(pid(), (await readStoredTombstones(pid())).boards);

		expect(restarted.boards.map(({ id }) => id)).not.toContain(board.id);
		await restarted.waitForPendingWrites();
		expect(await storedBoards()).not.toContain(board.id);
		expect((await readStoredTombstones(pid())).boards).toHaveProperty(board.id);
		expect(await getSyncOutboxKeys(pid())).toContain(`board-tombstone:${board.id}`);
	});

	it('stays deleted when the copies for a quicker start are still there, as after a real stop', async () => {
		const store = new KanbanStore();
		await store.hydrateFromDevice(pid());
		const board = store.createBoard('Deleted, mirror kept');
		await store.waitForPendingWrites();
		vi.spyOn(syncTombstones, 'writeKanbanState').mockImplementation(neverLands);
		store.deleteBoard(board.id);
		await vi.waitFor(() => expect(syncTombstones.writeKanbanState).toHaveBeenCalled());
		vi.mocked(syncTombstones.writeKanbanState).mockRestore();

		const restarted = new KanbanStore();
		await restarted.hydrateFromDevice(pid(), (await readStoredTombstones(pid())).boards);
		await restarted.waitForPendingWrites();

		// The database has the delete and owes it to the relay, not only the mirror.
		expect(await storedBoards()).not.toContain(board.id);
		expect((await readStoredTombstones(pid())).boards).toHaveProperty(board.id);
		expect(await getSyncOutboxKeys(pid())).toContain(`board-tombstone:${board.id}`);
	});

	it('keeps a rename left in the journal when a sync saved a later change to another part', async () => {
		const store = new KanbanStore();
		await store.hydrateFromDevice(pid());
		const board = store.createBoard('Before');
		await store.waitForPendingWrites();

		// The window renames the board and is stopped before the save lands.
		vi.spyOn(syncTombstones, 'writeKanbanState').mockImplementation(neverLands);
		store.renameBoard(board.id, 'Renamed before a stop');
		await vi.waitFor(() => expect(syncTombstones.writeKanbanState).toHaveBeenCalled());
		vi.mocked(syncTombstones.writeKanbanState).mockRestore();
		// Afterwards a sync saves what another device changed in a different part of it.
		const later = Date.now() + 60_000;
		const stored = await loadBoardsFromDevice<KanbanBoard[]>(pid(), []);
		await setSyncState(
			pid(),
			BOARDS_IDB,
			stored.map((candidate) =>
				candidate.id === board.id
					? {
							...candidate,
							noteFilter: { action: 'remove', labelIds: ['later-label'] },
							// As a merged board has them: a time for every part, so only the
							// filter is later than what this device wrote.
							fieldTimes: {
								name: candidate.updatedAt,
								backlogFilter: candidate.updatedAt,
								columns: candidate.updatedAt,
								...candidate.fieldTimes,
								noteFilter: later
							},
							updatedAt: later
						}
					: candidate
			)
		);
		await clearSyncOutbox(pid(), await getSyncOutboxKeys(pid()));
		dropFastStartCopies();

		const restarted = new KanbanStore();
		await restarted.hydrateFromDevice(pid());
		await restarted.waitForPendingWrites();

		const saved = (await loadBoardsFromDevice<unknown[]>(pid(), []))
			.map(normalizeBoard)
			.find((candidate) => candidate?.id === board.id);
		expect(saved?.name).toBe('Renamed before a stop');
		expect(saved?.noteFilter).toEqual({ action: 'remove', labelIds: ['later-label'] });
		expect(await getSyncOutboxKeys(pid())).toContain(`board:${board.id}`);
		await vi.waitFor(() => expect(journalKeys(`scrapscache-boards-pending:${pid()}`)).toEqual([]));
	});

	it("never saves a failed save's retry into a workspace whose boards the store does not hold", async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const here = pid();
		const other = 'hard-stop-other-workspace';
		const names = async (workspace: string) =>
			(await loadBoardsFromDevice<Array<{ name: string }>>(workspace, [])).map(({ name }) => name);
		const store = new KanbanStore();
		await store.hydrateFromDevice(here);
		vi.spyOn(syncTombstones, 'writeKanbanState').mockRejectedValueOnce(new Error('Storage full'));
		store.createBoard('Owed here');
		await store.waitForPendingWrites();
		try {
			// The window moves to another workspace and its boards are loaded...
			syncStore.activeId = other;
			await store.hydrateFromDevice(other);
			store.createBoard('Only in the other workspace');
			await store.waitForPendingWrites();
			// ...and starts back: until that load ends the store holds the other one's boards.
			syncStore.activeId = here;
			await vi.advanceTimersByTimeAsync(2_000);
			await store.waitForPendingWrites();

			expect(await names(here)).not.toContain('Only in the other workspace');

			// The load replays what the failed save left in the journal.
			await store.hydrateFromDevice(here);
			await store.waitForPendingWrites();
			expect(await names(here)).toContain('Owed here');
			expect(await names(here)).not.toContain('Only in the other workspace');
		} finally {
			syncStore.activeId = here;
		}
	});

	it('is saved on a later try when its save failed, with its upload mark', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const store = new KanbanStore();
		await store.hydrateFromDevice(pid());
		vi.spyOn(syncTombstones, 'writeKanbanState').mockRejectedValueOnce(new Error('Storage full'));
		const board = store.createBoard('Saved on a second try');
		await store.waitForPendingWrites();
		expect(await storedBoards()).not.toContain(board.id);

		await vi.advanceTimersByTimeAsync(1_500);

		await vi.waitFor(async () => expect(await storedBoards()).toContain(board.id));
		expect(await getSyncOutboxKeys(pid())).toContain(`board:${board.id}`);
	});
});

describe('a canvas library item', () => {
	const item = (id: string) => ({
		id,
		status: 'unpublished',
		created: 1,
		elements: [{ id: `${id}-shape` }]
	});

	it('comes back and is saved when the app stopped before its save landed', async () => {
		const store = new CanvasLibraryStore();
		await store.hydrate('library-stopped');
		vi.spyOn(canvasLibrary, 'mergeStoredCanvasLibrary').mockImplementation(neverLands);
		store.applyEditorChange([], [item('star')]);
		// The save has started, and the app is stopped before it ends.
		await vi.waitFor(() => expect(canvasLibrary.mergeStoredCanvasLibrary).toHaveBeenCalled());
		vi.mocked(canvasLibrary.mergeStoredCanvasLibrary).mockRestore();

		const restarted = new CanvasLibraryStore();
		await restarted.hydrate('library-stopped');

		expect(restarted.items().map(({ id }) => id)).toEqual(['star']);
		await restarted.waitForPendingWrites();
		expect((await readCanvasLibrary('library-stopped')).entries.map(({ id }) => id)).toEqual([
			'star'
		]);
		expect(await getSyncOutboxKeys('library-stopped')).toContain('library-item:star');
		expect(journalKeys('scrapscache-library-pending:library-stopped')).toEqual([]);
	});

	it('stays removed when the app stopped before its removal landed', async () => {
		const store = new CanvasLibraryStore();
		await store.hydrate('library-removed');
		store.applyEditorChange([], [item('star')]);
		await store.waitForPendingWrites();
		vi.spyOn(canvasLibrary, 'mergeStoredCanvasLibrary').mockImplementation(neverLands);
		store.applyEditorChange([item('star')], []);
		// The save has started, and the app is stopped before it ends.
		await vi.waitFor(() => expect(canvasLibrary.mergeStoredCanvasLibrary).toHaveBeenCalled());
		vi.mocked(canvasLibrary.mergeStoredCanvasLibrary).mockRestore();

		const restarted = new CanvasLibraryStore();
		await restarted.hydrate('library-removed');

		expect(restarted.items()).toEqual([]);
		await restarted.waitForPendingWrites();
		const stored = await readCanvasLibrary('library-removed');
		expect(stored.entries).toEqual([]);
		expect(stored.tombstones).toHaveProperty('star');
		expect(await getSyncOutboxKeys('library-removed')).toContain('library-item-tombstone:star');
	});

	it('is saved on a later try when its save failed', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const store = new CanvasLibraryStore();
		await store.hydrate('library-retried');
		vi.spyOn(canvasLibrary, 'mergeStoredCanvasLibrary').mockRejectedValueOnce(
			new Error('Storage full')
		);
		store.applyEditorChange([], [item('star')]);
		await store.waitForPendingWrites();
		expect((await readCanvasLibrary('library-retried')).entries).toEqual([]);

		await vi.advanceTimersByTimeAsync(1_500);

		await vi.waitFor(async () =>
			expect((await readCanvasLibrary('library-retried')).entries.map(({ id }) => id)).toEqual([
				'star'
			])
		);
		expect(await getSyncOutboxKeys('library-retried')).toContain('library-item:star');
	});
});

describe('an attachment on its way into a note', () => {
	const KEPT = 'unfinished-attachment:';
	const png = 'data:image/png;base64,iVBORw0KGgo=';

	/** The window that was at work is gone: what it held has an owner nobody hears from. */
	async function stopTheApp() {
		await vi.waitFor(async () =>
			expect(await idb.getSyncStateEntries(TEST_WORKSPACE, KEPT)).not.toEqual([])
		);
		for (const [key, item] of await idb.getSyncStateEntries<object>(TEST_WORKSPACE, KEPT))
			await setSyncState(TEST_WORKSPACE, key, { ...item, owner: 'gone' });
	}
	const stored = async (id: string) =>
		(await idb.getAllNotesMetadata(TEST_WORKSPACE)).find((note) => note.id === id)?.images ?? [];
	const kept = () => idb.getSyncStateEntries(TEST_WORKSPACE, KEPT);

	it('goes in at the next start, in the order it was picked', async () => {
		const note = notesStore.createNote({ title: 'Trip' });
		keepFiles(
			TEST_WORKSPACE,
			note.id,
			[new File(['one'], 'one.txt'), new File(['two'], 'two.txt')],
			'hd'
		);
		await vi.waitFor(async () =>
			expect(await idb.getSyncStateEntries(TEST_WORKSPACE, KEPT)).toHaveLength(2)
		);
		await stopTheApp();

		await notesStore.reloadForProfile();

		await vi.waitFor(async () =>
			expect((await stored(note.id)).map(({ name }) => name)).toEqual(['one.txt', 'two.txt'])
		);
		await vi.waitFor(async () =>
			expect(await idb.getSyncStateEntries(TEST_WORKSPACE, KEPT)).toEqual([])
		);
	});

	it('is a drawing beside the canvas it was made on, in a note that was empty but for it', async () => {
		vi.spyOn(canvasFile, 'canvasFromScene').mockImplementation((scene, name) =>
			createCanvasAttachment(scene, png, { name } as NoteImage)
		);
		const note = notesStore.createNote({});
		localStorage.setItem('scrapscache-composer-draft', note.id);
		await keepDrawing(TEST_WORKSPACE, note.id, 'Canvas').save({
			elements: [{ id: 'a', type: 'rectangle', x: 0, y: 0, width: 5, height: 5 }],
			appState: {}
		});
		await stopTheApp();

		await notesStore.reloadForProfile();

		await vi.waitFor(async () =>
			expect((await stored(note.id)).map(({ name }) => name)).toEqual(['Canvas'])
		);
	});

	it('is left alone while the window at work on it lives', async () => {
		const note = notesStore.createNote({ title: 'Trip' });
		const { release } = keepFiles(TEST_WORKSPACE, note.id, [new File(['one'], 'one.txt')], 'hd');
		await vi.waitFor(async () =>
			expect(await idb.getSyncStateEntries(TEST_WORKSPACE, KEPT)).toHaveLength(1)
		);
		await notesStore.reloadForProfile();
		await notesStore.waitForPendingProfileWrites();
		expect(await stored(note.id)).toEqual([]);
		await release();
		expect(await idb.getSyncStateEntries(TEST_WORKSPACE, KEPT)).toEqual([]);
	});

	it('is tried again at the next start when it failed while the page was going away', async () => {
		const note = notesStore.createNote({ title: 'Trip' });
		const files = [new File(['one'], 'one.txt'), new File(['two'], 'two.txt')];
		await keepFiles(TEST_WORKSPACE, note.id, files, 'hd').release([files[1]]);
		await stopTheApp();
		await notesStore.reloadForProfile();
		await vi.waitFor(async () =>
			expect((await stored(note.id)).map(({ name }) => name)).toEqual(['two.txt'])
		);
	});

	it('is left to the window already finishing it, and an empty note waits for it', async () => {
		const note = notesStore.createNote({});
		localStorage.setItem('scrapscache-composer-draft', note.id);
		keepFiles(TEST_WORKSPACE, note.id, [new File(['one'], 'one.txt')], 'hd');
		await stopTheApp();
		const request = async (name: string, _options: unknown, work: (lock: unknown) => unknown) =>
			work(name.includes(':finish:') ? null : {});
		vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { locks: { request } }));
		await notesStore.reloadForProfile();
		await notesStore.waitForPendingProfileWrites();
		vi.unstubAllGlobals();

		expect(await idb.getSyncStateEntries(TEST_WORKSPACE, KEPT)).toMatchObject([
			[expect.any(String), { owner: 'gone' }]
		]);
		expect(await stored(note.id)).toEqual([]);
		expect(notesStore.notes.some(({ id }) => id === note.id)).toBe(true);
	});

	/** A start of the app, and what it left unfinished done as far as it goes. */
	async function start() {
		await stopTheApp();
		// The page is gone, and with it what it was waiting for.
		notesStore.saving.forgetNotes();
		Object.assign(notesStore, { finishing: Promise.resolve(), attachmentWork: new Set() });
		await notesStore.reloadForProfile();
	}

	it('is let go once it has stopped the app three times, with a note that was blank but for it', async () => {
		const note = notesStore.createNote({ title: 'Trip' });
		const blank = notesStore.createNote({});
		await notesStore.flushNote(blank.id);
		keepFiles(TEST_WORKSPACE, blank.id, [new File(['one'], 'one.txt')], 'hd');
		vi.spyOn(noteImages, 'fileToNoteImage').mockImplementation(neverLands);
		for (let time = 1; time <= 3; time++) {
			await start();
			await vi.waitFor(() => expect(noteImages.fileToNoteImage).toHaveBeenCalledTimes(time));
			expect(await kept()).toHaveLength(1);
		}
		await start();
		await vi.waitFor(async () => expect(await kept()).toEqual([]));
		await vi.waitFor(() => expect(notesStore.notes.map(({ id }) => id)).toEqual([note.id]));
		expect(noteImages.fileToNoteImage).toHaveBeenCalledTimes(3);
	});

	it('goes in with no room left to count its starts in', async () => {
		const note = notesStore.createNote({ title: 'Trip' });
		keepFiles(TEST_WORKSPACE, note.id, [new File(['one'], 'one.txt')], 'hd');
		await stopTheApp();
		const setItem = Storage.prototype.setItem;
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
			if (key.startsWith('scrapscache-converting:'))
				throw new DOMException('full', 'QuotaExceededError');
			setItem.call(this, key, value);
		});
		await notesStore.reloadForProfile();
		await vi.waitFor(async () =>
			expect((await stored(note.id)).map(({ name }) => name)).toEqual(['one.txt'])
		);
		await vi.waitFor(async () => expect(await kept()).toEqual([]));
		expect(isAwaitingAttachment(note.id)).toBe(false);
	});

	it('keeps the blank note it failed to get into, which has it at the next start', async () => {
		const note = notesStore.createNote({});
		await notesStore.flushNote(note.id);
		const files = [new File(['one'], 'one.txt')];
		await keepFiles(TEST_WORKSPACE, note.id, files, 'hd').release(files);

		// The bar or the sheet closes.
		await notesStore.discardIfEmpty(note.id);
		expect(notesStore.notes.map(({ id }) => id)).toEqual([note.id]);
		expect(await kept()).toHaveLength(1);

		await start();
		await vi.waitFor(async () =>
			expect((await stored(note.id)).map(({ name }) => name)).toEqual(['one.txt'])
		);
	});

	it('leaves no blank note behind when the device could not hold it either', async () => {
		const note = notesStore.createNote({});
		await notesStore.flushNote(note.id);
		vi.spyOn(idb, 'mergeWorkspaceState').mockRejectedValueOnce(
			new DOMException('Storage full', 'QuotaExceededError')
		);
		const files = [new File(['one'], 'one.txt')];
		await keepFiles(TEST_WORKSPACE, note.id, files, 'hd').release(files);

		await notesStore.discardIfEmpty(note.id);
		expect(notesStore.notes).toEqual([]);
	});

	it('goes when its note is gone', async () => {
		keepFiles(TEST_WORKSPACE, 'no-such-note', [new File(['two'], 'two.txt')], 'hd');
		await start();
		await vi.waitFor(async () => expect(await kept()).toEqual([]));
	});

	it.each(['cannot be saved', 'cannot be converted'])(
		'is not let go however many starts it %s at',
		async (trouble) => {
			const note = notesStore.createNote({});
			await notesStore.flushNote(note.id);
			await keepFiles(TEST_WORKSPACE, note.id, [new File(['one'], 'one.txt')], 'hd').saved;
			const save = idb.saveNote;
			if (trouble === 'cannot be saved')
				// A full disk refuses the photo's bytes, and still takes a small write.
				vi.spyOn(idb, 'saveNote').mockImplementation(async (...args) => {
					if (args[1].images?.some((image) => image.dataUrl))
						throw new DOMException('Storage full', 'QuotaExceededError');
					return save(...args);
				});
			else
				vi.spyOn(noteImages, 'fileToNoteImage').mockRejectedValue(new Error('Could not be loaded'));
			for (let time = 1; time <= 5; time++) {
				await start();
				await notesStore.waitForPendingProfileWrites();
				expect(await kept()).toHaveLength(1);
			}
			vi.restoreAllMocks();
			vi.spyOn(console, 'error').mockImplementation(() => undefined);

			await start();
			await vi.waitFor(async () =>
				expect((await stored(note.id)).map(({ name }) => name)).toEqual(['one.txt'])
			);
			await vi.waitFor(async () => expect(await kept()).toEqual([]));
		}
	);

	const oneFile = () => [new File(['one'], 'one.txt')];

	it('waits for a note the database could not hand over, and goes in once it can', async () => {
		const note = notesStore.createNote({ title: 'Trip' });
		keepFiles(TEST_WORKSPACE, note.id, oneFile(), 'hd');
		await stopTheApp();
		await notesStore.waitForPendingProfileWrites();
		// No copy for a quicker start lists the note either.
		notesStore.saving.cancelScheduledMirror();
		dropNotesMirror(TEST_WORKSPACE);
		vi.spyOn(idb, 'getAllNotesMetadata').mockRejectedValueOnce(new Error('Internal error'));

		await notesStore.reloadForProfile();
		await notesStore.waitForPendingProfileWrites();
		expect(notesStore.deviceReadFailed).toBe(true);
		expect(notesStore.notes.some(({ id }) => id === note.id)).toBe(false);
		expect(await kept()).toHaveLength(1);

		// A save in another window has this one read the database, without a new start.
		await (notesStore as unknown as { show(pid: string): Promise<void> }).show(TEST_WORKSPACE);
		expect(notesStore.deviceReadFailed).toBe(false);
		await vi.waitFor(async () =>
			expect((await stored(note.id)).map(({ name }) => name)).toEqual(['one.txt'])
		);
		await vi.waitFor(async () => expect(await kept()).toEqual([]));
	});

	it('waits for its note when that goes to the trash while it is converted', async () => {
		const note = notesStore.createNote({ title: 'Trip' });
		keepFiles(TEST_WORKSPACE, note.id, oneFile(), 'hd');
		await stopTheApp();
		vi.spyOn(noteImages, 'fileToNoteImage').mockImplementationOnce(async () => {
			notesStore.trashNote(note.id);
			return {
				id: 'one',
				mime: 'text/plain',
				dataUrl: 'data:text/plain;base64,b25l',
				createdAt: 1
			};
		});

		await notesStore.finishAbandonedAttachments();
		await notesStore.waitForPendingProfileWrites();
		expect(notesStore.notes.find(({ id }) => id === note.id)?.trashed).toBe(true);
		expect(await stored(note.id)).toEqual([]);
		expect(await kept()).toHaveLength(1);

		notesStore.restoreNote(note.id);
		await stopTheApp();
		await notesStore.reloadForProfile();
		await vi.waitFor(async () =>
			expect((await stored(note.id)).map(({ name }) => name)).toEqual(['one.txt'])
		);
	});

	it('leaves the database with a note deleted for good, and is not written after it', async () => {
		const note = notesStore.createNote({ title: 'Trip' });
		const other = notesStore.createNote({ title: 'Kept' });
		const files = oneFile();
		await keepFiles(TEST_WORKSPACE, note.id, files, 'hd').release(files);
		await keepFiles(TEST_WORKSPACE, other.id, files, 'hd').release(files);
		expect(await kept()).toHaveLength(2);
		notesStore.trashNote(note.id);
		await notesStore.deleteNoteForever(note.id);
		await notesStore.waitForPendingProfileWrites();
		expect(await kept()).toMatchObject([[expect.any(String), { noteId: other.id }]]);

		// A pick whose bytes were still being read when its note went.
		await keepFiles(TEST_WORKSPACE, note.id, files, 'hd').release(files);
		expect(await kept()).toHaveLength(1);

		// A rewrite that drops the note, or replaces the workspace whole, takes them too.
		const rewrite = { clear: false, notes: [], labels: [], dropNotes: [other.id] };
		await idb.rewriteWorkspace(TEST_WORKSPACE, [], [], () => rewrite);
		expect(await kept()).toEqual([]);
		const last = notesStore.createNote({ title: 'Last' });
		await keepFiles(TEST_WORKSPACE, last.id, files, 'hd').release(files);
		expect(await kept()).toHaveLength(1);
		await emptyWorkspace(TEST_WORKSPACE);
		expect(await kept()).toEqual([]);
	});

	/** The bytes the device holds of each attachment a note lists, by attachment. */
	const bytesOf = async (id: string) => {
		const row = (await idb.getAllNotesMetadata(TEST_WORKSPACE)).find((note) => note.id === id)!;
		const { images } = await idb.hydrateNoteAttachments(TEST_WORKSPACE, row);
		return Object.fromEntries((images ?? []).map((image) => [image.id, image.dataUrl]));
	};
	/** The save of a note, its photos' bytes with it, starts and the app is stopped before it ends. */
	async function stopBeforeBytesLand(change: () => void) {
		vi.spyOn(idb, 'saveNote').mockImplementation(neverLands);
		change();
		vi.mocked(idb.saveNote).mockRestore();
	}
	const restart = async () => {
		await notesStore.reloadForProfile();
		await notesStore.waitForPendingProfileWrites();
	};

	describe.each(['private', 'synced'])('in a %s workspace', (kind) => {
		beforeEach(() => {
			if (kind === 'synced') linkTestWorkspace();
			// Offline: no sync settles anything.
			vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
		});
		afterEach(() => {
			vi.unstubAllGlobals();
			unlinkTestWorkspace();
		});

		const bytes = `data:image/png;base64,${btoa('photo')}`;
		const converted = async (id = 'made'): Promise<NoteImage> => ({
			id,
			mime: 'image/png',
			dataUrl: bytes,
			name: 'beach.png',
			createdAt: 1,
			contentHash: await sha256(bytes)
		});
		/** A photo picked into a note, kept on the device and converted, and not in the note yet. */
		async function pick(note: Note) {
			vi.spyOn(noteImages, 'fileToNoteImage').mockImplementation(async () => converted());
			const kept = keepFiles(TEST_WORKSPACE, note.id, [new File(['p'], 'beach.png')], 'hd');
			await kept.saved;
			const [[key]] = await idb.getSyncStateEntries(TEST_WORKSPACE, KEPT);
			return converted(attachmentIdOf(key));
		}
		const place = (note: Note, photo: NoteImage) =>
			notesStore.updateNote(note.id, {
				images: [photo],
				body: `above\n${photoMarker(photo)}\nbelow`
			});
		const newNote = async () => {
			const note = notesStore.createNote({ title: 'Trip', body: 'above\nbelow' });
			await notesStore.flushNote(note.id);
			return note;
		};

		it('is there once when the app stopped before its note listed it', async () => {
			const note = await newNote();
			const photo = await pick(note);
			await stopTheApp();
			await restart();
			expect(await bytesOf(note.id)).toEqual({ [photo.id]: bytes });
			expect(await kept()).toEqual([]);
			await restart();
			expect(await bytesOf(note.id)).toEqual({ [photo.id]: bytes });
		});

		it('gets its bytes back, in its place, when the app stopped before they landed', async () => {
			const note = await newNote();
			const photo = await pick(note);
			await stopBeforeBytesLand(() => place(note, photo));
			await stopTheApp();
			await restart();
			expect(await bytesOf(note.id)).toEqual({ [photo.id]: bytes });
			expect(notesStore.notes.find(({ id }) => id === note.id)?.body).toBe(
				`above\n${photoMarker(photo)}\nbelow`
			);
			expect(await kept()).toEqual([]);
			expect(await getSyncOutboxKeys(TEST_WORKSPACE)).toContain(`attachment:${photo.id}`);
			await restart();
			expect(Object.keys(await bytesOf(note.id))).toEqual([photo.id]);
		});

		it('gets them back though it is converted to other bytes than the first time', async () => {
			const note = await newNote();
			const photo = { ...(await pick(note)), contentHash: 'as-converted-by-an-older-version' };
			await stopBeforeBytesLand(() => place(note, photo));
			await stopTheApp();
			await restart();
			expect(await bytesOf(note.id)).toEqual({ [photo.id]: bytes });
			expect(await kept()).toEqual([]);
		});

		it('gets them back when the start that was doing so is stopped too', async () => {
			const note = await newNote();
			const photo = await pick(note);
			await stopBeforeBytesLand(() => place(note, photo));
			await stopTheApp();
			// The listing is replayed into the database; the bytes' own save never ends.
			const save = idb.saveNote;
			vi.spyOn(idb, 'saveNote').mockImplementation((...args) =>
				args[1].images?.some((image) => image.dataUrl) ? neverLands() : save(...args)
			);
			await notesStore.reloadForProfile();
			await vi.waitFor(async () =>
				expect(vi.mocked(idb.saveNote).mock.calls.some(([, n]) => n.images?.[0]?.dataUrl)).toBe(
					true
				)
			);
			vi.mocked(idb.saveNote).mockRestore();
			expect(await kept()).toHaveLength(1);
			// The page is gone, and with it what it was waiting for.
			Object.assign(notesStore, { finishing: Promise.resolve(), attachmentWork: new Set() });
			await stopTheApp();

			await restart();
			expect(await bytesOf(note.id)).toEqual({ [photo.id]: bytes });
			expect(await kept()).toEqual([]);
		});

		it('is not added again when only its entry was left, whatever became of it since', async () => {
			const cropped = `data:image/png;base64,${btoa('crop')}`;
			for (const after of ['nothing', 'crop', 'removal']) {
				const note = await newNote();
				const photo = await pick(note);
				place(note, photo);
				await notesStore.flushNote(note.id);
				if (after === 'crop')
					await notesStore.flushNote(note.id, {
						images: [{ ...photo, dataUrl: cropped, contentHash: await sha256(cropped) }]
					});
				if (after === 'removal') await notesStore.removeAttachment(note.id, photo);
				await stopTheApp();
				await restart();
				expect(await bytesOf(note.id), after).toEqual(
					{
						nothing: { [photo.id]: bytes },
						crop: { [photo.id]: cropped },
						removal: {}
					}[after]
				);
				expect(await kept()).toEqual([]);
			}
		});

		describe('a drawing', () => {
			const scene = {
				elements: [{ id: 'a', type: 'rectangle', x: 0, y: 0, width: 5, height: 5 }],
				appState: {}
			};
			const otherPreview = 'data:image/png;base64,AA==';
			beforeEach(() => {
				// Its preview comes out different each time, and its hash with it.
				vi.spyOn(canvasFile, 'canvasFromScene').mockImplementation((given, name) =>
					createCanvasAttachment(given, otherPreview, { name } as NoteImage)
				);
			});

			it('is there once wherever the save on Done was stopped', async () => {
				for (const stopped of ['before', 'listed', 'stored']) {
					const note = await newNote();
					const saved = await createCanvasAttachment(scene, png);
					await keepDrawing(TEST_WORKSPACE, note.id, 'Canvas').save(scene, saved.contentHash);
					const add = () => notesStore.updateNote(note.id, { images: [saved] });
					if (stopped === 'listed') await stopBeforeBytesLand(add);
					if (stopped === 'stored') {
						add();
						await notesStore.flushNote(note.id);
					}
					await stopTheApp();
					await restart();
					const held = Object.values(await bytesOf(note.id));
					expect(held, stopped).toHaveLength(1);
					expect(held[0], stopped).toContain('base64,');
					expect(await kept()).toEqual([]);
				}
			});

			it('is not lost when it was edited and the save on Done was stopped', async () => {
				const original = await createCanvasAttachment(
					{ ...scene, elements: [{ ...scene.elements[0], id: 'original' }] },
					png
				);
				// On one device the preview usually comes out the same, and the hash with it.
				for (const preview of [png, otherPreview]) {
					vi.mocked(canvasFile.canvasFromScene).mockImplementation((given, name) =>
						createCanvasAttachment(given, preview, { name } as NoteImage)
					);
					const note = await newNote();
					await notesStore.flushNote(note.id, { images: [original] });
					const edited = await createCanvasAttachment(scene, png, original);
					const drawing = keepDrawing(TEST_WORKSPACE, note.id, 'Canvas (edited copy)');
					await drawing.save(scene, edited.contentHash);
					await stopBeforeBytesLand(() => notesStore.updateNote(note.id, { images: [edited] }));
					await stopTheApp();
					await restart();
					const drawn = await Promise.all(
						Object.values(await bytesOf(note.id))
							.filter(Boolean)
							.map(async (dataUrl) => {
								const { elements } = await decodeCanvasAttachment({ ...edited, dataUrl });
								return elements[0].id;
							})
					);
					expect(drawn).toContain('a');
					expect(await kept()).toEqual([]);
				}
			});

			it('drawn on after a save that failed comes back beside what was saved', async () => {
				const note = await newNote();
				const saved = await createCanvasAttachment(scene, png);
				const drawing = keepDrawing(TEST_WORKSPACE, note.id, 'Canvas');
				await drawing.save(scene, saved.contentHash);
				await notesStore.flushNote(note.id, { images: [saved] });
				await drawing.save({ ...scene, elements: [{ ...scene.elements[0], id: 'later' }] });
				await stopTheApp();
				await restart();
				expect(Object.keys(await bytesOf(note.id))).toHaveLength(2);
			});
		});
	});
});
