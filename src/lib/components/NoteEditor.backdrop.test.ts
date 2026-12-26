import { fireEvent, render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import NoteEditor from './NoteEditor.svelte';

function note(partial: Partial<Note> = {}): Note {
	return {
		id: 'note-1',
		title: 'Groceries',
		body: '[ ] Oat milk',
		color: 'green',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 1,
		reminder: null,
		labels: [],
		...partial
	};
}

function editorOverlay(container: HTMLElement): HTMLElement {
	const overlay = container.querySelector('[data-editor-overlay]');
	if (!(overlay instanceof HTMLElement)) throw new Error('editor overlay missing');
	return overlay;
}

beforeEach(() => {
	vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	notesStore.notes = [];
	notesStore.labels = [];
});

describe('NoteEditor backdrop dismiss', () => {
	it('closes when a click starts and ends outside the note', async () => {
		const onClose = vi.fn();
		notesStore.notes = [note()];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose }
		});
		const overlay = editorOverlay(container);

		overlay.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
		await fireEvent.click(overlay);
		await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
	});

	it('does not close when a press starts inside the note and ends outside', async () => {
		const onClose = vi.fn();
		notesStore.notes = [note()];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose }
		});
		const overlay = editorOverlay(container);
		const dialog = container.querySelector('[role="dialog"]') as HTMLElement;

		dialog.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
		await fireEvent.click(overlay);
		await tick();
		await Promise.resolve();

		expect(onClose).not.toHaveBeenCalled();
		expect(container.querySelector('[role="dialog"]')).not.toBeNull();
	});

	/** The opening focus lands in the body, which would put a menu away again. */
	const frames = () =>
		new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

	/** A press and its click, at a point well away from the other tests' presses. */
	async function press(target: Element, x: number, y: number): Promise<MouseEvent> {
		const at = { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 };
		target.dispatchEvent(new MouseEvent('pointerdown', at));
		const click = new MouseEvent('click', at);
		target.dispatchEvent(click);
		await tick();
		return click;
	}

	it('uses the press that puts the Share menu away for nothing else', async () => {
		const onClose = vi.fn();
		notesStore.notes = [note()];
		const { container, getByRole, findByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose }
		});
		await frames();
		await press(getByRole('button', { name: 'Share' }), 700, 900);
		await findByRole('menu', { name: 'Share' });

		await press(editorOverlay(container), 1000, 500);
		expect(onClose).not.toHaveBeenCalled();
	});

	it('leaves the note alone with the press that puts the Share menu away', async () => {
		notesStore.notes = [note({ body: 'Some text' })];
		const { container, getByRole, findByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: vi.fn() }
		});
		await frames();
		const body = container.querySelector('[data-body-editor]')!;
		const reached = vi.fn();
		body.addEventListener('pointerdown', reached);
		await press(getByRole('button', { name: 'Share' }), 700, 900);
		const menu = await findByRole('menu', { name: 'Share' });

		await press(body, 1000, 700);
		expect(reached).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(menu.dataset.state).toBe('closed'));

		await press(body, 1000, 750);
		expect(reached).toHaveBeenCalledOnce();
	});

	it.each([
		['mouse', true],
		['touch', false]
	])(
		'after the Share menu, a press in the text with a %s: typing goes on there %s',
		async (pointer, goesOn) => {
			notesStore.notes = [note({ body: 'Some text' })];
			const { container, getByRole, findByRole } = render(NoteEditor, {
				props: { noteId: 'note-1', onClose: vi.fn() }
			});
			await frames();
			const body = container.querySelector<HTMLElement>('[data-body-editor]')!;
			body.focus();
			await press(getByRole('button', { name: 'Share' }), 700, 900);
			const menu = await findByRole('menu', { name: 'Share' });
			await vi.waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));

			const at = { bubbles: true, cancelable: true, clientX: 1000, clientY: 700, detail: 1 };
			const down = new MouseEvent('pointerdown', at);
			Object.defineProperty(down, 'pointerType', { value: pointer });
			body.dispatchEvent(down);
			body.dispatchEvent(new MouseEvent('click', at));
			await vi.waitFor(() => expect(menu.dataset.state).toBe('closed'));
			await frames();
			expect(document.activeElement === body).toBe(goesOn);
		}
	);
});
