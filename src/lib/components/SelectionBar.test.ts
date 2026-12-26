import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { selectionStore } from '#lib/stores/selection.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import Topbar from './Topbar.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({ startNewNote: vi.fn(), openNote: vi.fn(), closeNote: vi.fn() })
}));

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

const byId = (id: string) => notesStore.notes.find((item) => item.id === id)!;

afterEach(() => {
	selectionStore.clear();
	notesStore.notes = [];
	notesStore.labels = [];
	uiStore.setView('notes');
	actionUndo.clear();
});

async function pickMenuItem(
	menuName: string,
	item: string,
	role: 'menuitemradio' | 'menuitemcheckbox'
) {
	await fireEvent.click(screen.getByRole('button', { name: menuName }));
	const option = await screen.findByRole(role, { name: item });
	await fireEvent.pointerDown(option, { pointerType: 'mouse' });
	await fireEvent.click(option);
}

describe('the top bar while notes are selected', () => {
	it('gives its buttons one tooltip each, not the browser’s as well', async () => {
		notesStore.notes = [note('a')];
		render(Topbar);
		const doubled = () => document.querySelectorAll('[data-scope="tooltip"] [title]').length;
		expect(screen.getByRole('button', { name: 'Toggle sidebar' })).toBeTruthy();
		expect(doubled()).toBe(0);
		selectionStore.toggle('a');
		await screen.findByRole('toolbar', { name: 'Selected notes' });
		expect(doubled()).toBe(0);
	});

	it('becomes an action bar that counts the picked notes and works on all of them', async () => {
		notesStore.notes = [note('a'), note('b'), note('c')];
		render(Topbar);
		expect(screen.queryByRole('toolbar', { name: 'Selected notes' })).toBeNull();

		selectionStore.toggle('a');
		selectionStore.toggle('b');
		const bar = await screen.findByRole('toolbar', { name: 'Selected notes' });
		expect(bar.textContent).toContain('2 selected');
		expect(screen.queryByRole('searchbox')).toBeNull();

		await fireEvent.click(screen.getByRole('button', { name: 'Pin to top' }));
		expect(byId('a').pinned).toBe(true);
		expect(byId('b').pinned).toBe(true);
		expect(byId('c').pinned).toBe(false);
		// Every picked note is pinned now, so the same control unpins.
		expect(screen.getByRole('button', { name: 'Unpin' })).toBeTruthy();

		await fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
		expect(byId('a').archived).toBe(true);
		expect(byId('b').archived).toBe(true);
		expect(actionUndo.bar).toBe('2 notes archived');
		// The action ends the selection and hands the bar back.
		await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
		expect(screen.getByRole('searchbox')).toBeTruthy();
	});

	it('labels and colours the picked notes from its menus', async () => {
		notesStore.labels = [{ id: 'l', name: 'Work', createdAt: 1, updatedAt: 1 }];
		notesStore.notes = [note('a', { labels: ['l'] }), note('b')];
		render(Topbar);
		selectionStore.toggle('a');
		selectionStore.toggle('b');
		await screen.findByRole('toolbar', { name: 'Selected notes' });

		// One note has the label, so it reads as off; picking it puts it on both.
		await pickMenuItem('Labels', 'Work', 'menuitemcheckbox');
		expect(byId('b').labels).toEqual(['l']);

		await pickMenuItem('Colour', 'Blue', 'menuitemradio');
		expect(byId('a').color).toBe('blue');
		expect(byId('b').color).toBe('blue');
	});

	it('acts on notes of every kind picked from a search', async () => {
		notesStore.notes = [
			note('a', { body: 'tram' }),
			note('b', { body: 'tram', archived: true }),
			note('t', { body: 'tram', trashed: true, trashedAt: 1 })
		];
		uiStore.search = 'tram';
		render(Topbar);
		for (const id of ['a', 'b', 't']) selectionStore.toggle(id);
		const bar = await screen.findByRole('toolbar', { name: 'Selected notes' });
		expect(bar.textContent).toContain('3 selected');
		// What suits only one kind waits; nothing here can delete a note that is not in the trash.
		for (const name of ['Pin to top', 'Archive', 'Delete forever'])
			expect(screen.queryByRole('button', { name })).toBeNull();
		await fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }));
		expect(['a', 'b', 't'].map((id) => byId(id).trashed)).toEqual([true, true, true]);
		expect(byId('t').trashedAt).toBe(1);

		for (const id of ['a', 'b', 't']) selectionStore.toggle(id);
		await screen.findByRole('button', { name: 'Delete forever' });
		await fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
		expect(['a', 'b', 't'].some((id) => byId(id).trashed || byId(id).archived)).toBe(false);
	});

	it('lets go of a picked note the search no longer finds', async () => {
		notesStore.notes = [note('a', { color: 'blue' }), note('b', { color: 'blue' })];
		uiStore.setSearchFilter('color', 'blue');
		render(Topbar);
		selectionStore.toggle('a');
		selectionStore.toggle('b');
		await screen.findByRole('toolbar', { name: 'Selected notes' });
		notesStore.setColorMany(['a'], 'red');
		await waitFor(() => expect(selectionStore.ids).toEqual(['b']));
	});

	it('restores from the archive, and deletes from the trash only after a second step', async () => {
		notesStore.notes = [note('a', { archived: true }), note('t', { trashed: true, trashedAt: 1 })];
		uiStore.setView('archive');
		render(Topbar);
		selectionStore.toggle('a');
		await screen.findByRole('toolbar', { name: 'Selected notes' });
		expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
		await fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
		expect(byId('a').archived).toBe(false);

		uiStore.setView('trash');
		selectionStore.toggle('t');
		await screen.findByRole('toolbar', { name: 'Selected notes' });
		await fireEvent.click(screen.getByRole('button', { name: 'Delete forever' }));
		expect(screen.getByText('Delete 1 forever?')).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
		expect(byId('t')).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: 'Delete forever' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
		await waitFor(() => expect(notesStore.notes.find((item) => item.id === 't')).toBeUndefined());
	});

	it('drops a picked note that its own card restored, so a bulk delete cannot reach it', async () => {
		notesStore.notes = [
			note('t', { trashed: true, trashedAt: 1 }),
			note('back', { trashed: true, trashedAt: 1 })
		];
		uiStore.setView('trash');
		render(Topbar);
		selectionStore.toggle('t');
		selectionStore.toggle('back');
		const bar = await screen.findByRole('toolbar', { name: 'Selected notes' });
		expect(bar.textContent).toContain('2 selected');

		notesStore.restoreNote('back');
		await waitFor(() => expect(bar.textContent).toContain('1 selected'));
		expect(selectionStore.ids).toEqual(['t']);

		await fireEvent.click(screen.getByRole('button', { name: 'Delete forever' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
		await waitFor(() => expect(notesStore.notes.find((item) => item.id === 't')).toBeUndefined());
		expect(byId('back')).toMatchObject({ trashed: false });
	});

	it('drops notes from selection when their active label is removed in label view (C20)', async () => {
		notesStore.labels = [{ id: 'work', name: 'Work', createdAt: 1, updatedAt: 1 }];
		notesStore.notes = [note('Task A', { labels: ['work'] }), note('Task B', { labels: ['work'] })];
		uiStore.setView('label', 'work');
		render(Topbar);

		selectionStore.toggle('Task A');
		selectionStore.toggle('Task B');
		const bar = await screen.findByRole('toolbar', { name: 'Selected notes' });
		expect(bar.textContent).toContain('2 selected');

		notesStore.setLabelMany(['Task A', 'Task B'], 'work', false);
		await waitFor(() =>
			expect(screen.queryByRole('toolbar', { name: 'Selected notes' })).toBeNull()
		);
		expect(selectionStore.ids).toEqual([]);
	});

	it('lets the selection go on Escape and on the close control', async () => {
		notesStore.notes = [note('a')];
		render(Topbar);
		selectionStore.toggle('a');
		await screen.findByRole('toolbar', { name: 'Selected notes' });
		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(selectionStore.active).toBe(false);

		selectionStore.toggle('a');
		await fireEvent.click(await screen.findByRole('button', { name: 'Clear selection' }));
		expect(selectionStore.active).toBe(false);
	});

	it('takes back only the delete question on Escape, and keeps the keyboard in the bar', async () => {
		notesStore.notes = [note('a', { trashed: true, trashedAt: 1 })];
		uiStore.setView('trash');
		render(Topbar);
		selectionStore.toggle('a');
		const ask = await screen.findByRole('button', { name: 'Delete forever' });
		ask.focus();
		await fireEvent.click(ask);

		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep' }))
		);
		await fireEvent.keyDown(window, { key: 'Escape' });

		expect(selectionStore.ids).toEqual(['a']);
		expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull();
		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete forever' }))
		);
	});

	it('leaves Escape to a note open over the cards', async () => {
		notesStore.notes = [note('a')];
		render(Topbar);
		selectionStore.toggle('a');
		await screen.findByRole('toolbar', { name: 'Selected notes' });
		document.documentElement.classList.add('editor-open');
		try {
			await fireEvent.keyDown(window, { key: 'Escape' });
			expect(selectionStore.active).toBe(true);
		} finally {
			document.documentElement.classList.remove('editor-open');
		}
	});
});
