import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { kanbanDrag } from '#lib/kanbanDrag.svelte.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { noteActionsStyles } from '$panda/styles';
import KanbanCard from './KanbanCard.svelte';

function note(partial: Partial<Note> = {}): Note {
	return {
		id: 'note-1',
		title: 'Ship it',
		body: 'release notes',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 1,
		reminder: null,
		labels: [],
		images: [],
		...partial
	};
}

function card(onOpen = vi.fn()) {
	render(KanbanCard, {
		props: { note: note(), columnId: 'todo', index: 0, onOpen, onDrop: vi.fn() }
	});
	return screen.getByRole('button', { name: 'Open Ship it' }).closest('article')!;
}

function menu(): HTMLElement | null {
	return document.querySelector('[data-note-actions]');
}

beforeEach(() => {
	notesStore.notes = [note()];
	notesStore.labels = [];
});

afterEach(() => {
	kanbanDrag.cancel();
	notesStore.notes = [];
	vi.restoreAllMocks();
});

describe('KanbanCard actions menu', () => {
	it('keeps the first line of a note without a title clear of the … button', () => {
		render(KanbanCard, {
			props: {
				note: note({ title: '', body: 'A first line as wide as the card' }),
				columnId: 'todo',
				index: 0,
				onOpen: vi.fn(),
				onDrop: vi.fn()
			}
		});
		const line = screen.getByText('A first line as wide as the card').closest('p')!;
		for (const name of noteActionsStyles.topRoomParagraph.split(/\s+/)) {
			expect(line.classList.contains(name)).toBe(true);
		}
	});

	it('gives a screen reader the caption of a hidden preview, not the text under it', () => {
		render(KanbanCard, {
			props: {
				note: note({ secret: true, body: 'PIN 1234\n[ ] Call the bank' }),
				columnId: 'todo',
				index: 0,
				onOpen: vi.fn(),
				onDrop: vi.fn()
			}
		});
		for (const text of ['PIN 1234', 'Call the bank']) {
			let node: HTMLElement | null = screen.getByText(text);
			while (node && !node.inert) node = node.parentElement;
			expect(node).not.toBeNull();
			expect(node!.contains(screen.getByRole('heading', { name: 'Ship it' }))).toBe(false);
		}
		expect(screen.getByText('Preview hidden').closest('[aria-hidden="true"]')).toBeNull();
	});

	it('shows the menu from the … button and from a right-click', async () => {
		const shown = card();

		await fireEvent.click(within(shown).getByRole('button', { name: 'Note actions' }));
		await waitFor(() => expect(menu()).not.toBeNull());
		expect(screen.getByRole('menuitem', { name: 'Archive' })).toBeTruthy();
		expect(screen.getByRole('menuitem', { name: 'Add label…' })).toBeTruthy();

		await fireEvent.keyDown(menu()!, { key: 'Escape' });
		await waitFor(() => expect(menu()).toBeNull());

		const allowed = await fireEvent.contextMenu(shown);
		expect(allowed).toBe(false);
		await waitFor(() => expect(menu()).not.toBeNull());
	});

	it('runs an action without opening the note or starting a drag', async () => {
		const onOpen = vi.fn();
		const trash = vi.spyOn(notesStore, 'trashNote').mockImplementation(() => {});
		const shown = card(onOpen);

		await fireEvent.contextMenu(shown);
		await waitFor(() => expect(menu()).not.toBeNull());
		const remove = screen.getByRole('menuitem', { name: 'Move to trash' });
		await fireEvent.pointerDown(remove, { pointerId: 1, pointerType: 'mouse', button: 0 });
		await fireEvent.click(remove);

		expect(trash).toHaveBeenCalledWith('note-1');
		expect(onOpen).not.toHaveBeenCalled();
		expect(kanbanDrag.noteId).toBeNull();
		await waitFor(() => expect(menu()).toBeNull());
	});

	it('does not open the note from a press on the … button', async () => {
		const onOpen = vi.fn();
		const shown = card(onOpen);
		const trigger = within(shown).getByRole('button', { name: 'Note actions' });

		const down = new Event('pointerdown', { bubbles: true, cancelable: true });
		Object.assign(down, { pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0 });
		await fireEvent(trigger, down);
		await fireEvent.click(trigger);

		expect(onOpen).not.toHaveBeenCalled();
		expect(kanbanDrag.noteId).toBeNull();
	});

	it('swallows the tap that dismisses the menu over another card', async () => {
		const onOpenOther = vi.fn();
		notesStore.notes = [note(), note({ id: 'note-2', title: 'Other' })];
		const shown = card();
		render(KanbanCard, {
			props: {
				note: note({ id: 'note-2', title: 'Other' }),
				columnId: 'todo',
				index: 1,
				onOpen: onOpenOther,
				onDrop: vi.fn()
			}
		});
		const other = screen.getByRole('button', { name: 'Open Other' }).closest('article')!;
		const tap = async () => {
			const down = new Event('pointerdown', { bubbles: true, cancelable: true });
			Object.assign(down, { pointerType: 'touch', pointerId: 1, button: 0 });
			await fireEvent(other, down);
			await fireEvent.click(other);
		};

		await fireEvent.contextMenu(shown);
		await waitFor(() => expect(menu()).not.toBeNull());
		await tap();
		await waitFor(() => expect(menu()).toBeNull());
		expect(onOpenOther).not.toHaveBeenCalled();

		await tap();
		expect(onOpenOther).toHaveBeenCalledWith('note-2');
	});

	it('does not start a hold on the card under the dismissing tap', async () => {
		vi.useFakeTimers();
		try {
			notesStore.notes = [note(), note({ id: 'note-2', title: 'Other' })];
			const shown = card();
			render(KanbanCard, {
				props: {
					note: note({ id: 'note-2', title: 'Other' }),
					columnId: 'todo',
					index: 1,
					onOpen: vi.fn(),
					onDrop: vi.fn()
				}
			});
			const other = screen.getByRole('button', { name: 'Open Other' }).closest('article')!;

			await fireEvent.contextMenu(shown);
			await vi.advanceTimersByTimeAsync(0);
			expect(menu()).not.toBeNull();
			const down = new Event('pointerdown', { bubbles: true, cancelable: true });
			Object.assign(down, {
				pointerType: 'touch',
				pointerId: 1,
				isPrimary: true,
				button: 0,
				clientX: 10,
				clientY: 10
			});
			await fireEvent(other, down);

			// Held past HOLD_MS, a touch press lifts the card for a drag.
			await vi.advanceTimersByTimeAsync(300);
			expect(kanbanDrag.noteId).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([true, false])(
		'keeps the keyboard on a card once a delete for good is over, stored: %s',
		async (works) => {
			const [first, second] = [
				note({ trashed: true, trashedAt: 1 }),
				note({ id: 'note-2', title: 'Other' })
			];
			notesStore.notes = [first, second];
			const props = { columnId: 'todo', index: 0, onOpen: vi.fn(), onDrop: vi.fn() };
			const { unmount } = render(KanbanCard, { props: { ...props, note: first } });
			render(KanbanCard, { props: { ...props, note: second } });
			let settle = () => {};
			vi.spyOn(notesStore.saving, 'saveNoteDeletes').mockReturnValue(
				new Promise((resolve, reject) => {
					settle = () => (works ? resolve({ [first.id]: 1 }) : reject(new Error('Storage full')));
				})
			);
			const failed = vi.spyOn(notesStore, 'recordPersistenceError').mockImplementation(() => {});

			const trigger = screen.getAllByRole('button', { name: 'Note actions' })[0];
			trigger.focus();
			// The keyboard is in use; Enter itself would open the menu, and the click close it.
			await fireEvent.keyDown(trigger, { key: 'Shift' });
			await fireEvent.click(trigger);
			await fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete forever' }));
			await waitFor(() => expect(menu()).toBeNull());
			if (works) unmount();
			else (document.activeElement as HTMLElement).blur();
			await new Promise((done) => setTimeout(done));
			settle();

			const next = works ? 'Open Other' : /^Open (?!Other)/;
			await waitFor(() =>
				expect(document.activeElement).toBe(screen.getByRole('button', { name: next }))
			);
			expect(failed).toHaveBeenCalledTimes(works ? 0 : 1);
		}
	);
});
