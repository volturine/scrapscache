import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllNotesMetadata } from '#lib/db/idb.js';
import { TEST_WORKSPACE } from '../../tests/workspace';

/** A window of its own: every store loaded afresh, on the device's one database. */
async function openWindow() {
	vi.resetModules();
	const [db, { notesStore }, { kanbanStore }, { canvasLibraryStore }, { syncScheduler }] =
		await Promise.all([
			import('#lib/db/idb.js'),
			import('./notes.svelte'),
			import('./kanban.svelte'),
			import('./canvasLibrary'),
			import('./syncScheduler')
		]);
	await notesStore.init();
	return { db, notes: notesStore, boards: kanbanStore, library: canvasLibraryStore, syncScheduler };
}
type Window = Awaited<ReturnType<typeof openWindow>>;

async function closeWindow({ notes, syncScheduler }: Window) {
	notes.saving.cancelScheduledMirror();
	await notes.waitForPendingProfileWrites();
	await syncScheduler.reset();
	(syncScheduler as unknown as { channel: BroadcastChannel }).channel.close();
}

const titles = (window_: Window) => window_.notes.notes.map((note) => note.title).sort();

describe('two windows on a workspace that does not sync', () => {
	let one: Window;
	let two: Window;

	beforeEach(async () => {
		vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
		localStorage.setItem('scrapscache-seeded', '1');
		one = await openWindow();
		two = await openWindow();
	});

	afterEach(async () => {
		await Promise.all([one, two].map(closeWindow));
		vi.restoreAllMocks();
	});

	it('shows in one what was written in the other, and keeps a label each of them put', async () => {
		const shared = one.notes.createNote({ title: 'Shared' });
		const work = one.notes.createLabel('Work')!;
		await vi.waitFor(() => expect(titles(two)).toContain('Shared'));

		one.notes.toggleLabel(shared.id, work.id);
		const labelsInTwo = () => two.notes.notes.find((note) => note.id === shared.id)?.labels;
		await vi.waitFor(() => expect(labelsInTwo()).toEqual([work.id]));
		const urgent = two.notes.createLabel('Urgent')!;
		two.notes.toggleLabel(shared.id, urgent.id);

		await vi.waitFor(async () =>
			expect(
				(await getAllNotesMetadata(TEST_WORKSPACE)).find((note) => note.id === shared.id)?.labels
			).toEqual([work.id, urgent.id])
		);
		await vi.waitFor(() =>
			expect(one.notes.labels.map((label) => label.name)).toEqual(['Urgent', 'Work'])
		);
	});

	it('drops in one a note the other deleted for good', async () => {
		const doomed = one.notes.createNote({ title: 'Doomed' });
		await vi.waitFor(() => expect(titles(two)).toContain('Doomed'));

		await one.notes.deleteNoteForever(doomed.id);

		await vi.waitFor(() => expect(titles(two)).not.toContain('Doomed'));
	});

	it('says nothing is unsaved once the note that could not be saved is deleted in the other', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const refused = one.notes.createNote({ title: 'Refused' });
		const late = one.notes.createNote({ title: 'Refused late' });
		await vi.waitFor(() => expect(titles(two)).toEqual(expect.arrayContaining(['Refused late'])));
		let refuse!: (reason: Error) => void;
		vi.spyOn(one.db, 'saveNote')
			.mockRejectedValueOnce(new Error('Internal error'))
			.mockImplementationOnce(() => new Promise<void>((_, reject) => (refuse = reject)));
		one.notes.updateNote(refused.id, { title: 'Refused, edited' });
		one.notes.updateNote(late.id, { title: 'Refused late, edited' });
		await vi.waitFor(() => expect(one.notes.failedNoteSaves).toEqual({ [refused.id]: true }));

		await two.notes.deleteNoteForever(refused.id);
		await two.notes.deleteNoteForever(late.id);
		await vi.waitFor(() => expect(titles(one)).not.toContain('Refused late, edited'));
		expect(titles(one)).not.toContain('Refused, edited');
		expect(one.notes.failedNoteSaves).toEqual({});

		refuse(new Error('Internal error'));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(one.notes.failedNoteSaves).toEqual({});
		one.notes.saving.forgetNotes();
	});

	it('shows a board and a canvas library item the other saved', async () => {
		one.boards.createBoard('From the other window');
		await vi.waitFor(() =>
			expect(two.boards.boards.map((board) => board.name)).toContain('From the other window')
		);

		one.library.applyEditorChange([], [{ id: 'shape', created: 1, elements: [] }]);
		await vi.waitFor(() => expect(two.library.items().map((item) => item.id)).toEqual(['shape']));
	});

	it('is told once after a run of saves, and at once when the app is put away', async () => {
		const told = vi.spyOn(one.syncScheduler, 'announce');
		const note = one.notes.createNote({ title: 'Typed' });
		await one.notes.flushNote(note.id, { title: 'Typed on' });
		expect(told).not.toHaveBeenCalled();

		vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
		document.dispatchEvent(new Event('visibilitychange'));
		expect(told).toHaveBeenCalledExactlyOnceWith(TEST_WORKSPACE, 'saved');

		// A save that lands after that is told of when it lands: a hidden window's timers are held back.
		await one.notes.flushNote(note.id, { title: 'Typed last' });
		expect(told).toHaveBeenCalledTimes(2);
	});
});
