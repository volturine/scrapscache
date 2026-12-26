import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoteHistoryEntry } from '#lib/historyClient.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { relaySync, syncStore } from '#lib/stores/sync.svelte.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import type { SyncNote } from '#lib/syncRecords.js';
import type { Note } from '#lib/types.js';
import { noteEditorStyles as styles } from '$panda/styles';
import NoteEditor from './NoteEditor.svelte';

const history = vi.hoisted(() => ({
	loadNoteHistory: vi.fn(),
	hydrateHistoryNote: vi.fn()
}));
vi.mock('#lib/historyClient.js', () => history);

function note(partial: Partial<Note> = {}): Note {
	return {
		id: 'note-1',
		title: 'Reading list',
		body: 'Antifragile\nSapiens',
		color: 'blue',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 20,
		reminder: null,
		labels: [],
		...partial
	};
}

function syncNote(partial: Partial<Note> = {}): SyncNote {
	const { images: _images, ...value } = note(partial);
	return value;
}

const earlier: NoteHistoryEntry = {
	historyId: 10,
	savedAt: 10_000,
	note: syncNote({ title: 'Books', body: 'Antifragile', updatedAt: 10 })
};

beforeEach(() => {
	vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
	Element.prototype.scrollIntoView = vi.fn();
	vi.spyOn(syncScheduler, 'flush').mockResolvedValue(true);
	syncStore.account = {
		syncKey: 'test-key',
		accountId: 'test-account',
		authPublicKey: 'test-public',
		pairingCode: 'test-code'
	};
	notesStore.notes = [note()];
	history.loadNoteHistory.mockResolvedValue([earlier]);
	history.hydrateHistoryNote.mockImplementation(async (_account, entry: NoteHistoryEntry) => ({
		note: { ...entry.note, images: [] },
		missingAttachments: 0
	}));
});

afterEach(() => {
	vi.restoreAllMocks();
	syncStore.account = null;
	notesStore.notes = [];
});

describe('NoteEditor time travel', () => {
	it('restores a version in place and keeps editing the restored note', async () => {
		const onClose = vi.fn();
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose }
		});

		const trigger = await waitFor(() => {
			const button = container.querySelector<HTMLButtonElement>('nav button');
			if (!button) throw new Error('rail not rendered');
			return button;
		});
		await fireEvent.click(trigger);
		await fireEvent.click(container.querySelectorAll('[data-history-row]')[1]);
		await waitFor(() => expect(container.querySelector('h1')?.textContent?.trim()).toBe('Books'));

		// Both bar states stay mounted (one inert), so pick each step's button explicitly.
		await fireEvent.click(container.querySelector('[data-history-restore-action="start"]')!);
		await fireEvent.click(container.querySelector('[data-history-restore-action="confirm"]')!);

		await waitFor(() => expect(notesStore.notes[0]).toMatchObject({ title: 'Books' }));
		expect(notesStore.notes[0].body).toBe('Antifragile');
		expect(onClose).not.toHaveBeenCalled();
		await waitFor(() =>
			expect(container.querySelector<HTMLTextAreaElement>('[data-note-title]')?.value).toBe('Books')
		);
		expect(container.querySelector('[data-body-editor]')?.textContent).toContain('Antifragile');
		expect(container.querySelector('[data-body-editor]')?.textContent).not.toContain('Sapiens');
		expect(container.querySelector('[aria-label="Time travel"]')).toBeNull();
	});

	it('keeps room for the rail from the start, whatever the relay answers', async () => {
		let answer: (entries: NoteHistoryEntry[]) => void = () => undefined;
		history.loadNoteHistory.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		const { container } = render(NoteEditor, { props: { noteId: 'note-1', onClose: vi.fn() } });
		const scroller = container.querySelector<HTMLElement>('.scrollable')!;
		const before = scroller.className;
		expect(container.querySelector('nav')).toBeNull();

		answer([earlier]);
		await waitFor(() => expect(container.querySelector('nav')).not.toBeNull());
		expect(scroller.className).toBe(before);
		for (const room of styles.scrollerWithHistory.split(' ')) expect(before).toContain(room);
		// The room may not wait for the rail in the stylesheet either.
		expect(styles.scrollerWithHistory).not.toContain(':has');
	});

	it('cancels the restore question on Escape and on Back, and stays on the version', async () => {
		let dismissLayer: () => boolean = () => false;
		const { container } = render(NoteEditor, {
			props: {
				noteId: 'note-1',
				onClose: vi.fn(),
				registerClose: (_close: () => Promise<void>, dismiss: () => boolean) =>
					(dismissLayer = dismiss)
			}
		});
		const trigger = await waitFor(() => {
			const button = container.querySelector<HTMLButtonElement>('nav button');
			if (!button) throw new Error('rail not rendered');
			return button;
		});
		await fireEvent.click(trigger);
		await fireEvent.click(container.querySelectorAll('[data-history-row]')[1]);
		await waitFor(() => expect(container.querySelector('h1')?.textContent?.trim()).toBe('Books'));

		const action = (name: string) =>
			container.querySelector<HTMLButtonElement>(`[data-history-restore-action="${name}"]`);
		for (const cancel of [
			() => fireEvent.keyDown(document.activeElement!, { key: 'Escape' }),
			() => dismissLayer()
		]) {
			await fireEvent.click(action('start')!);
			expect(action('confirm')).not.toBeNull();
			await cancel();
			await tick();
			expect(action('start')).not.toBeNull();
			expect(container.querySelector('h1')?.textContent?.trim()).toBe('Books');
		}
		dismissLayer();
		await tick();
		expect(container.querySelector('h1')).toBeNull();
	});

	it('shows body changes that sync in while a version is being previewed', async () => {
		const { container, getByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: vi.fn() }
		});
		const trigger = await waitFor(() => {
			const button = container.querySelector<HTMLButtonElement>('nav button');
			if (!button) throw new Error('rail not rendered');
			return button;
		});
		await fireEvent.click(trigger);
		await fireEvent.click(container.querySelectorAll('[data-history-row]')[1]);
		await waitFor(() => expect(container.querySelector('h1')?.textContent?.trim()).toBe('Books'));

		// Another device edits the body while the live editor is not mounted.
		notesStore.notes = [note({ body: 'Antifragile\nSapiens\nDeep Work', updatedAt: 30 })];
		await tick();
		await fireEvent.click(getByRole('button', { name: 'Close time travel' }));

		await waitFor(() =>
			expect(container.querySelector('[data-body-editor]')?.textContent).toContain('Deep Work')
		);
	});

	it('uploads what came before a restore as its own version, then starts a new one', async () => {
		const ends = [vi.fn(), vi.fn()];
		const begin = vi
			.spyOn(relaySync, 'beginEditSession')
			.mockReturnValueOnce(ends[0])
			.mockReturnValueOnce(ends[1]);
		const order: string[] = [];
		vi.spyOn(syncScheduler, 'flush').mockImplementation(async () => {
			order.push('sync');
			return true;
		});
		const update = vi.spyOn(notesStore, 'updateNote');
		update.mockImplementation(() => void order.push('restore'));
		ends[0].mockImplementation(() => order.push('end session'));

		const { container } = render(NoteEditor, { props: { noteId: 'note-1', onClose: vi.fn() } });
		const trigger = await waitFor(() => {
			const button = container.querySelector<HTMLButtonElement>('nav button');
			if (!button) throw new Error('rail not rendered');
			return button;
		});
		await fireEvent.click(trigger);
		await fireEvent.click(container.querySelectorAll('[data-history-row]')[1]);
		await waitFor(() => expect(container.querySelector('h1')?.textContent?.trim()).toBe('Books'));
		await fireEvent.click(container.querySelector('[data-history-restore-action="start"]')!);
		await fireEvent.click(container.querySelector('[data-history-restore-action="confirm"]')!);

		await waitFor(() => expect(order).toContain('restore'));
		expect(order.slice(0, 3)).toEqual(['sync', 'end session', 'restore']);
		expect(begin).toHaveBeenCalledTimes(2);
		expect(ends[1]).not.toHaveBeenCalled();
	});

	it('restores content without moving the note to trash or dropping its secret', async () => {
		notesStore.notes = [note({ secret: true })];
		history.loadNoteHistory.mockResolvedValue([
			{
				historyId: 10,
				savedAt: 10_000,
				// Saved while the note sat in the trash, before it was made secret.
				note: syncNote({
					title: 'Books',
					body: 'Antifragile',
					trashed: true,
					trashedAt: 5,
					updatedAt: 10
				})
			}
		]);
		const { container } = render(NoteEditor, { props: { noteId: 'note-1', onClose: vi.fn() } });
		const trigger = await waitFor(() => {
			const button = container.querySelector<HTMLButtonElement>('nav button');
			if (!button) throw new Error('rail not rendered');
			return button;
		});
		await fireEvent.click(trigger);
		await fireEvent.click(container.querySelectorAll('[data-history-row]')[1]);
		await waitFor(() => expect(container.querySelector('h1')?.textContent?.trim()).toBe('Books'));
		await fireEvent.click(container.querySelector('[data-history-restore-action="start"]')!);
		await fireEvent.click(container.querySelector('[data-history-restore-action="confirm"]')!);

		await waitFor(() => expect(notesStore.notes[0]).toMatchObject({ title: 'Books' }));
		expect(notesStore.notes[0]).toMatchObject({ trashed: false, trashedAt: null, secret: true });
	});

	it('previews a version whose attachments were deleted since, saying so', async () => {
		history.hydrateHistoryNote.mockImplementation(async (_account, entry: NoteHistoryEntry) => ({
			note: { ...entry.note, images: [] },
			missingAttachments: 2
		}));
		const { container } = render(NoteEditor, { props: { noteId: 'note-1', onClose: vi.fn() } });
		const trigger = await waitFor(() => {
			const button = container.querySelector<HTMLButtonElement>('nav button');
			if (!button) throw new Error('rail not rendered');
			return button;
		});
		await fireEvent.click(trigger);
		await fireEvent.click(container.querySelectorAll('[data-history-row]')[1]);

		await waitFor(() =>
			expect(container.querySelector('[data-history-missing]')?.textContent?.trim()).toBe(
				'2 attachments from this version were deleted and are no longer stored.'
			)
		);
	});

	it('returns to the current note without putting a caret in the title', async () => {
		const { container, getByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: vi.fn() }
		});
		const trigger = await waitFor(() => {
			const button = container.querySelector<HTMLButtonElement>('nav button');
			if (!button) throw new Error('rail not rendered');
			return button;
		});
		await fireEvent.click(trigger);
		await fireEvent.click(container.querySelectorAll('[data-history-row]')[1]);
		await waitFor(() => expect(container.querySelector('h1')?.textContent?.trim()).toBe('Books'));
		const close = getByRole('button', { name: 'Close time travel' });
		close.focus();

		await fireEvent.click(close);
		await tick();
		await tick();

		const title = container.querySelector('[data-note-title]');
		expect(title).not.toBeNull();
		expect(document.activeElement).not.toBe(title);
		// The close button left with the preview, so focus stays on the note, not the page.
		expect(document.activeElement).toBe(container.querySelector('[aria-label="Note editor"]'));
	});
});
