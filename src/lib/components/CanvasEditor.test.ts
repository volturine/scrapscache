import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanvasScene } from '#lib/canvasAttachment.js';
import { getSyncStateEntries } from '#lib/db/idb.js';
import type { UnfinishedAttachment } from '#lib/unfinishedAttachments.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { emptyWorkspace, TEST_WORKSPACE } from '../../tests/workspace';
import CanvasEditor from './CanvasEditor.svelte';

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
			thumbnail: async () => {
				if (!(excalidraw.scene as CanvasScene).elements.length)
					throw new Error('Draw something before saving the canvas.');
				return { dataUrl: 'data:image/png;base64,AA==', width: 1, height: 1 };
			},
			showLibrary: () => undefined,
			wantsEscape: () => false
		};
	},
	renderCanvasThumbnail: async () => ({
		dataUrl: 'data:image/png;base64,AA==',
		width: 1,
		height: 1
	})
}));

const kept = async () =>
	(await getSyncStateEntries<UnfinishedAttachment>(TEST_WORKSPACE, 'unfinished-attachment:')).map(
		([, item]) => item
	);

function draw(id: string) {
	excalidraw.scene = {
		elements: [{ id, type: 'rectangle', x: 0, y: 0, width: 5, height: 5 }],
		appState: { selectedElementIds: {} },
		files: {}
	};
	excalidraw.change!(true);
}

describe('CanvasEditor', () => {
	beforeEach(async () => {
		excalidraw.scene = { elements: [], appState: {}, files: {} };
		excalidraw.change = null;
		await emptyWorkspace(TEST_WORKSPACE);
	});
	afterEach(() => vi.restoreAllMocks());

	async function open(props: Record<string, unknown> = {}) {
		const onClose = vi.fn();
		const onSave = vi.fn();
		const { unmount } = render(CanvasEditor, {
			props: { ownerNote: () => 'note', onClose, onSave, ...props }
		});
		await vi.waitFor(() => expect(excalidraw.change).toBeTruthy());
		await vi.waitFor(() =>
			expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(
				false
			)
		);
		return { onClose, onSave, unmount };
	}

	it('keeps the drawing on the device as it is drawn, and lets go of it on Done', async () => {
		const { onClose, onSave } = await open();
		draw('first');
		expect(await kept()).toEqual([]);
		// The page is put away before a second has gone by.
		window.dispatchEvent(new Event('pagehide'));
		await vi.waitFor(async () =>
			expect(await kept()).toMatchObject([
				{ kind: 'canvas', noteId: 'note', scene: { elements: [{ id: 'first' }], appState: {} } }
			])
		);

		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
		expect(onSave).toHaveBeenCalledTimes(1);
		await vi.waitFor(async () => expect(await kept()).toEqual([]));
	});

	it('asks before throwing a changed drawing away, and then keeps nothing of it', async () => {
		const ask = vi.fn(() => false);
		vi.stubGlobal('confirm', ask);
		const { onClose } = await open();
		draw('first');
		window.dispatchEvent(new Event('pagehide'));
		await vi.waitFor(async () => expect(await kept()).toHaveLength(1));

		await fireEvent.click(screen.getByRole('button', { name: 'Cancel canvas editing' }));
		expect(onClose).not.toHaveBeenCalled();
		expect(await kept()).toHaveLength(1);
		ask.mockReturnValue(true);
		await fireEvent.click(screen.getByRole('button', { name: 'Cancel canvas editing' }));
		expect(onClose).toHaveBeenCalled();
		await vi.waitFor(async () => expect(await kept()).toEqual([]));
	});

	it('puts the drawing in its note when it is taken down with nothing said about it', async () => {
		const note = notesStore.createNote({ title: 'Sketches' });
		const { unmount } = await open({ ownerNote: () => note.id });
		draw('first');
		unmount();
		await vi.waitFor(() =>
			expect(notesStore.notes.find(({ id }) => id === note.id)?.images).toMatchObject([
				{ name: 'Canvas' }
			])
		);
		await vi.waitFor(async () => expect(await kept()).toEqual([]));
	});

	it('keeps nothing of a change that was undone', async () => {
		const note = notesStore.createNote({ title: 'Sketches' });
		const { unmount } = await open({ ownerNote: () => note.id });
		draw('first');
		window.dispatchEvent(new Event('pagehide'));
		await vi.waitFor(async () => expect(await kept()).toHaveLength(1));

		// Undone: the drawing is again as it was opened, though Excalidraw still lists the shape.
		excalidraw.change!(false);
		await vi.waitFor(async () => expect(await kept()).toEqual([]));
		window.dispatchEvent(new Event('pagehide'));
		const leave = vi.spyOn(notesStore, 'finishAbandonedAttachments');
		unmount();
		expect(leave).not.toHaveBeenCalled();
		expect(await kept()).toEqual([]);

		// Drawn on again, it is kept again.
		const again = await open({ ownerNote: () => note.id });
		draw('second');
		excalidraw.change!(false);
		draw('third');
		window.dispatchEvent(new Event('pagehide'));
		await vi.waitFor(async () => expect(await kept()).toHaveLength(1));
		again.unmount();
	});

	it('leaves the drawing to a save under way when it is taken down', async () => {
		const note = notesStore.createNote({ title: 'Sketches' });
		let finish = () => {};
		const onSave = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
		const { unmount } = await open({ ownerNote: () => note.id, onSave });
		draw('first');
		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		await vi.waitFor(() => expect(onSave).toHaveBeenCalled());
		const leave = vi.spyOn(notesStore, 'finishAbandonedAttachments');
		unmount();
		await vi.waitFor(async () => expect(await kept()).toHaveLength(1));
		finish();
		await vi.waitFor(async () => expect(await kept()).toEqual([]));
		expect(leave).not.toHaveBeenCalled();
	});

	it('closes an unchanged drawing without a question, whatever was pressed on it', async () => {
		const ask = vi.fn(() => false);
		vi.stubGlobal('confirm', ask);
		const { onClose } = await open();
		const canvas = document.querySelector('.scrapscache-canvas')!;
		await fireEvent.wheel(canvas);
		await fireEvent.keyDown(canvas, { key: 'Escape' });
		await fireEvent.pointerDown(canvas);
		await fireEvent.click(screen.getByRole('button', { name: 'Cancel canvas editing' }));
		expect(ask).not.toHaveBeenCalled();
		expect(onClose).toHaveBeenCalled();
	});

	it('takes the message about an empty canvas away at the first stroke', async () => {
		await open();
		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		expect((await screen.findByRole('alert')).textContent).toContain('Draw something');
		draw('first');
		await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
	});
});
