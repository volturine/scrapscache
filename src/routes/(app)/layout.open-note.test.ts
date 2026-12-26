import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { afterNavigate, type AfterNavigate } from '$app/navigation';
import { composerStore } from '#lib/stores/composer.svelte.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { backLayers } from '#lib/backLayers.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import { reminderStore, type ReminderHost } from '#lib/stores/reminders.svelte.js';
import { TEST_WORKSPACE } from '../../tests/workspace';
import Layout from './+layout.svelte';

// Shallow routing as SvelteKit does it: an entry in the tab's own history, with its state.
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (url: string, options?: { replace?: boolean; state?: App.PageState }) =>
		options?.replace
			? history.replaceState(options.state, '', url)
			: history.pushState(options?.state ?? {}, '', url)
	),
	afterNavigate: vi.fn(),
	beforeNavigate: vi.fn()
}));
vi.mock('$app/state', () => ({
	page: {
		url: new URL('https://scrapscache.com/'),
		get state() {
			return history.state ?? {};
		},
		params: {},
		route: { id: '/' }
	},
	navigating: { complete: null }
}));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));

const empty = createRawSnippet(() => ({ render: () => '<div></div>' }));

function openTitle(container: HTMLElement): HTMLTextAreaElement | null {
	return container.querySelector('textarea[placeholder="Title"]');
}

describe('opening a note from a reminder', () => {
	let host: ReminderHost | null = null;
	let booted: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		host = null;
		vi.spyOn(reminderStore, 'attach').mockImplementation((given) => {
			host = given;
			return () => {};
		});
		// The layout hands the loaded notes to the reminders once the store has booted.
		booted = vi.spyOn(reminderStore, 'activateProfile').mockResolvedValue();
		vi.spyOn(syncScheduler, 'flush').mockResolvedValue(false);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		notesStore.notes = [];
		notesStore.labels = [];
		uiStore.setView('notes');
	});

	it('saves the note being left when a reminder opens another note in the same workspace', async () => {
		const { container, unmount } = render(Layout, { props: { children: empty } });
		await waitFor(() => expect(host).not.toBeNull());
		await waitFor(() => expect(booted).toHaveBeenCalled());
		const left = notesStore.createNote({ title: 'Left', body: '', labels: [], reminder: null });
		const target = notesStore.createNote({
			title: 'Target',
			body: '',
			labels: [],
			reminder: Date.now() - 1
		});

		host!.openNote(TEST_WORKSPACE, left.id);
		await waitFor(() => expect(openTitle(container)?.value).toBe('Left'));
		await fireEvent.input(openTitle(container)!, { target: { value: 'Left, edited' } });

		const persist = vi.spyOn(notesStore.saving, 'persist');
		host!.openNote(TEST_WORKSPACE, target.id);
		await waitFor(() => expect(openTitle(container)?.value).toBe('Target'));

		// The note being left closes properly: its edit is journalled and written, not just unmounted.
		expect(persist).toHaveBeenCalledWith(left.id);
		expect(notesStore.notes.find((note) => note.id === left.id)?.title).toBe('Left, edited');
		unmount();
	});

	/** A tab that opens on the app, on a phone, whose earlier entry stands for another site. */
	async function openPhone(state: App.PageState = {}) {
		vi.spyOn(window, 'matchMedia').mockImplementation(
			(query) =>
				({
					matches: query.includes('max-width'),
					media: query,
					addEventListener: () => {},
					removeEventListener: () => {}
				}) as unknown as MediaQueryList
		);
		history.pushState({ elsewhere: true }, '', '/');
		history.pushState(state, '', '/');
		const rendered = render(Layout, { props: { children: empty } });
		await waitFor(() => expect(booted).toHaveBeenCalled());
		return rendered;
	}

	it('keeps a composer opened while a closed note is still leaving the address (F11)', async () => {
		const { container, unmount } = await openPhone();
		const note = notesStore.createNote({ title: 'First', body: '', labels: [], reminder: null });
		host!.openNote(TEST_WORKSPACE, note.id);
		await waitFor(() => expect(window.location.hash).toContain(note.id));

		let leaving: (() => void) | undefined;
		const go = vi.spyOn(history, 'go').mockImplementationOnce((delta) => {
			leaving = () => history.go(delta);
		});
		await fireEvent.click(container.querySelector('button[aria-label="Close note"]')!);
		await waitFor(() => expect(leaving).toBeDefined());
		expect(composerStore.open()).toBe(true);
		leaving!();
		await waitFor(() => expect(history.state).toEqual({ layers: ['composer'] }));
		expect(window.location.hash).toBe('');
		expect(composerStore.writing).toBe(true);

		// A Back of the person's own closes it, and leaves the app where it was.
		history.back();
		await waitFor(() => expect(composerStore.writing).toBe(false));
		expect(history.state).toEqual({});
		expect(go).toHaveBeenCalledTimes(2);
		unmount();
	});

	it('closes what covers the page with Back before anything under it', async () => {
		const { unmount } = await openPhone();
		const layers = (names: string[]) =>
			waitFor(() => expect(history.state).toEqual(names.length ? { layers: names } : {}));
		uiStore.labelsOpen = true;
		await layers(['labels']);
		uiStore.paletteOpen = true;
		await layers(['labels', 'palette']);

		history.back();
		await waitFor(() => expect(uiStore.paletteOpen).toBe(false));
		expect(uiStore.labelsOpen).toBe(true);
		history.back();
		await waitFor(() => expect(uiStore.labelsOpen).toBe(false));
		await layers([]);

		// Closed by its own button, a layer leaves no Back behind that does nothing.
		uiStore.paletteOpen = true;
		await layers(['palette']);
		uiStore.paletteOpen = false;
		await layers([]);
		unmount();
	});

	it.each([
		[
			'a link',
			// As a browser does for a changed fragment; jsdom leaves the state undefined, not null.
			(id: string) => {
				history.pushState(null, '', `#note=${id}`);
				window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
			}
		],
		['a reminder', (id: string) => host!.openNote(TEST_WORKSPACE, id)]
	])('puts away what is open over the page for a note %s opens', async (_, follow) => {
		const { container, unmount } = await openPhone();
		const { id } = notesStore.createNote({ title: 'Linked', body: '', labels: [], reminder: null });
		uiStore.labelsOpen = true;
		await waitFor(() => expect(history.state).toEqual({ layers: ['labels'] }));
		uiStore.paletteOpen = true;
		await waitFor(() => expect(history.state).toEqual({ layers: ['labels', 'palette'] }));

		follow(id);
		await waitFor(() => expect(openTitle(container)?.value).toBe('Linked'));
		expect(uiStore.paletteOpen).toBe(false);
		await waitFor(() => expect(history.state).toEqual({ layers: ['labels', 'note'] }));
		uiStore.labelsOpen = false;
		unmount();
	});

	it('says so when what is open is too busy to close for the note of a reminder', async () => {
		const { container, unmount } = await openPhone();
		const { id } = notesStore.createNote({ title: 'Due', body: '', labels: [], reminder: null });
		const done = backLayers.open({ name: 'dialog', close: () => {} });

		host!.openNote(TEST_WORKSPACE, id);
		await screen.findByText(/still busy/);
		expect(openTitle(container)?.value).not.toBe('Due');

		done();
		host!.openNote(TEST_WORKSPACE, id);
		await waitFor(() => expect(openTitle(container)?.value).toBe('Due'));
		expect(screen.queryByText(/still busy/)).toBeNull();
		unmount();
	});

	it('leaves no dead Back on a page that was left and is shown again as it was', async () => {
		const { unmount } = await openPhone();
		uiStore.paletteOpen = true;
		await waitFor(() => expect(history.state).toEqual({ layers: ['palette'] }));
		window.dispatchEvent(new Event('beforeunload'));
		window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
		uiStore.paletteOpen = false;
		await waitFor(() => expect(history.state).toEqual({}));
		unmount();
	});

	it('gives the next note its entry after Forward came to one that is gone', async () => {
		const { container, unmount } = await openPhone();
		const make = (title: string) =>
			notesStore.createNote({ title, body: 'text', labels: [], reminder: null });
		const [gone, next] = [make('Gone'), make('Next')];
		host!.openNote(TEST_WORKSPACE, gone.id);
		await waitFor(() => expect(window.location.hash).toContain(gone.id));
		history.back();
		await waitFor(() => expect(openTitle(container)?.value).not.toBe('Gone'));
		await waitFor(() => expect(window.location.hash).toBe(''));
		notesStore.notes = notesStore.notes.filter((note) => note.id !== gone.id);

		history.forward();
		await waitFor(() => expect(document.body.textContent).toContain('open this note'));
		await fireEvent.click(screen.getByText('OK'));
		await waitFor(() => expect(history.state).toEqual({}));
		expect(window.location.hash).toBe('');

		host!.openNote(TEST_WORKSPACE, next.id);
		await waitFor(() => expect(window.location.hash).toContain(next.id));
		expect(history.state).toEqual({ layers: ['note'] });
		history.back();
		await waitFor(() => expect(openTitle(container)?.value).not.toBe('Next'));
		expect(history.state).toEqual({});
		unmount();
	});

	it('takes the keyboard to the next card once a note archived from its editor is gone', async () => {
		const { container, unmount } = render(Layout, { props: { children: empty } });
		await waitFor(() => expect(booted).toHaveBeenCalled());
		const make = (title: string) =>
			notesStore.createNote({ title, body: 'text', labels: [], reminder: null });
		make('Below');
		make('Above');
		const card = await screen.findByRole('button', { name: /^Open Above/ });
		card.focus();
		await fireEvent.keyDown(card, { key: 'Enter' });
		await fireEvent.click(card);
		await waitFor(() => expect(openTitle(container)?.value).toBe('Above'));
		const archive = container.querySelector<HTMLElement>(
			'[role="dialog"] button[aria-label="Archive"]'
		)!;
		archive.focus();
		await fireEvent.click(archive);

		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Open Below/ }))
		);
		unmount();
	});

	it('comes back to the Labels screen it was reloaded on', async () => {
		const { unmount } = await openPhone({ layers: ['labels'] });
		expect(uiStore.labelsOpen).toBe(true);
		uiStore.labelsOpen = false;
		unmount();
	});

	it('keeps the next view up while the Labels entry of a reloaded page is taken away', async () => {
		vi.mocked(afterNavigate).mockClear();
		const { unmount } = await openPhone({ layers: ['labels'] });
		const landed = vi.mocked(afterNavigate).mock.calls[0][0];
		// SvelteKit navigates to an entry from before the reload, to the page under Labels.
		const onPopState = vi.fn(() =>
			landed({ to: { url: new URL('https://scrapscache.com/') }, shallow: false } as AfterNavigate)
		);
		window.addEventListener('popstate', onPopState);
		uiStore.setView('kanban');
		await waitFor(() => expect(onPopState).toHaveBeenCalledOnce());
		window.removeEventListener('popstate', onPopState);
		expect(uiStore.view).toBe('kanban');
		unmount();
	});

	it('mounts the composer in the top bar (not main), names the label in a label view, and omits it on Archive', async () => {
		const { container, unmount } = render(Layout, { props: { children: empty } });
		try {
			await waitFor(() => expect(booted).toHaveBeenCalled());
			const header = container.querySelector('header')!;
			const main = container.querySelector('main')!;

			expect(header.querySelector('[data-note-composer]')).toBeTruthy();
			expect(main.querySelector('[data-note-composer]')).toBeNull();
			expect(header.querySelector('[data-note-composer] button')?.textContent?.trim()).toBe(
				'Take a note…'
			);

			notesStore.labels = [{ id: 'work', name: 'Work', createdAt: 1, updatedAt: 1 }];
			uiStore.setView('label', 'work');
			await waitFor(() =>
				expect(header.querySelector('[data-note-composer] button')?.textContent?.trim()).toBe(
					'Take a note in Work…'
				)
			);

			uiStore.setView('archive');
			await waitFor(() => expect(header.querySelector('[data-note-composer]')).toBeNull());
			expect(header.querySelector('[role="search"]')).toBeTruthy();
		} finally {
			unmount();
		}
	});
});
