import { describe, expect, it } from 'vitest';
import { createKanbanBoard, normalizeBoard } from '#lib/kanban.js';
import { getSyncOutboxKeys, releaseProfile, resumeProfile, setSyncState } from '#lib/db/idb.js';
import { syncStore } from '#lib/stores/sync.svelte.js';
import { BOARDS_IDB, loadBoardsFromDevice } from '#lib/syncTombstones.js';
import { KanbanStore } from './kanban.svelte';

describe('board note filter persistence', () => {
	it('survives a reload, from the fast-boot mirror and from IndexedDB alike', async () => {
		const store = new KanbanStore();
		const boardId = store.activeBoard.id;
		store.setNoteFilter(boardId, { action: 'remove', labelIds: ['work-label'] });
		await store.waitForPendingWrites();

		const reloaded = new KanbanStore();
		expect(reloaded.activeBoard.noteFilter).toEqual({ action: 'remove', labelIds: ['work-label'] });

		const stored = (await loadBoardsFromDevice<unknown[]>(syncStore.activeId)) ?? [];
		const fromDevice = stored.map(normalizeBoard).find((board) => board?.id === boardId);
		expect(fromDevice?.noteFilter).toEqual({ action: 'remove', labelIds: ['work-label'] });
	});
	// A sync saves the boards it pulled into the database. A board edit made before
	// the window shows them is saved on top of them, not over them.
	it('keeps a board a sync saved meanwhile when another board is edited', async () => {
		const store = new KanbanStore();
		const mine = store.activeBoard.id;
		store.setNoteFilter(mine, { action: 'remove', labelIds: ['first'] });
		await store.waitForPendingWrites();
		const stored = (await loadBoardsFromDevice<Array<{ id: string }>>(syncStore.activeId)) ?? [];
		await setSyncState(syncStore.activeId, BOARDS_IDB, [
			...stored,
			{ ...createKanbanBoard('Pulled by a sync'), id: 'pulled-meanwhile' }
		]);

		store.setNoteFilter(mine, { action: 'remove', labelIds: ['second'] });
		await store.waitForPendingWrites();

		const after = ((await loadBoardsFromDevice<unknown[]>(syncStore.activeId)) ?? []).map(
			normalizeBoard
		);
		expect(after.map((board) => board?.id).sort()).toEqual([mine, 'pulled-meanwhile'].sort());
		expect(after.find((board) => board?.id === mine)?.noteFilter).toEqual({
			action: 'remove',
			labelIds: ['second']
		});
	});

	// Loading reads the database, which takes a cold phone long enough to tap a starter board.
	it('keeps what was done to the boards while they were being read', async () => {
		const seeded = new KanbanStore();
		const edited = seeded.activeBoard.id;
		const deleted = seeded.createBoard('Deleted').id;
		await seeded.waitForPendingWrites();

		const store = new KanbanStore();
		const loading = store.hydrateFromDevice(syncStore.activeId);
		store.addTagColumn(edited, 'to-do');
		store.deleteBoard(deleted);
		const made = store.createBoard('Made').id;
		await loading;

		expect(store.boards.map((board) => board.id).sort()).toEqual([edited, made].sort());
		expect(store.activeBoardId).toBe(made);
		expect(
			store.boards.find((board) => board.id === edited)?.columns.map((column) => column.labelId)
		).toEqual([null, 'to-do']);
		await store.waitForPendingWrites();
		const restarted = new KanbanStore();
		await restarted.hydrateFromDevice(syncStore.activeId);
		expect(restarted.boards.map((board) => board.id).sort()).toEqual([edited, made].sort());
	});

	it('opens a workspace on the board that was selected in it', async () => {
		const [home, entered] = [syncStore.activeId, 'boards-entered'];
		const boards = ['First', 'Second'].map((name) => createKanbanBoard(name));
		await setSyncState(entered, BOARDS_IDB, boards);
		const store = new KanbanStore();
		const go = (pid: string) => {
			syncStore.activeId = pid;
			return store.hydrateFromDevice(pid);
		};
		await go(entered);
		store.selectBoard(boards[1].id);
		await go(home);
		await go(entered);
		expect(store.activeBoardId).toBe(boards[1].id);
		syncStore.activeId = home;
	});

	it('keeps what is done to the boards on show during a switch in their own workspace', async () => {
		const [home, entered] = [syncStore.activeId, 'boards-switched-to'];
		const boards = ['First', 'Second'].map((name) => createKanbanBoard(name));
		await setSyncState(entered, BOARDS_IDB, boards);
		const store = new KanbanStore();
		const go = (pid: string) => {
			syncStore.activeId = pid;
			return store.hydrateFromDevice(pid);
		};
		await go(entered);
		store.selectBoard(boards[1].id);
		await go(home);
		const left = store.activeBoard.id;

		syncStore.activeId = entered;
		store.selectBoard(left);
		const made = store.createBoard('Made during the switch').id;
		await store.hydrateFromDevice(entered);
		await store.waitForPendingWrites();

		const ids = async (pid: string) =>
			((await loadBoardsFromDevice<Array<{ id: string }>>(pid)) ?? []).map((board) => board.id);
		expect(store.boards.map((board) => board.id).sort()).toEqual(boards.map((b) => b.id).sort());
		expect(store.activeBoardId).toBe(boards[1].id);
		expect((await ids(entered)).sort()).toEqual(boards.map((b) => b.id).sort());
		expect(await getSyncOutboxKeys(entered)).toEqual([]);
		expect(await ids(home)).toContain(made);
		await go(home);
		expect(store.activeBoardId).toBe(made);
	});

	it('writes no mirror for a workspace that is gone while its boards are still on show', () => {
		const [home, gone] = [syncStore.activeId, 'boards-gone'];
		syncStore.activeId = gone;
		const store = new KanbanStore();
		syncStore.activeId = home;
		localStorage.clear();
		releaseProfile(gone);
		store.selectBoard(store.activeBoard.id);
		resumeProfile(gone);
		expect(Object.keys(localStorage)).toEqual([]);
	});

	it('goes on with the board a new device made up, and what was done to it meanwhile', async () => {
		localStorage.clear();
		const pid = syncStore.activeId;
		await setSyncState(pid, BOARDS_IDB, []);
		// The store is there before the first workspace has an id.
		syncStore.activeId = '';
		const store = new KanbanStore();
		syncStore.activeId = pid;
		const shown = store.activeBoard.id;
		const loading = store.hydrateFromDevice(pid);
		store.addTagColumn(shown, 'to-do');
		await loading;
		expect(store.boards.map((board) => board.id)).toEqual([shown]);
		expect(store.activeBoard.columns).toHaveLength(2);
	});

	it('keeps the untouched board on show too', async () => {
		localStorage.clear();
		await setSyncState(syncStore.activeId, BOARDS_IDB, []);
		const store = new KanbanStore();
		const shown = store.activeBoard.id;
		await store.hydrateFromDevice(syncStore.activeId);
		expect(store.boards.map((board) => board.id)).toEqual([shown]);
	});
});
