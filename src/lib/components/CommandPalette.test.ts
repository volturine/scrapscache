import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { rememberRecentNote } from '#lib/recentNotes.js';
import { composerStore } from '#lib/stores/composer.svelte.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { syncStore } from '#lib/stores/sync.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import BodyEditor from './BodyEditor.svelte';
import CommandPalette from './CommandPalette.svelte';

const navigation = vi.hoisted(() => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/navigation', () => navigation);

const editor = vi.hoisted(() => ({ openNote: vi.fn(), startNewNote: vi.fn(), closeNote: vi.fn() }));
vi.mock('#lib/editorContext.js', () => ({ useEditorActions: () => editor }));

function note(id: string, partial: Partial<Note> = {}): Note {
	return {
		id,
		title: id,
		body: '',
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

const WORKSPACE = 'palette-test';
let previousWorkspace: string;
const onClose = vi.fn();
const onBackup = vi.fn();

function open() {
	render(CommandPalette, { props: { onClose, onBackup } });
	return screen.getByRole('combobox', { name: 'Search notes, labels and actions' });
}

const options = () => screen.getAllByRole('option');
const text = (element: Element) => element.textContent?.replace(/\s+/g, ' ').trim();
const optionText = () => options().map(text);
const group = (name: string) => screen.getByRole('group', { name });

beforeEach(() => {
	previousWorkspace = syncStore.activeId;
	syncStore.activeId = WORKSPACE;
	uiStore.setView('notes');
	notesStore.labels = [
		{ id: 'travel', name: 'Travel', createdAt: 1, updatedAt: 1 },
		{ id: 'work', name: 'Work', createdAt: 1, updatedAt: 1 }
	];
	notesStore.notes = [
		note('Old tram tickets', { body: 'Lisbon, 2024', trashed: true, trashedAt: 2 }),
		note('Lisbon trip ideas', {
			body: '- [ ] Pastéis de Belém\n- [ ] Tram 28 early',
			color: 'blue'
		}),
		note('Passport', { body: 'Renew before January', labels: ['travel'], archived: true }),
		note('Weekly plan', { body: 'Review the PR queue', labels: ['work', 'travel'] }),
		note('', { id: 'untitled', body: '# Groceries\nOat milk' })
	];
});

afterEach(() => {
	localStorage.clear();
	syncStore.activeId = previousWorkspace;
	notesStore.notes = [];
	notesStore.labels = [];
	uiStore.setTheme('system');
	uiStore.layout = 'grid';
	vi.clearAllMocks();
});

describe('CommandPalette with nothing typed', () => {
	it('lists the notes opened last on this device, then the actions', () => {
		rememberRecentNote(WORKSPACE, 'Weekly plan');
		rememberRecentNote(WORKSPACE, 'gone');
		rememberRecentNote(WORKSPACE, 'Passport');
		open();

		expect(
			within(group('Recent'))
				.getAllByRole('option')
				.map((option) => option.textContent)
		).toHaveLength(2);
		expect(optionText().slice(0, 2)).toEqual([
			expect.stringMatching(/^Passport.*Archived$/),
			expect.stringMatching(/^Weekly plan/)
		]);
		const actions = within(group('Actions'))
			.getAllByRole('option')
			.map((option) => text(option));
		expect(actions).toEqual([
			'New note',
			'Go to Reminders',
			'Go to Kanban',
			'Go to Archive',
			'Go to Trash',
			expect.stringMatching(/^Switch to (light|dark) theme$/),
			'Show notes as a list',
			'Back up notes…',
			'Sync settings'
		]);
	});
});

describe('CommandPalette on a phone', () => {
	const desktopMatchMedia = window.matchMedia;
	beforeEach(() => {
		window.matchMedia = (query: string) => ({
			...desktopMatchMedia(query),
			matches: query === '(max-width: 767px)'
		});
	});
	afterEach(() => {
		window.matchMedia = desktopMatchMedia;
	});

	it('opens on the recent notes alone; the actions come with typing', async () => {
		rememberRecentNote(WORKSPACE, 'Weekly plan');
		const field = open();

		expect(optionText()).toEqual([expect.stringMatching(/^Weekly plan/)]);
		expect(screen.queryByRole('group', { name: 'Actions' })).toBeNull();

		await fireEvent.input(field, { target: { value: 'trash' } });
		expect(
			within(group('Actions'))
				.getAllByRole('option')
				.map((option) => text(option))
		).toEqual(['Go to Trash']);
	});

	it('says where recent notes will show before any are opened', () => {
		open();
		expect(screen.queryAllByRole('option')).toHaveLength(0);
		expect(screen.getByText('The notes you open show up here.')).toBeTruthy();
	});
});

describe('CommandPalette search', () => {
	it('finds notes in every place, active first, and marks archived and trashed ones', async () => {
		const field = open();
		await fireEvent.input(field, { target: { value: 'tram' } });

		expect(
			within(group('Notes'))
				.getAllByRole('option')
				.map((o) => text(o))
		).toEqual([
			expect.stringMatching(/^Lisbon trip ideas Tram 28 early$/),
			expect.stringMatching(/^Old tram tickets.*In Trash$/)
		]);
		const marks = [...document.querySelectorAll('mark')].map((mark) => mark.textContent);
		expect(marks).toEqual(['Tram', 'tram']);
	});

	it('offers labels with their note count, and the actions that match', async () => {
		const field = open();
		await fireEvent.input(field, { target: { value: 'tr' } });

		expect(within(group('Labels')).getByRole('option').textContent).toContain(
			'Show the note with this label'
		);
		expect(
			within(group('Actions'))
				.getAllByRole('option')
				.map((o) => text(o))
		).toEqual(['Go to Trash']);
		// A note found by its label says which label.
		await fireEvent.input(field, { target: { value: 'travel' } });
		expect(within(group('Notes')).getAllByRole('option')[0].textContent).toContain('Work · Travel');
	});

	it('titles an untitled note by its first line', async () => {
		const field = open();
		await fireEvent.input(field, { target: { value: 'oat' } });
		expect(text(within(group('Notes')).getByRole('option'))).toBe('Groceries Oat milk');
	});

	it('names a photo by its name, never by the id in its line', async () => {
		const marker = '![beach.webp](photo:358a7e78-b7d9-4670)';
		notesStore.notes = [note('', { body: marker }), note('Trip', { body: marker })];
		const field = open();
		await fireEvent.input(field, { target: { value: 'beach' } });
		expect(optionText().filter((name) => name?.includes('beach'))).toEqual([
			'beach.webp',
			'Trip beach.webp'
		]);
		await fireEvent.input(field, { target: { value: '4670' } });
		expect(screen.queryByText(/beach\.webp/)).toBeNull();
	});

	it('says when nothing matches', async () => {
		const field = open();
		await fireEvent.input(field, { target: { value: 'zzzz' } });
		expect(screen.getByRole('status').textContent).toBe('Nothing matches “zzzz”.');
		expect(screen.queryAllByRole('option')).toHaveLength(0);
	});
});

describe('CommandPalette and a note whose preview is hidden', () => {
	beforeEach(() => {
		notesStore.notes = [
			note('bank', { title: 'Bank', body: 'pass swordfish pear', labels: ['work'], secret: true }),
			note('untitled', { title: '', body: 'door code 9921 pear', secret: true })
		];
	});

	it('shows none of its text among the recent notes', () => {
		rememberRecentNote(WORKSPACE, 'bank');
		rememberRecentNote(WORKSPACE, 'untitled');
		open();
		expect(text(group('Recent'))).toContain('Untitled note');
		expect(text(group('Recent'))).toContain('Bank');
		expect(text(group('Recent'))).not.toMatch(/9921|swordfish/);
	});

	it('is still found by its text, without showing it', async () => {
		await fireEvent.input(open(), { target: { value: 'pear' } });
		const found = within(group('Notes')).getAllByRole('option').map(text);
		expect(found).toEqual(['Bank Preview hidden', 'Untitled note Preview hidden']);
	});
});

describe('CommandPalette with more matches than it shows', () => {
	beforeEach(() => {
		notesStore.notes = Array.from({ length: 12 }, (_, index) => note(`Trip ${index}`));
		notesStore.labels = Array.from({ length: 6 }, (_, index) => ({
			id: `trip-${index}`,
			name: `Trip label ${index}`,
			createdAt: 1,
			updatedAt: 1
		}));
	});
	const rows = (name: string) => within(group(name)).getAllByRole('option').map(text);

	it('says how many there are, and shows them all without closing', async () => {
		const field = open();
		await fireEvent.input(field, { target: { value: 'trip' } });
		expect(rows('Notes')).toHaveLength(9);
		expect(rows('Notes').at(-1)).toBe('Show all 12 notes');
		expect(rows('Labels').at(-1)).toBe('Show all 6 labels');

		for (let step = 0; step < 8; step += 1) await fireEvent.keyDown(field, { key: 'ArrowDown' });
		await fireEvent.keyDown(field, { key: 'Enter' });
		expect(onClose).not.toHaveBeenCalled();
		expect(rows('Notes')).toHaveLength(12);
		expect(rows('Notes').at(-1)).toBe('Trip 11');
		expect(rows('Labels')).toHaveLength(5);

		await fireEvent.input(field, { target: { value: 'tri' } });
		expect(rows('Notes')).toHaveLength(9);
	});

	it('goes back to the top of the list when the query changes', async () => {
		const field = open();
		await fireEvent.input(field, { target: { value: 'trip' } });
		const list = screen.getByRole('listbox').parentElement!;
		list.scrollTop = 120;
		await fireEvent.input(field, { target: { value: 'tri' } });
		expect(list.scrollTop).toBe(0);
	});
});

describe('CommandPalette over a note being written', () => {
	it('puts the caret back where it was, before an entry runs too', async () => {
		const note = render(BodyEditor, { props: { body: 'row 0\nrow 1' } });
		const body = note.container.querySelector<HTMLElement>('[data-body-editor]')!;
		const caret = () => [getSelection()!.anchorNode?.textContent, getSelection()!.anchorOffset];
		const last = body.querySelectorAll('[data-line-text]')[1].firstChild!;
		body.focus();
		getSelection()!.collapse(last, 4);

		const { unmount } = render(CommandPalette, { props: { onClose: () => unmount(), onBackup } });
		const field = screen.getByRole('combobox');
		field.focus();
		getSelection()!.collapse(document.body, 0);
		await fireEvent.input(field, { target: { value: 'as a list' } });
		await fireEvent.keyDown(field, { key: 'Enter' });

		await waitFor(() => expect(uiStore.layout).toBe('list'));
		expect(document.activeElement).toBe(body);
		expect(caret()).toEqual(['row 1', 4]);
	});
});

describe('CommandPalette keyboard and choices', () => {
	it('moves with the arrows, wraps, and opens the note with Enter', async () => {
		const field = open();
		await fireEvent.input(field, { target: { value: 'tram' } });
		const [first, second] = options();
		expect(first.getAttribute('aria-selected')).toBe('true');
		expect(field.getAttribute('aria-activedescendant')).toBe(first.id);

		await fireEvent.keyDown(field, { key: 'ArrowDown' });
		expect(second.getAttribute('aria-selected')).toBe('true');
		expect(field.getAttribute('aria-activedescendant')).toBe(second.id);
		await fireEvent.keyDown(field, { key: 'ArrowDown' });
		await fireEvent.keyDown(field, { key: 'ArrowUp' });
		await fireEvent.keyDown(field, { key: 'ArrowUp' });
		expect(first.getAttribute('aria-selected')).toBe('true');
		await fireEvent.keyDown(field, { key: 'ArrowUp' });
		expect(options().at(-1)!.getAttribute('aria-selected')).toBe('true');

		await fireEvent.keyDown(field, { key: 'ArrowDown' });
		await fireEvent.keyDown(field, { key: 'Enter' });
		expect(onClose).toHaveBeenCalled();
		await waitFor(() => expect(editor.openNote).toHaveBeenCalledWith('Lisbon trip ideas'));
	});

	it('moves the highlight with a mouse, not with a finger scrolling the list', async () => {
		const field = open();
		await fireEvent.input(field, { target: { value: 'tram' } });
		const [first, second] = options();

		await fireEvent.pointerMove(second, { pointerType: 'touch' });
		expect(first.getAttribute('aria-selected')).toBe('true');
		await fireEvent.pointerMove(second, { pointerType: 'mouse' });
		expect(second.getAttribute('aria-selected')).toBe('true');
	});

	it("goes to a label's notes", async () => {
		const field = open();
		await fireEvent.input(field, { target: { value: 'work' } });
		await fireEvent.click(within(group('Labels')).getByRole('option'));
		await waitFor(() => expect(navigation.goto).toHaveBeenCalledWith('/label/work'));
		expect(uiStore.view).toBe('label');
		expect(uiStore.activeLabelId).toBe('work');
	});

	it('runs the actions', async () => {
		uiStore.setTheme('light');
		const field = open();
		await fireEvent.input(field, { target: { value: 'theme' } });
		await fireEvent.keyDown(field, { key: 'Enter' });
		await waitFor(() => expect(uiStore.theme).toBe('dark'));

		await fireEvent.input(field, { target: { value: 'back up' } });
		await fireEvent.keyDown(field, { key: 'Enter' });
		await waitFor(() => expect(onBackup).toHaveBeenCalled());

		await fireEvent.input(field, { target: { value: 'new note' } });
		await fireEvent.keyDown(field, { key: 'Enter' });
		await waitFor(() => expect(editor.startNewNote).toHaveBeenCalled());
	});

	it('awaits closeNote before navigating views or opening Sync settings (C19/L8/S4)', async () => {
		let releaseClose!: () => void;
		editor.closeNote.mockImplementationOnce(
			() => new Promise<void>((resolve) => (releaseClose = resolve))
		);
		const field = open();
		await fireEvent.input(field, { target: { value: 'trash' } });
		await fireEvent.keyDown(field, { key: 'Enter' });
		await waitFor(() => expect(editor.closeNote).toHaveBeenCalledTimes(1));
		// Navigation must wait until closeNote settles.
		expect(navigation.goto).not.toHaveBeenCalled();
		releaseClose();
		await waitFor(() => expect(navigation.goto).toHaveBeenCalledWith('/trash'));

		let releaseSyncClose!: () => void;
		editor.closeNote.mockImplementationOnce(
			() => new Promise<void>((resolve) => (releaseSyncClose = resolve))
		);
		uiStore.syncOpen = false;
		await fireEvent.input(field, { target: { value: 'sync settings' } });
		await fireEvent.keyDown(field, { key: 'Enter' });
		await waitFor(() => expect(editor.closeNote).toHaveBeenCalledTimes(2));
		expect(uiStore.syncOpen).toBe(false);
		releaseSyncClose();
		await waitFor(() => expect(uiStore.syncOpen).toBe(true));
		uiStore.syncOpen = false;
	});

	it('hides the active composer draft from palette search while writing (L3)', async () => {
		composerStore.draftId = 'Weekly plan';
		composerStore.writing = true;
		try {
			const field = open();
			await fireEvent.input(field, { target: { value: 'Weekly' } });
			expect(screen.queryByRole('option', { name: /Weekly plan/ })).toBeNull();
		} finally {
			composerStore.writing = false;
			composerStore.draftId = null;
		}
	});
});
