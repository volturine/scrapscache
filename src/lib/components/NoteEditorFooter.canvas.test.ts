import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	createCanvasAttachment,
	decodeCanvasAttachment,
	type CanvasScene
} from '#lib/canvasAttachment.js';
import * as idb from '#lib/db/idb.js';
import type { NoteImage } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { emptyWorkspace, TEST_WORKSPACE } from '../../tests/workspace';
import NoteEditorFooter from './NoteEditorFooter.svelte';

const PREVIEW = 'data:image/png;base64,AA==';
const excalidraw = vi.hoisted(() => ({
	change: null as ((differs: boolean) => void) | null,
	scene: { elements: [], appState: {}, files: {} } as unknown
}));
vi.mock('#lib/excalidrawHost.js', () => ({
	mountExcalidraw: async (
		_node: HTMLElement,
		options: { onDrawingChange(differs: boolean): void }
	) => {
		excalidraw.change = options.onDrawingChange;
		return {
			destroy: () => undefined,
			snapshot: () => excalidraw.scene,
			thumbnail: async () => ({ dataUrl: 'data:image/png;base64,AA==', width: 1, height: 1 }),
			showLibrary: () => undefined,
			wantsEscape: () => false
		};
	},
	// The preview made at a start need not be the one made on Done.
	renderCanvasThumbnail: async () => ({
		dataUrl: 'data:image/png;base64,AAAA',
		width: 1,
		height: 1
	})
}));

const scene = (id: string): CanvasScene => ({
	elements: [{ id, type: 'rectangle', x: 0, y: 0, width: 5, height: 5 }],
	appState: {},
	files: {}
});
function draw(id: string) {
	excalidraw.scene = scene(id);
	excalidraw.change!(true);
}

describe('Done on a canvas whose save fails', () => {
	beforeEach(async () => {
		excalidraw.change = null;
		await emptyWorkspace(TEST_WORKSPACE);
		notesStore.notes = [];
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
	});
	afterEach(() => {
		notesStore.saving.forgetNotes();
		vi.restoreAllMocks();
	});

	const inNote = (id: string) => notesStore.notes.find((note) => note.id === id)?.images ?? [];
	/** What each canvas of the note shows, by the id of its shape. */
	const drawn = async (id: string) =>
		Promise.all(
			inNote(id).map(async (image) => (await decodeCanvasAttachment(image)).elements[0].id)
		);
	const done = () => fireEvent.click(screen.getByRole('button', { name: 'Done' }));

	async function open(attachment?: NoteImage) {
		const note = notesStore.createNote({
			title: 'Sketches',
			images: attachment ? [attachment] : []
		});
		await notesStore.flushNote(note.id);
		const view = render(NoteEditorFooter, { props: { noteId: note.id, images: inNote(note.id) } });
		await view.component.openCanvas(attachment);
		await vi.waitFor(() => expect(excalidraw.change).toBeTruthy());
		await vi.waitFor(() =>
			expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(
				false
			)
		);
		return { note, view };
	}
	/** Every save fails until the function returned is called. */
	function fullDevice() {
		const save = vi.spyOn(idb, 'saveNote').mockRejectedValue(new Error('Storage full'));
		return () => save.mockRestore();
	}
	const failed = () => vi.waitFor(() => expect(screen.getByText('Storage full')).toBeTruthy());
	const closed = () => vi.waitFor(() => expect(document.querySelector('.canvas-done')).toBeNull());

	it('puts a new drawing in the note once, however often it is pressed', async () => {
		const { note } = await open();
		draw('first');
		const roomAgain = fullDevice();
		await done();
		await failed();
		// What the device keeps names what the note has: a stop here adds nothing twice.
		expect(await idb.getSyncStateEntries(TEST_WORKSPACE, 'unfinished-attachment:')).toMatchObject([
			[expect.any(String), { savedAs: inNote(note.id)[0].contentHash }]
		]);
		await done();
		await failed();
		draw('second');
		roomAgain();
		await done();
		await closed();
		expect(await drawn(note.id)).toEqual(['second']);
	});

	it('goes on with an edited one, and still sees a change made elsewhere meanwhile', async () => {
		const original = await createCanvasAttachment(scene('original'), PREVIEW);
		const { note } = await open(original);
		draw('first');
		const roomAgain = fullDevice();
		await done();
		await failed();
		expect(await drawn(note.id)).toEqual(['first']);
		await done();
		await failed();
		expect(await drawn(note.id)).toEqual(['first']);

		const theirs = await createCanvasAttachment(scene('theirs'), PREVIEW, original);
		notesStore.updateNote(note.id, { images: [theirs] });
		await done();
		await failed();
		roomAgain();
		await done();
		await closed();
		expect((await drawn(note.id)).sort()).toEqual(['first', 'theirs']);
	});

	it('does not add the drawing again when the canvas is then left by going back', async () => {
		const { note, view } = await open();
		draw('first');
		const roomAgain = fullDevice();
		await done();
		await failed();
		view.unmount();
		await notesStore.waitForPendingProfileWrites();
		roomAgain();
		await vi.waitFor(
			async () =>
				expect(
					[...(await idb.getStoredAttachmentVersions(TEST_WORKSPACE)).keys()].filter((key) =>
						key.startsWith(`${note.id}::`)
					)
				).toHaveLength(1),
			{ timeout: 4_000 }
		);
		expect(await drawn(note.id)).toEqual(['first']);
		await vi.waitFor(async () =>
			expect(await idb.getSyncStateEntries(TEST_WORKSPACE, 'unfinished-attachment:')).toEqual([])
		);

		// Nor when it is then taken out of the note.
		await notesStore.removeAttachment(note.id, inNote(note.id)[0]);
		await notesStore.reloadForProfile();
		await notesStore.waitForPendingProfileWrites();
		expect(inNote(note.id)).toEqual([]);
	});
});
