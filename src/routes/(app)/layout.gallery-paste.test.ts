import { render, screen, waitFor } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as idb from '#lib/db/idb.js';
import type { StoredProfile } from '#lib/profiles.js';
import { composerStore } from '#lib/stores/composer.svelte.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { profileCoordinator } from '#lib/stores/profiles.svelte.js';
import { reminderStore } from '#lib/stores/reminders.svelte.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import { syncStore } from '#lib/stores/sync.svelte.js';
import Layout from './+layout.svelte';

vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	afterNavigate: vi.fn(),
	beforeNavigate: vi.fn()
}));
vi.mock('$app/state', () => ({
	page: { url: new URL('https://scrapscache.com/'), state: {}, params: {}, route: { id: '/' } },
	navigating: { complete: null }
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

	it('saves text with Windows line endings as the app writes them', async () => {
		const { unmount } = render(Layout, { props: { children: empty } });
		await waitFor(() => expect(booted).toHaveBeenCalled());
		document.body
			.appendChild(document.createElement('div'))
			.dispatchEvent(pasteEvent('one\r\ntwo\rthree'));

		expect(pasted('one\ntwo\nthree')).toHaveLength(1);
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

	describe('with photo lines of another note', () => {
		const DATA = 'data:image/webp;base64,YWJj';
		const PASTED = /^Sand\n!\[beach\.webp\]\(photo:(?!beach\))[^)]+\)$/;

		/** Paste on the feed, with the reading of the photo held up until `read` is called. */
		async function pasteHeld() {
			const trip = notesStore.createNote({ title: 'Trip' });
			const image = { id: 'beach', mime: 'image/webp', dataUrl: DATA, name: 'beach.webp' };
			notesStore.updateNote(trip.id, { images: [{ ...image, thumbUrl: DATA, createdAt: 1 }] });
			let read!: () => void;
			const held = new Promise<void>((resolve) => (read = resolve));
			const load = idb.hydrateNoteAttachments;
			vi.spyOn(idb, 'hydrateNoteAttachments').mockImplementationOnce(async (pid, note) => {
				await held;
				return load(pid, note);
			});
			const card = document.body.appendChild(document.createElement('div'));
			card.dispatchEvent(pasteEvent('Sand\n![beach.webp](photo:beach)'));
			await Promise.resolve();
			return read;
		}
		const sand = () => notesStore.notes.filter((note) => PASTED.test(note.body));

		it('opens the new note once the photo is read', async () => {
			const { unmount } = render(Layout, { props: { children: empty } });
			await waitFor(() => expect(booted).toHaveBeenCalled());
			(await pasteHeld())();

			await waitFor(() => expect(sand()).toHaveLength(1));
			expect(sand()[0].images).toHaveLength(1);
			expect(composerStore.draftId).toBe(sand()[0].id);
			unmount();
		});

		it('leaves the note begun meanwhile alone', async () => {
			const { unmount } = render(Layout, { props: { children: empty } });
			await waitFor(() => expect(booted).toHaveBeenCalled());
			const read = await pasteHeld();
			composerStore.open({ body: 'Shopping' });
			const title = screen.getByPlaceholderText('Title', { exact: true });
			title.focus();
			read();

			await waitFor(() => expect(sand()).toHaveLength(1));
			expect(pasted('Shopping').map(({ id }) => id)).toEqual([composerStore.draftId]);
			expect(document.activeElement).toBe(title);
			unmount();
		});

		it('stays in the workspace it was pasted in when that one is left meanwhile', async () => {
			const { unmount } = render(Layout, { props: { children: empty } });
			await waitFor(() => expect(booted).toHaveBeenCalled());
			const from = syncStore.activePid;
			const other: StoredProfile = { id: 'paste-other', name: 'Other', syncKey: '', createdAt: 2 };
			await syncStore.addKeyringEntry(other);
			const read = await pasteHeld();
			const opened = vi.spyOn(composerStore, 'open');
			const switched = profileCoordinator.switchTo(other.id);
			await new Promise((resolve) => setTimeout(resolve, 20));
			read();

			expect(await switched).toEqual({ success: true });
			// Not in a bar that the switch then takes away.
			expect(opened).not.toHaveBeenCalled();
			expect(syncStore.activePid).toBe(other.id);
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(sand()).toEqual([]);
			const bodies = async (pid: string) =>
				(await idb.getAllNotesMetadata(pid)).map((note) => note.body);
			expect((await bodies(from)).filter((body) => PASTED.test(body))).toHaveLength(1);
			expect((await bodies(other.id)).filter((body) => PASTED.test(body))).toEqual([]);
			unmount();
		});
	});
});
