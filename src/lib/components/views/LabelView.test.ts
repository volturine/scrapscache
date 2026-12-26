import { fireEvent, render, screen } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { publishSideColumn } from '#lib/sideColumn.svelte.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import { sectionHeaderStyles, viewHeading } from '$panda/styles';
import LabelView from './LabelView.svelte';

vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({ startNewNote: vi.fn(), openNote: vi.fn(), closeNote: vi.fn() })
}));

function note(id: string, label: string, pinned = false): Note {
	return {
		id,
		title: id,
		body: '',
		color: 'default',
		pinned,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 1,
		reminder: null,
		labels: [label]
	};
}

const originalMatchMedia = window.matchMedia;
const titles = () => screen.queryAllByRole('article').map((card) => card.textContent?.trim());

beforeEach(() => {
	notesStore.loaded = true;
	notesStore.labels = [
		{ id: 'work', name: 'Work', createdAt: 1, updatedAt: 1 },
		{ id: 'home', name: 'Home', createdAt: 1, updatedAt: 1 }
	];
	notesStore.notes = [note('Plan', 'work', true), note('Report', 'work'), note('Shelf', 'home')];
	uiStore.setView('label', 'work');
});

afterEach(() => {
	window.matchMedia = originalMatchMedia;
	publishSideColumn(null);
	notesStore.loaded = false;
	notesStore.notes = [];
	notesStore.labels = [];
	uiStore.setView('notes');
});

describe('LabelView', () => {
	it('keeps its cards while another view is shown, and changes them with the label', () => {
		render(LabelView);
		const cards = screen.getAllByRole('article');
		expect(cards).toHaveLength(2);

		uiStore.setView('notes');
		flushSync();
		expect(screen.getAllByRole('article')).toEqual(cards);
		uiStore.setView('label', 'work');
		flushSync();
		expect(screen.getAllByRole('article')).toEqual(cards);

		uiStore.setView('notes');
		uiStore.setView('label', 'home');
		flushSync();
		expect(titles()).toEqual([expect.stringContaining('Shelf')]);
	});

	it('starts a label at its first page, not at the one the label before was turned to', async () => {
		HTMLElement.prototype.scrollIntoView = vi.fn();
		notesStore.notes = ['work', 'home'].flatMap((label) =>
			Array.from({ length: 201 }, (_, index) => note(`${label} ${index}`, label))
		);
		render(LabelView);
		await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
		expect(screen.getByText('201–201 of 201')).toBeTruthy();
		uiStore.setView('label', 'home');
		flushSync();
		expect(screen.getByText('1–200 of 201')).toBeTruthy();
	});

	it('says that a label is gone, deleted while open or never there', () => {
		render(LabelView);
		notesStore.labels = [];
		flushSync();
		expect(screen.getByText('This label no longer exists.')).toBeTruthy();

		uiStore.setView('label', 'never');
		flushSync();
		expect(screen.getByText('This label no longer exists.')).toBeTruthy();
	});

	it('heads its sections as the other views do, with their count', () => {
		render(LabelView);
		for (const name of ['Pinned', 'Others']) {
			const row = screen.getByRole('heading', { level: 2, name }).parentElement!;
			expect(row.className).toBe(sectionHeaderStyles.row);
			expect(row.textContent).toMatch(/1\s*$/);
		}
	});

	it('leaves its name to the top bar on a folded iPhone Duo only', () => {
		window.matchMedia = (query: string) => ({
			...originalMatchMedia(query),
			matches: query === '(max-width: 767px)'
		});
		render(LabelView);
		const heading = screen.getByRole('heading', { level: 1, name: 'Work' });
		expect(heading.className).not.toBe(viewHeading);

		publishSideColumn('right');
		flushSync();
		expect(heading.className).toBe(viewHeading);
	});
});
