import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { actionUndo, runUndoChord } from '#lib/stores/actionUndo.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import { formatReminder } from '#lib/utils.js';
import NoteEditor from './NoteEditor.svelte';
import { syncStore } from '#lib/stores/sync.svelte.js';
import { readNoteLink, workspaceLinkTag } from '#lib/noteLinks.js';

const keyboardFrame = vi.hoisted(() => ({ holds: 0, releases: 0 }));
vi.mock('#lib/appViewport.js', async (importOriginal) => {
	const original = await importOriginal<typeof import('#lib/appViewport.js')>();
	return {
		...original,
		holdKeyboardFrame: () => {
			keyboardFrame.holds += 1;
			return () => {
				keyboardFrame.releases += 1;
			};
		}
	};
});

const saveFile = vi.hoisted(() => vi.fn(async (_file: Blob, _name: string) => undefined));
vi.mock('#lib/saveFile.js', () => ({ saveFile }));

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

function headerButtons(container: HTMLElement): string[] {
	return [...container.querySelectorAll('header button')].map(
		(button) => button.getAttribute('aria-label') ?? ''
	);
}

function dispatchTouchPointer(
	target: Element,
	type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
	options: { pointerId?: number; clientX?: number; clientY?: number } = {}
): MouseEvent {
	const event = new MouseEvent(type, {
		bubbles: true,
		cancelable: true,
		clientX: options.clientX ?? 0,
		clientY: options.clientY ?? 0
	});
	Object.defineProperties(event, {
		pointerType: { value: 'touch' },
		pointerId: { value: options.pointerId ?? 1 }
	});
	target.dispatchEvent(event);
	return event;
}

function releaseTouch(
	target: Element,
	point: { clientX: number; clientY: number },
	cancelable = true
): Event {
	const event = new Event('touchend', { bubbles: true, cancelable });
	Object.defineProperty(event, 'changedTouches', { value: [point] });
	target.dispatchEvent(event);
	return event;
}

function setCaret(element: Element, offset: number) {
	const range = document.createRange();
	range.setStart(element.firstChild ?? element, offset);
	range.collapse(true);
	const selection = window.getSelection();
	selection?.removeAllRanges();
	selection?.addRange(range);
}

beforeEach(() => {
	vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	notesStore.notes = [];
	notesStore.labels = [];
	actionUndo.clear();
	uiStore.rawMarkdown = false;
});

/** Cmd+Z pressed on the page, outside any field. */
function pressUndo() {
	runUndoChord({
		key: 'z',
		code: 'KeyZ',
		metaKey: true,
		ctrlKey: false,
		altKey: false,
		shiftKey: false,
		target: document.body,
		preventDefault() {}
	});
}

describe('NoteEditor header reminder controls', () => {
	it('uses the raw Markdown font for both the title and body', () => {
		uiStore.rawMarkdown = true;
		notesStore.notes = [note({ title: 'Raw title', body: 'Raw body' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		expect(container.querySelector('textarea[placeholder="Title"]')?.classList).toContain(
			'markdown-raw'
		);
		expect(container.querySelector('[data-body-editor]')?.classList).toContain('markdown-raw');
	});

	it('shows reminder then pin, and no time when the note has no reminder', () => {
		notesStore.notes = [note()];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		expect(headerButtons(container)).toEqual([
			'Close note',
			'Reminder',
			'Pin',
			'Hide preview',
			'Hide keyboard',
			'Expand note'
		]);
		expect(container.querySelector('header')?.textContent).not.toMatch(/Today|Tomorrow|AM|PM/);
	});

	it('puts the reminder time in the header and keeps reminder before pin', () => {
		const reminder = Date.now() + 60 * 60 * 1000;
		notesStore.notes = [note({ reminder })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		expect(headerButtons(container)).toEqual([
			'Close note',
			`Reminder, ${formatReminder(reminder)}`,
			'Reminder',
			'Pin',
			'Hide preview',
			'Hide keyboard',
			'Expand note'
		]);
		expect(container.querySelector('header')?.textContent).toContain(formatReminder(reminder));
	});

	it('lets go of the field being typed in from the header', async () => {
		notesStore.notes = [note()];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const title = container.querySelector<HTMLTextAreaElement>('textarea[placeholder="Title"]')!;
		title.focus();
		expect(document.activeElement).toBe(title);

		await fireEvent.click(container.querySelector('header button[aria-label="Hide keyboard"]')!);

		expect(document.activeElement).not.toBe(title);
	});

	it('keeps the field through a touch and lets go of it on a cancelled release', async () => {
		notesStore.notes = [note()];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const title = container.querySelector<HTMLTextAreaElement>('textarea[placeholder="Title"]')!;
		const check = container.querySelector('header button[aria-label="Hide keyboard"]')!;
		const expand = container.querySelector('header button[aria-label="Expand note"]')!;
		title.focus();

		// Focus stays put while the finger is down, so the check stays in its place.
		expect(dispatchTouchPointer(check, 'pointerdown').defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(title);

		// The cancelled release is what keeps iOS from sending its click on.
		expect(releaseTouch(check, { clientX: 0, clientY: 0 }).defaultPrevented).toBe(true);
		expect(document.activeElement).not.toBe(title);

		// A click that got through anyway changes nothing more.
		await fireEvent.click(check);
		expect(expand.getAttribute('aria-label')).toBe('Expand note');
		expect(document.activeElement).not.toBe(title);
	});

	it('keeps the field when the finger slides off the check before release', () => {
		notesStore.notes = [note()];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const title = container.querySelector<HTMLTextAreaElement>('textarea[placeholder="Title"]')!;
		const check = container.querySelector('header button[aria-label="Hide keyboard"]')!;
		title.focus();

		dispatchTouchPointer(check, 'pointerdown');
		releaseTouch(check, { clientX: 200, clientY: 200 });

		expect(document.activeElement).toBe(title);
	});

	it('marks the reminder button overdue when the time is in the past', () => {
		const reminder = Date.now() - 60 * 60 * 1000;
		notesStore.notes = [note({ reminder })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		expect(headerButtons(container)[1]).toBe(`Overdue reminder, ${formatReminder(reminder)}`);
		const bell = container.querySelector('header button[aria-label="Reminder"]');
		expect(bell?.className).toContain('c_scrapscache.overdue');
	});

	it('allows touch scrolling in the reminder wheels outside the editor dialog', async () => {
		notesStore.notes = [note()];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		const reminderButton = container.querySelector(
			'header button[aria-label="Reminder"]'
		) as HTMLButtonElement;
		await fireEvent.click(reminderButton);
		await tick();

		const wheel = container.querySelector('[role="listbox"][aria-label="Hour"]') as HTMLElement;
		Object.defineProperties(wheel, {
			scrollHeight: { configurable: true, value: 1_000 },
			clientHeight: { configurable: true, value: 180 }
		});
		wheel.scrollTop = 72;

		const start = new Event('touchstart', { bubbles: true, cancelable: true });
		Object.defineProperty(start, 'touches', { value: [{ clientY: 100 }] });
		wheel.dispatchEvent(start);
		const move = new Event('touchmove', { bubbles: true, cancelable: true });
		Object.defineProperty(move, 'touches', { value: [{ clientY: 80 }] });
		wheel.dispatchEvent(move);

		expect(move.defaultPrevented).toBe(false);
	});

	it('hides and shows the preview from the header, and says what hiding does', async () => {
		notesStore.notes = [note({ id: 'note-1', secret: false })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		const hide = container.querySelector('button[aria-label="Hide preview"]') as HTMLButtonElement;
		// The name says what a press does; a pressed state would say the opposite.
		expect(hide.hasAttribute('aria-pressed')).toBe(false);
		await fireEvent.click(hide);
		await tick();
		expect(notesStore.notes[0].secret).toBe(true);
		// The toast names the limit, so no one keeps a password behind a blur.
		expect(actionUndo.bar).toBe(
			'Preview hidden in lists. Anyone using this device can still open the note.'
		);

		const show = container.querySelector('button[aria-label="Show preview"]') as HTMLButtonElement;
		expect(show.hasAttribute('aria-pressed')).toBe(false);
		// The limit stays on the control, for a tooltip and for assistive technology.
		expect(show.title).toContain('Anyone using this device can still open it.');
		const describedBy = show.getAttribute('aria-describedby')!;
		expect(document.getElementById(describedBy)?.textContent).toBe(
			'Blurs this note in lists. Anyone using this device can still open it.'
		);
		await fireEvent.click(show);
		await tick();
		expect(notesStore.notes[0].secret).toBeUndefined();
		// Showing it again by hand retires the toast and its undo step.
		expect(actionUndo.bar).toBeNull();
		expect(actionUndo.past.some((step) => step.message.startsWith('Preview hidden'))).toBe(false);
		expect(container.querySelector('button[title="Make secret"]')).toBeNull();
	});

	it('retires the hide toast from a reopened editor, and after undo and redo', async () => {
		notesStore.notes = [note({ id: 'note-1', secret: false })];
		const first = render(NoteEditor, { props: { noteId: 'note-1', onClose: () => {} } });
		await fireEvent.click(first.container.querySelector('button[aria-label="Hide preview"]')!);
		await tick();
		expect(actionUndo.bar).not.toBeNull();
		// Closing and reopening the note mounts a new editor (`{#key editingId}`).
		first.unmount();
		actionUndo.undo();
		actionUndo.redo();
		expect(notesStore.notes[0].secret).toBe(true);

		const { container } = render(NoteEditor, { props: { noteId: 'note-1', onClose: () => {} } });
		await fireEvent.click(container.querySelector('button[aria-label="Show preview"]')!);
		await tick();
		expect(notesStore.notes[0].secret).toBeUndefined();
		expect(actionUndo.bar).toBeNull();
		expect(actionUndo.past.some((step) => step.message.startsWith('Preview hidden'))).toBe(false);
		expect(actionUndo.future).toHaveLength(0);
	});

	it('autofocuses the note body when autofocusBody is true', async () => {
		notesStore.notes = [note({ id: 'note-1', body: 'hello' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', autofocusBody: true, onClose: () => {} }
		});
		const body = container.querySelector('[data-body-editor]');
		await vi.waitFor(() => expect(document.activeElement).toBe(body));
	});

	it('leaves the caret in the title when the writer goes there as the note opens', async () => {
		notesStore.notes = [note({ id: 'note-1', body: 'hello' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', autofocusBody: true, onClose: () => {} }
		});
		const body = container.querySelector('[data-body-editor]');
		const title = container.querySelector<HTMLTextAreaElement>('[data-note-title]')!;
		await vi.waitFor(() => expect(document.activeElement).toBe(body));
		title.focus();
		// The note asks for its body once more, 50 ms after it opens.
		await new Promise((resolve) => setTimeout(resolve, 120));
		expect(document.activeElement).toBe(title);
	});
});

describe('NoteEditor task focus', () => {
	it('keeps the outer page anchored while the note body owns scrolling', () => {
		notesStore.notes = [note()];
		render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
	});

	it('focuses a scrolled task without resetting the note body', async () => {
		notesStore.notes = [
			note({ body: Array.from({ length: 30 }, (_, index) => `[ ] Task ${index}`).join('\n') })
		];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const scroller = container.querySelector('.scrollable') as HTMLElement;
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const task = [...container.querySelectorAll('[data-task-row] [data-line-text]')].at(
			-1
		) as HTMLElement;
		scroller.scrollTop = 640;

		dispatchTouchPointer(task, 'pointerdown');
		dispatchTouchPointer(task, 'pointerup');

		expect(document.activeElement).toBe(editor);
		expect(scroller.scrollTop).toBe(640);
	});

	it('moves task focus to where a tap put the caret, and only after it did', async () => {
		notesStore.notes = [note({ body: '[ ] First task\n[ ] Last task' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const tasks = container.querySelectorAll('[data-task-row] [data-line-text]');
		const focusedTask = () =>
			container.querySelector('[data-focus-group] [data-line-text]')?.textContent;
		editor.focus();
		setCaret(tasks[0], 2);
		await fireEvent.click(tasks[0]);
		expect(focusedTask()).toBe('First task');

		dispatchTouchPointer(tasks[1], 'pointerdown', { clientY: 80 });
		dispatchTouchPointer(tasks[1], 'pointerup', { clientY: 82 });
		await tick();
		// Reflowing the rows now would move the tap onto another row.
		expect(focusedTask()).toBe('First task');

		// The browser places the caret; no click follows in a focused editing host.
		setCaret(tasks[1], 2);
		await vi.waitFor(() => expect(focusedTask()).toBe('Last task'));
		expect(document.activeElement).toBe(editor);
	});

	it('keeps one native editing host when focus chrome moves between tasks', async () => {
		notesStore.notes = [note({ body: '[ ] First task\n[ ] Last task' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const scroller = container.querySelector('.scrollable') as HTMLElement;
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const tasks = container.querySelectorAll('[data-task-row] [data-line-text]');
		scroller.scrollTop = 640;
		editor.focus();
		setCaret(tasks[0], 4);
		await fireEvent.click(tasks[1]);

		expect(document.activeElement).toBe(editor);
		expect(container.querySelectorAll('[contenteditable="plaintext-only"]')).toHaveLength(1);
		expect(scroller.scrollTop).toBe(640);
	});

	it('moves an active edge task into the note body safe area before native caret placement', () => {
		notesStore.notes = [note({ body: '[ ] Edge task' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const scroller = container.querySelector('.scrollable') as HTMLElement;
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const task = container.querySelector('[data-task-row] [data-line-text]') as HTMLElement;
		scroller.scrollTop = 500;
		Object.defineProperty(scroller, 'getBoundingClientRect', {
			configurable: true,
			value: () => ({ top: 100, bottom: 500, left: 0, right: 300, width: 300, height: 400 })
		});
		Object.defineProperty(task, 'getBoundingClientRect', {
			configurable: true,
			value: () => {
				const top = 490 - (scroller.scrollTop - 500);
				return { top, bottom: top + 24, left: 0, right: 300, width: 300, height: 24 };
			}
		});
		editor.focus();

		dispatchTouchPointer(task, 'pointerdown', { clientY: 499 });
		const taskTap = dispatchTouchPointer(task, 'pointerup', { clientY: 499 });

		expect(taskTap.defaultPrevented).toBe(false);
		expect(document.activeElement).toBe(editor);
		expect(scroller.scrollTop).toBeGreaterThan(500);
		expect(window.scrollTo).toHaveBeenLastCalledWith(0, 0);
	});

	it('does not change task focus when a touch becomes a note-body scroll', () => {
		notesStore.notes = [note({ body: '[ ] First task\n[ ] Last task' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const scroller = container.querySelector('.scrollable') as HTMLElement;
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const tasks = container.querySelectorAll('[data-task-row] [data-line-text]');
		editor.focus();
		setCaret(tasks[0], 4);

		dispatchTouchPointer(tasks[1], 'pointerdown', { clientY: 300 });
		scroller.scrollTop = 40;
		dispatchTouchPointer(tasks[1], 'pointermove', { clientY: 250 });
		dispatchTouchPointer(tasks[1], 'pointerup', { clientY: 250 });

		expect(document.activeElement).toBe(editor);
		expect(scroller.scrollTop).toBe(40);
	});

	it('does not cancel touch movement at the note body boundary', () => {
		notesStore.notes = [note()];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const scroller = container.querySelector('.scrollable') as HTMLElement;
		Object.defineProperties(scroller, {
			scrollHeight: { configurable: true, value: 1_000 },
			clientHeight: { configurable: true, value: 300 }
		});
		scroller.scrollTop = 700;
		const move = new Event('touchmove', { bubbles: true, cancelable: true });
		scroller.dispatchEvent(move);

		expect(move.defaultPrevented).toBe(false);
	});

	it('keeps the native task field and caret when focus styling opens', async () => {
		notesStore.notes = [note({ body: '[ ] Avocados\n  [ ] tes\n[ ] Dark chocolate' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const chocolate = [...container.querySelectorAll('[data-task-row] [data-line-text]')].find(
			(el) => el.textContent === 'Dark chocolate'
		) as HTMLElement;
		editor.focus();
		setCaret(chocolate, 4);
		await fireEvent.click(chocolate);
		await tick();

		const renderedChocolate = [
			...container.querySelectorAll('[data-task-row] [data-line-text]')
		].find((el) => el.textContent === 'Dark chocolate') as HTMLElement;
		expect(renderedChocolate).toBe(chocolate);
		expect(document.activeElement).toBe(editor);
		expect(window.getSelection()?.anchorOffset).toBe(4);
		expect(window.getSelection()?.focusOffset).toBe(4);
	});

	it('drops the focused task group when clicking elsewhere in the note', async () => {
		notesStore.notes = [note({ body: '[ ] Avocados\n  [ ] tes\n[ ] Dark chocolate' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const avocados = [...container.querySelectorAll('[data-task-row] [data-line-text]')].find(
			(el) => el.textContent === 'Avocados'
		) as HTMLElement;
		editor.focus();
		setCaret(avocados, 4);
		await fireEvent.click(avocados);
		await tick();

		expect(container.querySelector('[data-focus-group]')).not.toBeNull();
		expect(container.querySelector('[data-task-level]')).toBeNull();

		const scroller = container.querySelector('.scrollable') as HTMLElement;
		await fireEvent.click(scroller);
		await tick();

		expect(container.querySelector('[data-focus-group]')).toBeNull();
	});

	it('only toggles a checkbox without activating task focus or moving the note body', async () => {
		notesStore.notes = [note({ body: '[ ] Avocados\n  [ ] tes\n[ ] Dark chocolate' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const scroller = container.querySelector('.scrollable') as HTMLElement;
		const toggle = container.querySelector('[data-checklist-toggle]') as HTMLInputElement;
		scroller.scrollTop = 640;
		editor.focus();

		const pointerDown = dispatchTouchPointer(toggle, 'pointerdown');
		dispatchTouchPointer(toggle, 'pointerup');
		await fireEvent.click(toggle);
		await tick();

		expect(pointerDown.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(editor);
		expect(scroller.scrollTop).toBe(640);
		expect(container.querySelector('[data-focus-group]')).toBeNull();
		expect(toggle.checked).toBe(true);
	});

	it('shows restore, archive, and permanently delete for a trashed note', async () => {
		const restore = vi.spyOn(notesStore, 'restoreNote').mockImplementation(() => {});
		const restoreToArchive = vi.spyOn(notesStore, 'restoreToArchive').mockImplementation(() => {});
		const deleteForever = vi
			.spyOn(notesStore, 'deleteNoteForever')
			.mockImplementation(async () => {});
		const openTrashed = () => {
			notesStore.notes = [note({ trashed: true, trashedAt: 1 })];
			const onClose = vi.fn();
			return { ...render(NoteEditor, { props: { noteId: 'note-1', onClose } }), onClose };
		};

		const first = openTrashed();
		expect(first.getByRole('button', { name: 'Restore' })).toBeTruthy();
		expect(first.getByRole('button', { name: 'Archive' })).toBeTruthy();
		expect(first.getByRole('button', { name: 'Delete forever' })).toBeTruthy();
		expect(first.queryByRole('button', { name: 'Pin' })).toBeNull();
		expect(first.queryByRole('button', { name: 'Reminder' })).toBeNull();
		expect(first.queryByRole('button', { name: 'Hide preview' })).toBeNull();

		await fireEvent.click(first.getByRole('button', { name: 'Restore' }));
		expect(restore).toHaveBeenCalledWith('note-1');
		expect(first.onClose).toHaveBeenCalledOnce();
		first.unmount();

		const second = openTrashed();
		await fireEvent.click(second.getByRole('button', { name: 'Archive' }));
		expect(restoreToArchive).toHaveBeenCalledWith('note-1');
		expect(second.onClose).toHaveBeenCalledOnce();
		second.unmount();

		const third = openTrashed();
		await fireEvent.click(third.getByRole('button', { name: 'Delete forever' }));
		expect(deleteForever).toHaveBeenCalledWith('note-1');
		expect(third.onClose).toHaveBeenCalledOnce();
	});

	it('shows only restore and delete for an archived note', async () => {
		const toggleArchive = vi.spyOn(notesStore, 'toggleArchive').mockImplementation(() => {});
		const trashNote = vi.spyOn(notesStore, 'trashNote').mockImplementation(() => {});
		const openArchived = () => {
			notesStore.notes = [note({ archived: true })];
			const onClose = vi.fn();
			return { ...render(NoteEditor, { props: { noteId: 'note-1', onClose } }), onClose };
		};

		const first = openArchived();
		expect(first.getByRole('button', { name: 'Restore' })).toBeTruthy();
		expect(first.getByRole('button', { name: 'Move to trash' })).toBeTruthy();
		expect(first.queryByRole('button', { name: 'Archive' })).toBeNull();
		expect(first.queryByRole('button', { name: 'Pin' })).toBeNull();
		expect(first.queryByRole('button', { name: 'Reminder' })).toBeNull();
		expect(first.queryByRole('button', { name: 'Hide preview' })).toBeNull();

		await fireEvent.click(first.getByRole('button', { name: 'Restore' }));
		expect(toggleArchive).toHaveBeenCalledWith('note-1');
		expect(first.onClose).toHaveBeenCalledOnce();
		first.unmount();

		const second = openArchived();
		await fireEvent.click(second.getByRole('button', { name: 'Move to trash' }));
		expect(trashNote).toHaveBeenCalledWith('note-1');
		expect(second.onClose).toHaveBeenCalledOnce();
	});

	it('Restore on an archived note can be undone after the note closes', async () => {
		notesStore.notes = [note({ archived: true })];
		const onClose = vi.fn();
		const { getByRole, unmount } = render(NoteEditor, { props: { noteId: 'note-1', onClose } });

		await fireEvent.click(getByRole('button', { name: 'Restore' }));
		await vi.waitFor(() => expect(onClose).toHaveBeenCalled());

		expect(notesStore.notes[0].archived).toBe(false);
		expect(actionUndo.bar).toBe('Note restored');

		unmount();
		pressUndo();
		expect(notesStore.notes[0].archived).toBe(true);
	});

	it('Archive on a trashed note can be undone after the note closes', async () => {
		notesStore.notes = [note({ trashed: true, trashedAt: 1 })];
		const onClose = vi.fn();
		const { getByRole, unmount } = render(NoteEditor, { props: { noteId: 'note-1', onClose } });

		await fireEvent.click(getByRole('button', { name: 'Archive' }));
		await vi.waitFor(() => expect(onClose).toHaveBeenCalled());

		expect(notesStore.notes[0]).toMatchObject({ trashed: false, archived: true });
		expect(actionUndo.bar).toBe('Note archived');

		unmount();
		pressUndo();
		expect(notesStore.notes[0]).toMatchObject({ trashed: true, trashedAt: 1, archived: false });
	});

	it('drops task focus when the editor loses focus and the keyboard is dismissed', async () => {
		notesStore.notes = [note({ body: '[ ] Avocados\n  [ ] tes' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const task = container.querySelector('[data-task-row] [data-line-text]') as HTMLElement;
		editor.focus();
		setCaret(task, 4);
		await fireEvent.click(task);
		await tick();

		expect(container.querySelector('[data-focus-group]')).not.toBeNull();
		editor.blur();
		await tick();

		expect(container.querySelector('[data-focus-group]')).toBeNull();
	});

	it('blurs the body when empty editor chrome is tapped, then focuses it from an idle tap', async () => {
		notesStore.notes = [note({ body: 'Plain note' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const scroller = container.querySelector('.scrollable') as HTMLElement;
		// A person taps only after the note has painted.
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		editor.focus();

		await fireEvent.click(scroller);
		expect(document.activeElement).not.toBe(editor);

		await fireEvent.click(scroller);
		await tick();
		expect(document.activeElement).toBe(editor);
	});

	it('presses a touched footer button on release, before the keyboard can move it', async () => {
		notesStore.notes = [note({ body: 'Plain note' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const color = container.querySelector(
			'footer button[aria-label="Colour"]'
		) as HTMLButtonElement;
		editor.focus();

		// A finger that slid off the button, or a touch that scrolled, is not a press.
		const slipped = releaseTouch(color, { clientX: 100, clientY: 0 });
		const scrolled = releaseTouch(color, { clientX: 0, clientY: 0 }, false);
		await tick();
		expect(slipped.defaultPrevented).toBe(false);
		expect(scrolled.defaultPrevented).toBe(false);
		expect(container.querySelector('[data-editor-popup]')).toBeNull();

		const released = releaseTouch(color, { clientX: 0, clientY: 0 });
		await tick();
		expect(released.defaultPrevented).toBe(true);
		expect(container.querySelector('[data-editor-popup]')).not.toBeNull();
		expect(document.activeElement).toBe(editor);
	});

	it('holds the keyboard frame from the attach press until the picker closes', () => {
		notesStore.notes = [note({ body: 'Plain note' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const attach = container.querySelector(
			'footer button[aria-label="Attach"]'
		) as HTMLButtonElement;
		keyboardFrame.holds = 0;
		keyboardFrame.releases = 0;

		releaseTouch(attach, { clientX: 0, clientY: 0 });
		expect(keyboardFrame).toEqual({ holds: 1, releases: 0 });

		const input = document.body.querySelector('input[type="file"]') as HTMLInputElement;
		input.dispatchEvent(new Event('cancel'));
		expect(keyboardFrame).toEqual({ holds: 1, releases: 1 });
	});

	it('opens the attach picker under its button and keeps the keyboard', async () => {
		notesStore.notes = [note({ body: 'Plain note' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const attach = container.querySelector(
			'footer button[aria-label="Attach"]'
		) as HTMLButtonElement;
		vi.spyOn(attach, 'getBoundingClientRect').mockReturnValue({
			left: 24,
			top: 600,
			width: 40,
			height: 36,
			right: 64,
			bottom: 636,
			x: 24,
			y: 600,
			toJSON: () => ({})
		});
		editor.focus();

		releaseTouch(attach, { clientX: 30, clientY: 610 });

		const input = document.body.querySelector('input[type="file"]') as HTMLInputElement;
		expect(input).not.toBeNull();
		expect([input.style.left, input.style.top, input.style.width, input.style.height]).toEqual([
			'24px',
			'600px',
			'40px',
			'36px'
		]);
		expect(document.activeElement).toBe(editor);
		input.remove();
	});

	it('leaves focus in the body while the palette is open over the software keyboard', async () => {
		notesStore.notes = [note({ body: 'Plain note' })];
		document.documentElement.classList.add('keyboard-open');
		try {
			const { container } = render(NoteEditor, {
				props: { noteId: 'note-1', onClose: () => {} }
			});
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			const color = container.querySelector(
				'footer button[aria-label="Colour"]'
			) as HTMLButtonElement;
			editor.focus();

			releaseTouch(color, { clientX: 0, clientY: 0 });
			await tick();
			await new Promise((resolve) => requestAnimationFrame(resolve));
			await new Promise((resolve) => setTimeout(resolve, 20));
			const popup = container.querySelector('[data-editor-popup]');
			expect(popup).not.toBeNull();
			expect(document.activeElement).toBe(editor);

			await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
			await tick();
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(container.querySelector('[data-editor-popup]')).toBeNull();
			expect(document.activeElement).toBe(editor);
		} finally {
			document.documentElement.classList.remove('keyboard-open');
		}
	});

	it('leaves focus in the body while the Share menu is open over the software keyboard', async () => {
		notesStore.notes = [note({ body: 'Plain note' })];
		document.documentElement.classList.add('keyboard-open');
		const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
		try {
			const { container, getByRole, findByRole } = render(NoteEditor, {
				props: { noteId: 'note-1', onClose: () => {} }
			});
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			editor.focus();
			const blurred = vi.fn();
			editor.addEventListener('blur', blurred);

			releaseTouch(getByRole('button', { name: 'Share' }), { clientX: 0, clientY: 0 });
			const menu = await findByRole('menu', { name: 'Share' });
			await settle();
			expect(menu.dataset.state).toBe('open');
			expect(document.activeElement).toBe(editor);

			await fireEvent.keyDown(editor, { key: 'Escape' });
			await vi.waitFor(() => expect(menu.dataset.state).toBe('closed'));
			await settle();
			expect(document.activeElement).toBe(editor);
			expect(blurred).not.toHaveBeenCalled();
		} finally {
			document.documentElement.classList.remove('keyboard-open');
		}
	});

	it('goes back to the field written in after a colour chosen with a mouse, and to the button after a touch or a key', async () => {
		notesStore.notes = [note()];
		const { container } = render(NoteEditor, { noteId: 'note-1', onClose: () => {} });
		const field = container.querySelector<HTMLElement>('[data-note-title]')!;
		const colour = container.querySelector<HTMLElement>('button[aria-label="Colour"]')!;
		const closePalette = async () => {
			await waitFor(() =>
				expect(document.querySelector('[aria-label="Colour"][role="dialog"]')).toBeTruthy()
			);
			await new Promise((done) => setTimeout(done, 50));
			await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
			await waitFor(() =>
				expect(document.querySelector('[aria-label="Colour"][role="dialog"]')).toBeNull()
			);
		};
		field.focus();
		await fireEvent.pointerDown(colour, { pointerType: 'mouse' });
		colour.focus();
		await fireEvent.click(colour);
		await closePalette();
		await waitFor(() => expect(document.activeElement).toBe(field));

		// A finger may find the keyboard put away and the field still focused.
		field.focus();
		await fireEvent.pointerDown(colour, { pointerType: 'touch' });
		colour.focus();
		await fireEvent.click(colour);
		await closePalette();
		await waitFor(() => expect(document.activeElement).toBe(colour));

		await fireEvent.keyDown(colour, { key: 'Enter' });
		await fireEvent.click(colour);
		await closePalette();
		await waitFor(() => expect(document.activeElement).toBe(colour));
	});

	it('applies a touched color without dismissing the keyboard', async () => {
		notesStore.notes = [note({ body: 'Plain note' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const color = container.querySelector(
			'footer button[aria-label="Colour"]'
		) as HTMLButtonElement;
		editor.focus();

		const pointerDown = dispatchTouchPointer(color, 'pointerdown');
		expect(pointerDown.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(editor);

		await fireEvent.click(color);
		await tick();
		const popup = container.querySelector('[data-editor-popup]') as HTMLElement;
		expect(popup).not.toBeNull();
		expect(document.activeElement).toBe(editor);
		expect(editor.closest('[role="dialog"]')?.classList.contains('editor-caret-hidden')).toBe(true);

		const yellow = popup.querySelector('button[aria-label="Yellow"]') as HTMLButtonElement;
		const palettePointerDown = dispatchTouchPointer(yellow, 'pointerdown');
		expect(palettePointerDown.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(editor);

		await fireEvent.click(yellow);
		await tick();
		expect(container.querySelector('[data-editor-popup]')).toBeNull();
		expect(document.activeElement).toBe(editor);
		expect(notesStore.notes[0].color).toBe('yellow');
		expect(editor.closest('[role="dialog"]')?.classList.contains('editor-caret-hidden')).toBe(
			false
		);
	});

	it('handles label buttons on the first touch without dismissing the keyboard', async () => {
		notesStore.notes = [note({ body: 'Plain note' })];
		notesStore.labels = [{ id: 'label-1', name: 'Work', createdAt: 1, updatedAt: 1 }];
		vi.spyOn(notesStore, 'toggleLabel').mockImplementation((noteId, labelId) => {
			notesStore.notes = notesStore.notes.map((item) =>
				item.id === noteId
					? {
							...item,
							labels: item.labels.includes(labelId)
								? item.labels.filter((id) => id !== labelId)
								: [...item.labels, labelId]
						}
					: item
			);
		});
		vi.spyOn(notesStore, 'createLabel').mockImplementation((name) => {
			const label = { id: 'label-2', name: name.trim(), createdAt: 2, updatedAt: 2 };
			notesStore.labels = [...notesStore.labels, label];
			return label;
		});
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const labels = container.querySelector(
			'footer button[aria-label="Labels"]'
		) as HTMLButtonElement;
		editor.focus();

		dispatchTouchPointer(labels, 'pointerdown');
		await fireEvent.click(labels);
		await tick();
		const popup = container.querySelector('[data-editor-popup]') as HTMLElement;
		const work = popup.querySelector('[data-part="label"]') as HTMLElement;
		const labelPointerDown = dispatchTouchPointer(work, 'pointerdown');
		expect(labelPointerDown.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(editor);

		await fireEvent.click(work);
		await tick();
		expect(notesStore.notes[0].labels).toContain('label-1');
		expect(document.activeElement).toBe(editor);

		const input = popup.querySelector(
			'input[placeholder="Search or create a label…"]'
		) as HTMLInputElement;
		expect(dispatchTouchPointer(input, 'pointerdown').defaultPrevented).toBe(false);
		input.focus();
		await fireEvent.input(input, { target: { value: 'Personal' } });
		await tick();
		const create = popup.querySelector('button[aria-label="Create label"]') as HTMLButtonElement;
		const createPointerDown = dispatchTouchPointer(create, 'pointerdown');
		expect(createPointerDown.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(input);

		await fireEvent.click(create);
		await tick();
		const personal = notesStore.labels.find((label) => label.name === 'Personal');
		expect(personal).toBeDefined();
		expect(notesStore.notes[0].labels).toContain(personal?.id);
		expect(document.activeElement).toBe(input);
	});

	it('presses a label once from a touch release in the label popup', async () => {
		notesStore.notes = [note({ body: 'Plain note' })];
		notesStore.labels = [{ id: 'label-1', name: 'Work', createdAt: 1, updatedAt: 1 }];
		vi.spyOn(notesStore, 'toggleLabel').mockImplementation((noteId, labelId) => {
			notesStore.notes = notesStore.notes.map((item) =>
				item.id === noteId
					? {
							...item,
							labels: item.labels.includes(labelId)
								? item.labels.filter((id) => id !== labelId)
								: [...item.labels, labelId]
						}
					: item
			);
		});
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		await fireEvent.click(
			container.querySelector('footer button[aria-label="Labels"]') as HTMLButtonElement
		);
		await tick();
		const popup = container.querySelector('[data-editor-popup]') as HTMLElement;
		const work = popup.querySelector('[data-part="label"]') as HTMLElement;

		// The popup's positioner and the menu inside it both press on a release.
		let clicks = 0;
		work.addEventListener('click', () => (clicks += 1));
		releaseTouch(work, { clientX: 0, clientY: 0 });
		await tick();
		expect(clicks).toBe(1);
		expect(notesStore.notes[0].labels).toEqual(['label-1']);
	});

	it('takes the first Escape in the labels to clear what was typed, the next to close them', async () => {
		notesStore.notes = [note({ body: 'Plain note' })];
		notesStore.labels = [{ id: 'label-1', name: 'Work', createdAt: 1, updatedAt: 1 }];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const popup = () => container.querySelector('[data-editor-popup]');
		await fireEvent.click(container.querySelector('footer button[aria-label="Labels"]')!);
		await vi.waitFor(() => expect(popup()).not.toBeNull());
		const dialog = popup()!;
		// The dialog listens for Escape once it is up.
		await new Promise((resolve) => setTimeout(resolve, 20));
		const query = dialog.querySelector<HTMLInputElement>('input:not([type=checkbox])')!;
		await fireEvent.input(query, { target: { value: 'Wo' } });
		await fireEvent.keyDown(query, { key: 'Escape' });
		expect(query.value).toBe('');
		expect(popup()).not.toBeNull();

		// A ticked checkbox has a value of its own, and nothing to clear.
		const box = dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!;
		await fireEvent.click(box);
		await fireEvent.keyDown(box, { key: 'Escape' });
		await vi.waitFor(() => expect(popup()).toBeNull());
	});

	it('creates and assigns the first label on the first touch', async () => {
		notesStore.notes = [note({ body: 'Plain note' })];
		notesStore.labels = [];
		vi.spyOn(notesStore, 'toggleLabel').mockImplementation((noteId, labelId) => {
			notesStore.notes = notesStore.notes.map((item) =>
				item.id === noteId ? { ...item, labels: [...item.labels, labelId] } : item
			);
		});
		vi.spyOn(notesStore, 'createLabel').mockImplementation((name) => {
			const label = { id: 'label-1', name: name.trim(), createdAt: 1, updatedAt: 1 };
			notesStore.labels = [label];
			return label;
		});
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const labels = container.querySelector(
			'footer button[aria-label="Labels"]'
		) as HTMLButtonElement;
		editor.focus();

		dispatchTouchPointer(labels, 'pointerdown');
		await fireEvent.click(labels);
		await tick();
		const popup = container.querySelector('[data-editor-popup]') as HTMLElement;
		const input = popup.querySelector(
			'input[placeholder="Search or create a label…"]'
		) as HTMLInputElement;
		expect(dispatchTouchPointer(input, 'pointerdown').defaultPrevented).toBe(false);
		input.focus();
		await fireEvent.input(input, { target: { value: 'First label' } });
		await tick();
		const create = popup.querySelector('button[aria-label="Create label"]') as HTMLButtonElement;
		expect(create.disabled).toBe(false);

		const pointerDown = dispatchTouchPointer(create, 'pointerdown');
		expect(pointerDown.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(input);
		await fireEvent.click(create);
		await tick();

		expect(notesStore.labels).toEqual([
			expect.objectContaining({ id: 'label-1', name: 'First label' })
		]);
		expect(notesStore.notes[0].labels).toContain('label-1');
		expect(document.activeElement).toBe(input);
	});

	it('renders all footer action buttons', () => {
		notesStore.notes = [note({ body: 'Plain note' })];
		const { getByRole, container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		expect(getByRole('button', { name: 'Attach' })).toBeTruthy();
		expect(getByRole('button', { name: 'New drawing' })).toBeTruthy();
		expect(getByRole('button', { name: 'Labels' })).toBeTruthy();
		expect(getByRole('button', { name: 'Colour' })).toBeTruthy();
		expect(getByRole('button', { name: 'Share' })).toBeTruthy();
		expect(getByRole('button', { name: 'Archive' })).toBeTruthy();
		expect(getByRole('button', { name: 'Move to trash' })).toBeTruthy();
		const footer = container.querySelector('footer');
		expect(footer).toBeTruthy();
	});
});

describe('NoteEditor share menu', () => {
	const workspace = { id: 'ws-1', name: 'Home', syncKey: 'A'.repeat(43), createdAt: 1 };

	afterEach(() => {
		delete (navigator as { share?: unknown }).share;
		saveFile.mockClear();
	});

	/** Ark selects a menu item from a press followed by a click. */
	async function choose(item: Element) {
		await fireEvent.pointerDown(item, { pointerType: 'mouse' });
		await fireEvent.click(item);
	}

	async function openShareMenu() {
		vi.spyOn(syncStore, 'activeProfile', 'get').mockReturnValue(workspace);
		notesStore.notes = [note()];
		const view = render(NoteEditor, { props: { noteId: 'note-1', onClose: () => {} } });
		await fireEvent.click(view.getByRole('button', { name: 'Share' }));
		await tick();
		return view;
	}

	it('opens the share menu from a touch release', async () => {
		vi.spyOn(syncStore, 'activeProfile', 'get').mockReturnValue(workspace);
		notesStore.notes = [note()];
		const { findByRole, getByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		releaseTouch(getByRole('button', { name: 'Share' }), { clientX: 0, clientY: 0 });

		expect(await findByRole('menu', { name: 'Share' })).toBeTruthy();
	});

	it('shares only a link to the note through the system share sheet', async () => {
		const share = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, 'share', { configurable: true, value: share });
		const { findByRole } = await openShareMenu();

		await choose(await findByRole('menuitem', { name: 'Share note' }));

		await vi.waitFor(() => expect(share).toHaveBeenCalledOnce());
		const link = new URL(share.mock.calls[0][0].url);
		expect(share.mock.calls[0][0]).toEqual({ url: expect.any(String) });
		expect(readNoteLink(link)).toEqual({
			noteId: 'note-1',
			workspaceTag: workspaceLinkTag(workspace)
		});
	});

	it('copies the link where there is no share sheet, and still copies the note text', async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
		const { container, findByRole, getByRole } = await openShareMenu();

		await choose(await findByRole('menuitem', { name: 'Copy link' }));
		await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce());
		expect(readNoteLink(new URL(writeText.mock.calls[0][0]))?.noteId).toBe('note-1');

		// The button only swaps its icon, so a screen reader is told.
		await vi.waitFor(() =>
			expect(container.querySelector('p[aria-live="polite"]')?.textContent).toBe('Copied')
		);

		await fireEvent.click(getByRole('button', { name: 'Share' }));
		await choose(await findByRole('menuitem', { name: 'Copy note' }));
		await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
		expect(writeText.mock.calls[1][0]).toContain('Oat milk');
	});

	it('copies a note with a photo as HTML and text in one clipboard item', async () => {
		const png = 'data:image/png;base64,iVBORw0KGgo=';
		const items: { data: Record<string, Blob | PromiseLike<Blob | string> | string> }[] = [];
		const write = vi.fn(async (written: typeof items) => {
			items.push(...written);
		});
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: { write, writeText: vi.fn() }
		});
		vi.stubGlobal(
			'ClipboardItem',
			class {
				constructor(public data: Record<string, Blob | PromiseLike<Blob | string> | string>) {}
			}
		);
		vi.spyOn(syncStore, 'activeProfile', 'get').mockReturnValue(workspace);
		notesStore.notes = [
			note({
				images: [{ id: 'img-1', mime: 'image/png', dataUrl: png, name: 'milk.png', createdAt: 1 }]
			})
		];
		const view = render(NoteEditor, { props: { noteId: 'note-1', onClose: () => {} } });
		await fireEvent.click(view.getByRole('button', { name: 'Share' }));
		await tick();

		await choose(await view.findByRole('menuitem', { name: 'Copy note' }));

		await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
		expect(Object.keys(items[0].data)).toEqual(['text/html', 'text/plain']);
		const html = await items[0].data['text/html'];
		const fragment = document.createElement('template');
		fragment.innerHTML = await (html as Blob).text();
		const image = fragment.content.querySelector('img');
		expect(image?.getAttribute('src')).toBe(png);
		expect(image?.getAttribute('alt')).toBe('milk.png');
		expect(image?.getAttribute('data-scrapscache-photo-id')).toBe('img-1');
		expect(fragment.content.querySelector('[data-scrapscache-note]')).not.toBeNull();
		vi.unstubAllGlobals();
	});

	it('exports the note as a Markdown file', async () => {
		const { findByRole } = await openShareMenu();

		await choose(await findByRole('menuitem', { name: 'Export as Markdown' }));

		await vi.waitFor(() => expect(saveFile).toHaveBeenCalledOnce());
		const [file, name] = saveFile.mock.calls[0];
		expect(file).toBeInstanceOf(File);
		expect((file as File).name).toBe('Groceries.md');
		expect(name).toBe('Groceries.md');
		expect(await file.text()).toBe('# Groceries\n\n- [ ] Oat milk\n');
	});

	it('exports what is on screen, not the saved copy', async () => {
		vi.spyOn(syncStore, 'activeProfile', 'get').mockReturnValue(workspace);
		notesStore.notes = [note()];
		const { container, findByRole, getByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});
		await fireEvent.input(container.querySelector('textarea[placeholder="Title"]')!, {
			target: { value: 'Weekend' }
		});
		expect(notesStore.notes[0].title).toBe('Groceries');

		await fireEvent.click(getByRole('button', { name: 'Share' }));
		await choose(await findByRole('menuitem', { name: 'Export as Markdown' }));

		await vi.waitFor(() => expect(saveFile).toHaveBeenCalledOnce());
		const [file, name] = saveFile.mock.calls[0];
		expect(name).toBe('Weekend.md');
		expect(await file.text()).toBe('# Weekend\n\n- [ ] Oat milk\n');
	});

	it('says so when an attachment cannot be read', async () => {
		vi.spyOn(syncStore, 'activeProfile', 'get').mockReturnValue(workspace);
		vi.spyOn(notesStore, 'ensureNoteAttachments').mockResolvedValue();
		notesStore.notes = [
			note({
				images: [
					{ id: 'pdf-1', mime: 'application/pdf', dataUrl: '', name: 'list.pdf', createdAt: 1 }
				]
			})
		];
		const { findByRole, findByText, getByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		await fireEvent.click(getByRole('button', { name: 'Share' }));
		await choose(await findByRole('menuitem', { name: 'Export as Markdown' }));

		expect(await findByText('Could not read an attachment for this export.')).toBeTruthy();
		expect(saveFile).not.toHaveBeenCalled();
	});

	it('offers no share menu, and so no export, for an archived note', () => {
		notesStore.notes = [note({ archived: true })];
		const { queryByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		expect(queryByRole('button', { name: 'Share' })).toBeNull();
	});

	it('closes when another footer action opens its own panel', async () => {
		const { getByRole, findByRole, queryByRole } = await openShareMenu();
		await findByRole('menuitem', { name: 'Copy note' });

		await fireEvent.click(getByRole('button', { name: 'Colour' }));

		await vi.waitFor(() => expect(queryByRole('menuitem', { name: 'Copy note' })).toBeNull());
	});
});
