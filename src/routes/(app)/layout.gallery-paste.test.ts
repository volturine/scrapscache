import { render, waitFor } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { reminderStore } from '#lib/stores/reminders.svelte.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import Layout from './+layout.svelte';

vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	afterNavigate: vi.fn(),
	beforeNavigate: vi.fn()
}));
vi.mock('$app/state', () => ({
	page: { url: new URL('https://scrapscache.com/'), state: {}, params: {}, route: { id: '/' } }
}));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));

const empty = createRawSnippet(() => ({ render: () => '<div></div>' }));

function pasteEvent(text: string): ClipboardEvent {
	const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
	Object.defineProperty(event, 'clipboardData', {
		value: { files: [], items: [], getData: () => text }
	});
	return event;
}

/** The notes a paste of `text` started. */
function pasted(text: string) {
	return notesStore.notes.filter((note) => note.body === text);
}

describe('a paste on the gallery', () => {
	let booted: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.spyOn(reminderStore, 'attach').mockReturnValue(() => {});
		booted = vi.spyOn(reminderStore, 'activateProfile').mockResolvedValue();
		vi.spyOn(syncScheduler, 'flush').mockResolvedValue(false);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		notesStore.notes = [];
		document.body.replaceChildren();
	});

	it('starts a note from text pasted outside any field', async () => {
		const { unmount } = render(Layout, { props: { children: empty } });
		await waitFor(() => expect(booted).toHaveBeenCalled());
		const card = document.body.appendChild(document.createElement('div'));

		card.dispatchEvent(pasteEvent('pasted text'));

		expect(pasted('pasted text')).toHaveLength(1);
		unmount();
	});

	it('leaves alone a paste an editor took, even when that editor redrew the row it landed in', async () => {
		const { unmount } = render(Layout, { props: { children: empty } });
		await waitFor(() => expect(booted).toHaveBeenCalled());
		const editor = document.body.appendChild(document.createElement('div'));
		editor.contentEditable = 'true';
		const row = editor.appendChild(document.createElement('span'));
		// The body editor inserts the text itself and redraws the row, so by the time the
		// event reaches the window its target is no longer inside any field.
		editor.addEventListener('paste', (event) => {
			event.preventDefault();
			row.remove();
		});

		row.dispatchEvent(pasteEvent('`x`'));

		expect(pasted('`x`')).toEqual([]);
		unmount();
	});
});
