import { fireEvent, render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { relaySync, syncStore } from '#lib/stores/sync.svelte.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import NoteEditor from './NoteEditor.svelte';

function note(partial: Partial<Note> = {}): Note {
	return {
		id: 'note-1',
		title: 'Title',
		body: 'Body',
		color: 'default',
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

/** Replace the stored note the way an applied sync does. */
function receiveSynced(partial: Partial<Note>) {
	notesStore.notes = notesStore.notes.map((item) =>
		item.id === 'note-1' ? { ...item, ...partial, updatedAt: item.updatedAt + 1 } : item
	);
}

function stored(): Note {
	return notesStore.notes.find((item) => item.id === 'note-1')!;
}

function lineTexts(container: HTMLElement): string[] {
	return [...container.querySelectorAll('[data-line-text]')].map((line) =>
		(line.textContent ?? '').replaceAll('\u200b', '')
	);
}

function caretAtEnd(container: HTMLElement) {
	const text = container.querySelector('[data-line-text]')!;
	const range = document.createRange();
	range.selectNodeContents(text);
	range.collapse(false);
	window.getSelection()?.removeAllRanges();
	window.getSelection()?.addRange(range);
}

async function typeBody(container: HTMLElement, text: string) {
	const editor = container.querySelector('[data-body-editor]') as HTMLElement;
	caretAtEnd(container);
	for (const data of text) {
		editor.dispatchEvent(
			new InputEvent('beforeinput', {
				bubbles: true,
				cancelable: true,
				inputType: 'insertText',
				data
			})
		);
	}
	await tick();
}

async function typeTitle(container: HTMLElement, value: string) {
	const title = container.querySelector('textarea[placeholder="Title"]') as HTMLTextAreaElement;
	await fireEvent.input(title, { target: { value } });
}

function openEditor() {
	let close = () => {};
	const view = render(NoteEditor, {
		props: {
			noteId: 'note-1',
			onClose: () => {},
			registerClose: (fn: () => void) => {
				close = fn;
			}
		}
	});
	return { ...view, close: async () => close() };
}

beforeEach(() => {
	vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
	vi.spyOn(notesStore, 'flushNote').mockResolvedValue();
	vi.spyOn(notesStore, 'discardIfEmpty').mockResolvedValue();
	vi.spyOn(syncScheduler, 'flush').mockResolvedValue(false);
	notesStore.notes = [note()];
});

afterEach(() => {
	vi.restoreAllMocks();
	notesStore.notes = [];
});

describe('NoteEditor draft and synced changes', () => {
	it('closes a note that was only read without saving it', async () => {
		// Markdown the editor spells its own way, and a table it would align.
		notesStore.notes = [note({ body: '- [ ] task\n* item\n| a | b |\n|---|---|\n| 1 | 2 |' })];
		const update = vi.spyOn(notesStore, 'updateNote');
		const { container, close } = openEditor();
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;

		editor.focus();
		caretAtEnd(container);
		await fireEvent.blur(editor);
		await close();

		expect(update).not.toHaveBeenCalled();
	});

	it('keeps one history version open until the closing sync has uploaded', async () => {
		const endSession = vi.fn();
		const begin = vi.spyOn(relaySync, 'beginEditSession').mockReturnValue(endSession);
		let finishSync!: (synced: boolean) => void;
		vi.spyOn(syncScheduler, 'flush').mockReturnValue(
			new Promise((resolve) => (finishSync = resolve))
		);
		const { container, close, unmount } = openEditor();
		expect(begin).toHaveBeenCalledWith('note-1');

		await typeBody(container, '!');
		await close();
		unmount();
		expect(endSession).not.toHaveBeenCalled();

		finishSync(true);
		await vi.waitFor(() => expect(endSession).toHaveBeenCalledTimes(1));
	});

	it('saves a pending draft when another note takes its place', async () => {
		// A reminder or a note link opens another note: this editor unmounts with
		// its save timer still pending.
		const { container, unmount } = openEditor();
		await typeTitle(container, 'Edited title');
		await typeBody(container, '!');

		unmount();

		expect(stored().title).toBe('Edited title');
		expect(stored().body).toBe('Body!');
	});

	it('shows a synced edit that arrives while the note is open', async () => {
		const { container } = openEditor();
		receiveSynced({ title: 'Synced title', body: 'Synced body' });
		await tick();

		const title = container.querySelector('textarea[placeholder="Title"]') as HTMLTextAreaElement;
		expect(title.value).toBe('Synced title');
		expect(lineTexts(container)).toEqual(['Synced body']);
	});

	it('keeps the caret in the title by its letter when the title changes elsewhere', async () => {
		const { container } = openEditor();
		const title = container.querySelector('textarea[placeholder="Title"]') as HTMLTextAreaElement;
		title.focus();
		title.setSelectionRange(1, 3, 'backward');
		receiveSynced({ title: 'My Title renamed' });
		await tick();
		await tick();

		expect(title.value).toBe('My Title renamed');
		expect([title.selectionStart, title.selectionEnd, title.selectionDirection]).toEqual([
			4,
			6,
			'backward'
		]);

		// Not focused, the field is not touched: setting a selection would take the focus in Safari.
		title.blur();
		const select = vi.spyOn(title, 'setSelectionRange');
		receiveSynced({ title: 'Again' });
		await tick();
		await tick();
		expect(select).not.toHaveBeenCalled();
	});

	it('saves only the field being typed, keeping a synced edit to another field', async () => {
		const update = vi.spyOn(notesStore, 'updateNote');
		const { container, close } = openEditor();

		await typeTitle(container, 'Local title');
		receiveSynced({ body: 'Synced body' });
		await tick();
		await close();

		expect(update.mock.calls.map(([, patch]) => Object.keys(patch))).toEqual([['title']]);
		expect(stored().title).toBe('Local title');
		expect(stored().body).toBe('Synced body');
	});

	it('keeps body typing over a synced body that arrives mid-edit', async () => {
		const { container, close } = openEditor();

		await typeBody(container, '!');
		receiveSynced({ title: 'Synced title', body: 'Synced body' });
		await tick();
		await close();

		expect(stored().body).toBe('Body!');
		expect(stored().title).toBe('Synced title');
	});

	it('saves text still being composed when the note closes', async () => {
		const { container, close } = openEditor();
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const line = container.querySelector('[data-line-text]') as HTMLElement;
		caretAtEnd(container);

		// An accent or a keyboard prediction: the browser writes it before it is final.
		await fireEvent.compositionStart(editor);
		line.firstChild!.textContent = 'Bodyé';
		await fireEvent.input(editor, { inputType: 'insertCompositionText', isComposing: true });
		await close();

		expect(stored().body).toBe('Bodyé');
	});

	it('writes nothing when a note is opened and closed without edits', async () => {
		const update = vi.spyOn(notesStore, 'updateNote');
		const { close } = openEditor();
		receiveSynced({ body: 'Synced body' });
		await tick();
		await close();

		expect(update).not.toHaveBeenCalled();
		expect(notesStore.flushNote).not.toHaveBeenCalled();
		expect(stored().body).toBe('Synced body');
	});
});
