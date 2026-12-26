import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { selectionStore } from '#lib/stores/selection.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import { publishSideColumn } from '#lib/sideColumn.svelte.js';
import Topbar from './Topbar.svelte';

const navigation = vi.hoisted(() => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/navigation', () => navigation);

const closeNote = vi.fn();
vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({ startNewNote: vi.fn(), openNote: vi.fn(), closeNote })
}));

const desktopMatchMedia = window.matchMedia;

/** A phone: the top bar's own media query matches. */
function phone() {
	window.matchMedia = (query: string) => ({
		...desktopMatchMedia(query),
		matches: query === '(max-width: 767px)'
	});
}

beforeEach(phone);

afterEach(() => {
	window.matchMedia = desktopMatchMedia;
	uiStore.setView('notes');
	uiStore.paletteOpen = false;
	uiStore.labelsOpen = false;
	uiStore.clearSearch();
	uiStore.sidebarOpen = true;
	notesStore.labels = [];
	navigation.goto.mockClear();
});

describe('the top bar on a phone', () => {
	it('names the view and offers sync and More, not the sidebar toggle or the field', () => {
		render(Topbar);
		expect(document.querySelector('[data-view-title]')?.textContent).toBe('Notes');
		expect(screen.queryByRole('button', { name: 'Toggle sidebar' })).toBeNull();
		expect(screen.queryByRole('searchbox')).toBeNull();
		expect(screen.getByRole('button', { name: /^Sync settings/ })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'More' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
	});

	it("names a label's view by the label", () => {
		notesStore.labels = [{ id: 'travel', name: 'Travel', createdAt: 1, updatedAt: 1 }];
		uiStore.setView('label', 'travel');
		render(Topbar);
		expect(document.querySelector('[data-view-title]')?.textContent).toBe('Travel');
	});

	it('drops a query typed on a wide window when the window narrows to a phone', async () => {
		// The phone bar has no field to show it or clear it, so it must not keep filtering.
		window.matchMedia = desktopMatchMedia;
		uiStore.setSearchInput('Groceries');
		uiStore.search = 'Groceries';
		phone();
		render(Topbar);

		await waitFor(() => expect(uiStore.searchInput).toBe(''));
		expect(uiStore.search).toBe('');
		expect(screen.queryByRole('searchbox')).toBeNull();
	});

	it('opens the palette over the whole screen, with a way back', async () => {
		render(Topbar);
		uiStore.paletteOpen = true;
		await screen.findByRole('combobox', { name: 'Search notes, labels and actions' });
		await fireEvent.click(screen.getByRole('button', { name: 'Close search' }));
		expect(uiStore.paletteOpen).toBe(false);
	});

	it('names the view in plain text, Labels while its screen is open, and keeps More for the settings', async () => {
		render(Topbar);
		const title = document.querySelector('[data-view-title]')!;
		// The tab bar goes places; the title is not a control.
		expect(title.closest('button')).toBeNull();
		uiStore.labelsOpen = true;
		await waitFor(() => expect(title.textContent).toBe('Labels'));

		const more = screen.getByRole('button', { name: 'More' });
		await fireEvent.click(more);
		const moreMenu = document.getElementById(more.getAttribute('aria-controls')!)!;
		const items = within(moreMenu)
			.getAllByRole('menuitem')
			.map((item) => item.textContent?.trim());
		expect(items[0]).toMatch(/^Text and code/);
		expect(items).toContain('Back up notes…');
		expect(items).not.toContain('Archive');
	});

	it('replaces the view title with the note bar on views with a composer', () => {
		render(Topbar, {
			props: { composer: { labels: [], reminderDay: null, placeholder: 'Take a note…' } }
		});
		const header = document.querySelector('header')!;

		expect(header.querySelector('[data-view-title]')).toBeNull();
		expect(header.querySelector('[data-note-composer]')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Take a note…' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'New checklist' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'New drawing' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'New photo note' })).toBeTruthy();
		expect(screen.getByRole('button', { name: /^Sync settings/ })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'More' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Search notes' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Toggle sidebar' })).toBeNull();
	});

	it('shows the label placeholder in the phone bar when a label composer is provided', () => {
		render(Topbar, {
			props: {
				composer: { labels: ['travel'], reminderDay: null, placeholder: 'Take a note in Travel…' }
			}
		});
		expect(document.querySelector('[data-view-title]')).toBeNull();
		expect(screen.getByRole('button', { name: 'Take a note in Travel…' })).toBeTruthy();
	});
});

describe('the top bar beside iPhone Duo’s column', () => {
	let host: HTMLElement;
	beforeEach(() => {
		publishSideColumn('right');
		host = document.createElement('div');
		host.setAttribute('data-column-actions', '');
		document.body.append(host);
	});
	afterEach(() => {
		publishSideColumn(null);
		host.remove();
	});

	it('folded, keeps the view name and the search field, and sends sync and More into the column', async () => {
		render(Topbar);
		const header = document.querySelector('header')!;
		const title = header.querySelector('[data-view-title]')!;
		expect(title.textContent).toBe('Notes');
		const landmark = within(header).getByRole('search');
		const field = within(landmark).getByRole('searchbox', { name: 'Search notes' });
		expect(title.compareDocumentPosition(landmark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(field).toBeTruthy();
		expect(
			within(landmark)
				.getAllByRole('button')
				.map((btn) => btn.getAttribute('aria-label'))
		).toEqual(['Label', 'Filters']);
		expect(screen.queryByRole('button', { name: 'Search notes, labels and actions' })).toBeNull();
		const sync = screen.getByRole('button', { name: /^Sync settings/ });
		const more = screen.getByRole('button', { name: 'More' });
		expect(host.contains(sync)).toBe(true);
		expect(host.contains(more)).toBe(true);
		expect(sync.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		// The cloud says when its dialog is up, so the circle can stay lit meanwhile.
		expect(sync.getAttribute('aria-expanded')).toBe('false');
		await fireEvent.click(sync);
		expect(sync.getAttribute('aria-expanded')).toBe('true');
		await fireEvent.click(sync);
		expect(uiStore.syncOpen).toBe(false);
	});

	it('folded, keeps a query typed in the search field instead of clearing it', async () => {
		uiStore.setSearchInput('Groceries');
		render(Topbar);
		await tick();
		const field = screen.getByRole('searchbox', { name: 'Search notes' }) as HTMLInputElement;
		expect(uiStore.searchInput).toBe('Groceries');
		expect(field.value).toBe('Groceries');

		await fireEvent.input(field, { target: { value: 'Milk' } });
		await tick();
		expect(uiStore.searchInput).toBe('Milk');
		expect(field.value).toBe('Milk');
		expect(uiStore.paletteOpen).toBe(false);
	});

	it('on the Labels screen, shows the Labels title and no search field at either width', () => {
		uiStore.labelsOpen = true;
		const folded = render(Topbar);
		expect(document.querySelector('header [data-view-title]')?.textContent).toBe('Labels');
		expect(screen.queryByRole('searchbox')).toBeNull();
		folded.unmount();

		window.matchMedia = desktopMatchMedia;
		render(Topbar);
		expect(document.querySelector('header [data-view-title]')?.textContent).toBe('Labels');
		expect(screen.queryByRole('searchbox')).toBeNull();
	});

	it('open on its side, keeps the search field and sends sync and Settings into the column, with no sidebar toggle', () => {
		window.matchMedia = desktopMatchMedia;
		render(Topbar);
		const header = document.querySelector('header')!;
		expect(header.querySelector('[data-view-title]')).toBeNull();
		expect(header.contains(screen.getByRole('searchbox'))).toBe(true);
		expect(screen.queryByRole('button', { name: 'Toggle sidebar' })).toBeNull();
		expect(host.contains(screen.getByRole('button', { name: /^Sync settings/ }))).toBe(true);
		expect(host.contains(screen.getByRole('button', { name: 'Settings' }))).toBe(true);
		// The holder stays in the bar, empty: its controls have gone to the column.
		expect(header.querySelector('[data-column-controls]')?.childNodes.length).toBe(0);
	});

	it('keeps column controls and row chrome mounted when rendering an overlay composer while writing', () => {
		render(Topbar, {
			props: {
				composer: {
					labels: [],
					reminderDay: null,
					placeholder: 'Take a note…',
					overlay: true
				}
			}
		});
		const header = document.querySelector('header')!;
		expect(header.querySelector('[data-view-title]')?.textContent).toBe('Notes');
		expect(header.querySelector('[data-composer-dock="overlay"]')).toBeTruthy();
		expect(header.querySelector('[data-note-composer]')).toBeTruthy();
		expect(host.contains(screen.getByRole('button', { name: /^Sync settings/ }))).toBe(true);
		expect(host.contains(screen.getByRole('button', { name: 'More' }))).toBe(true);
	});

	it('keeps sync and More in the column while notes are selected', async () => {
		render(Topbar);
		const more = screen.getByRole('button', { name: 'More' });
		const picked = notesStore.createNote();
		selectionStore.toggle(picked.id);
		await screen.findByRole('toolbar', { name: 'Selected notes' });
		expect(host.contains(more)).toBe(true);
		expect(host.contains(screen.getByRole('button', { name: /^Sync settings/ }))).toBe(true);
		selectionStore.clear();
		await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
		expect(host.contains(more)).toBe(true);
	});
});
