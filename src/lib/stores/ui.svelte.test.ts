import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_FILTERS } from '#lib/search.js';
import { MARKDOWN_COLOR_DEFAULTS, MARKDOWN_KINDS, uiStore } from './ui.svelte';

describe('ui store persistence', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		uiStore.restoreState({ dark: null, layout: 'grid', view: 'notes' });
	});

	it('keeps a backup restore going when localStorage is full', () => {
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
		});
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);

		expect(() => uiStore.restoreState({ dark: true, layout: 'list' })).not.toThrow();

		expect(uiStore.dark).toBe(true);
		expect(uiStore.layout).toBe('list');
	});

	it('does not hide a localStorage failure that is not about space', () => {
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new DOMException('Access is denied for this document.', 'SecurityError');
		});

		expect(() => uiStore.restoreState({ layout: 'list' })).toThrow('Access is denied');
	});
});

describe('theme switch', () => {
	beforeEach(() => {
		// This element belongs to app.html and exists before the store boots.
		document.body.insertAdjacentHTML('afterbegin', '<div data-status-sample></div>');
	});

	afterEach(() => {
		uiStore.restoreState({ dark: null });
		document.documentElement.removeAttribute('style');
		document.body.removeAttribute('style');
		document.querySelector('[data-status-sample]')?.remove();
	});

	it('flips the class and paints a concrete document background without reading computed styles', () => {
		// app.html paints the first frame with these before any stylesheet loads.
		document.documentElement.style.backgroundColor = '#1a1a1a';
		document.documentElement.style.colorScheme = 'dark';
		document.body.style.backgroundColor = '#1a1a1a';
		const computed = vi.spyOn(window, 'getComputedStyle');

		uiStore.dark = false;

		expect(document.documentElement.classList.contains('dark')).toBe(false);
		expect(document.documentElement.style.backgroundColor).toBe('rgb(255, 255, 255)');
		expect(document.documentElement.style.colorScheme).toBe('light');
		expect(document.body.style.backgroundColor).toBe('rgb(255, 255, 255)');
		expect(document.querySelector<HTMLElement>('[data-status-sample]')?.style.backgroundColor).toBe(
			'rgb(255, 255, 255)'
		);
		expect(computed).not.toHaveBeenCalled();

		uiStore.dark = true;
		expect(document.documentElement.classList.contains('dark')).toBe(true);
		expect(document.documentElement.style.backgroundColor).toBe('rgb(26, 26, 26)');
		expect(document.body.style.backgroundColor).toBe('rgb(26, 26, 26)');
		expect(document.querySelector<HTMLElement>('[data-status-sample]')?.style.backgroundColor).toBe(
			'rgb(26, 26, 26)'
		);
	});

	it('holds transitions off for the frame that paints the new colours', () => {
		vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
		try {
			const root = document.documentElement;

			uiStore.dark = true;
			expect(root.classList.contains('theme-switching')).toBe(true);

			// The first frame computes the new colours with transitions disabled.
			vi.advanceTimersToNextFrame();
			expect(root.classList.contains('theme-switching')).toBe(true);
			// The second frame changes no colour, so restoring them starts nothing.
			vi.advanceTimersToNextFrame();
			expect(root.classList.contains('theme-switching')).toBe(false);

			// A second switch inside the window restarts it rather than ending early.
			uiStore.dark = false;
			vi.advanceTimersToNextFrame();
			uiStore.dark = true;
			vi.advanceTimersToNextFrame();
			expect(root.classList.contains('theme-switching')).toBe(true);
			vi.advanceTimersToNextFrame();
			expect(root.classList.contains('theme-switching')).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('view switches', () => {
	afterEach(() => {
		uiStore.setView('notes');
	});

	it('start a new view with an empty search', () => {
		uiStore.setSearchInput('retro');

		uiStore.setView('archive');

		expect(uiStore.searchInput).toBe('');
		expect(uiStore.search).toBe('');
	});

	it('close the Labels screen, so the palette’s "Go to…" does not leave it over the new view', () => {
		uiStore.labelsOpen = true;

		uiStore.setView('kanban');

		expect(uiStore.labelsOpen).toBe(false);
	});

	it('drop a search still being typed, so it never lands on the new view', () => {
		vi.useFakeTimers();
		uiStore.setSearchInput('draft');

		uiStore.setView('trash');
		vi.runAllTimers();
		vi.useRealTimers();

		expect(uiStore.search).toBe('');
	});
});

describe('search state and filters', () => {
	afterEach(() => {
		uiStore.setView('notes');
	});

	it('searches another place without leaving the view or losing the search', () => {
		uiStore.setView('kanban');
		uiStore.setSearchInput('tram');
		uiStore.search = 'tram';
		uiStore.setSearchFilter('color', 'green');

		uiStore.setSearchPlace('archive');
		expect(uiStore.view).toBe('kanban');
		expect(uiStore.shownView).toBe('archive');
		expect(uiStore.opened.archive).toBe(true);
		expect(uiStore.searchInput).toBe('tram');
		expect(uiStore.searchFilters.color).toBe('green');
		expect(uiStore.searchingIn('archive')).toBe(true);
		expect(uiStore.searchingIn('kanban')).toBe(false);

		uiStore.clearSearch();
		expect(uiStore.shownView).toBe('kanban');
		expect(uiStore.searchActive).toBe(false);
	});

	it('takes the view itself as no other place, and forgets the place with the view', () => {
		uiStore.setView('archive');
		uiStore.setSearchPlace('archive');
		expect(uiStore.searchPlace).toBeNull();

		uiStore.setSearchPlace('trash');
		uiStore.setView('notes');
		expect(uiStore.shownView).toBe('notes');
	});

	it('keeps filters when typed text is cleared, and resets all on clearSearch', () => {
		uiStore.setSearchInput('tram');
		uiStore.setSearchFilter('color', 'green');
		uiStore.setSearchFilter('edited', 'week');
		uiStore.setSearchFilter('reminder', true);

		uiStore.setSearchInput('');
		expect(uiStore.searchInput).toBe('');
		expect(uiStore.search).toBe('');
		expect(uiStore.searchFilters).toEqual({
			...NO_FILTERS,
			color: 'green',
			edited: 'week',
			reminder: true
		});
		expect(uiStore.searchFiltering).toBe(true);
		expect(uiStore.searchingIn('notes')).toBe(true);
		expect(uiStore.searchingIn('archive')).toBe(false);

		uiStore.clearSearch();
		expect(uiStore.searchFilters).toEqual(NO_FILTERS);
		expect(uiStore.searchFiltering).toBe(false);
		expect(uiStore.searchingIn('notes')).toBe(false);
	});

	it('reports searchFiltering and searchingIn for text and filters', () => {
		expect(uiStore.searchFiltering).toBe(false);
		expect(uiStore.searchingIn('notes')).toBe(false);

		uiStore.search = 'milk';
		expect(uiStore.searchFiltering).toBe(false);
		expect(uiStore.searchingIn('notes')).toBe(true);
		expect(uiStore.searchingIn('trash')).toBe(false);

		uiStore.search = '';
		expect(uiStore.searchFiltering).toBe(false);
		expect(uiStore.searchingIn('notes')).toBe(false);

		uiStore.setSearchFilter('reminder', true);
		expect(uiStore.searchFiltering).toBe(true);
		expect(uiStore.searchingIn('notes')).toBe(true);
	});
});

describe('reminder languages', () => {
	it('adds and removes languages but keeps the last one, and remembers them', async () => {
		const start = [...uiStore.reminderLanguages];
		for (const code of start.slice(1)) uiStore.toggleReminderLanguage(code);
		const [only] = uiStore.reminderLanguages;

		uiStore.toggleReminderLanguage(only);
		expect(uiStore.reminderLanguages).toEqual([only]);

		uiStore.toggleReminderLanguage(only === 'sk' ? 'en' : 'sk');
		expect(uiStore.reminderLanguages).toHaveLength(2);
		const saved = JSON.parse(localStorage.getItem('scrapscache-ui-state') ?? '{}');
		expect(saved.reminderLanguages).toEqual(uiStore.reminderLanguages);

		// A fresh store reads them back, dropping anything it cannot read.
		localStorage.setItem(
			'scrapscache-ui-state',
			JSON.stringify({ reminderLanguages: ['cs', 'xx', 'cs', 'de'] })
		);
		vi.resetModules();
		const { uiStore: fresh } = await import('./ui.svelte');
		expect(fresh.reminderLanguages).toEqual(['cs', 'de']);
	});
});

describe('text settings', () => {
	afterEach(() => {
		uiStore.textSize = 14;
		uiStore.titleSize = 15;
		uiStore.codeSize = 13;
		uiStore.codeWrap = false;
		uiStore.markdownColor = true;
		for (const kind of MARKDOWN_KINDS)
			uiStore.setMarkdownColor(kind, MARKDOWN_COLOR_DEFAULTS[kind]);
		localStorage.removeItem('scrapscache-ui-state');
	});

	it('scales the root by the text size and leaves it alone at the default', () => {
		const root = document.documentElement;

		uiStore.textSize = 21;
		expect(uiStore.textSize).toBe(20);
		expect(root.style.fontSize).toMatch(/^142\.857\d*%$/);

		uiStore.textSize = 9.6;
		expect(uiStore.textSize).toBe(10);

		uiStore.textSize = 14;
		expect(root.style.fontSize).toBe('');
	});

	it('sizes note titles and code in px of their own, apart from the text size', () => {
		const root = document.documentElement;
		uiStore.textSize = 18;
		expect(root.style.getPropertyValue('--title-font-size')).toBe('15px');
		expect(root.style.getPropertyValue('--code-font-size')).toBe('13px');

		uiStore.titleSize = 30;
		expect(uiStore.titleSize).toBe(24);
		uiStore.titleSize = 9;
		expect(uiStore.titleSize).toBe(10);
		expect(root.style.getPropertyValue('--title-font-size')).toBe('10px');

		uiStore.codeSize = 7;
		expect(uiStore.codeSize).toBe(8);
		expect(root.style.getPropertyValue('--code-font-size')).toBe('8px');
		expect(uiStore.textSize).toBe(18);
	});

	it('marks the document while code wraps', () => {
		uiStore.codeWrap = true;
		expect(document.documentElement.hasAttribute('data-code-wrap')).toBe(true);
		uiStore.codeWrap = false;
		expect(document.documentElement.hasAttribute('data-code-wrap')).toBe(false);
	});

	it('keeps the settings on this device', () => {
		uiStore.textSize = 17;
		uiStore.titleSize = 20;
		uiStore.codeSize = 12;
		uiStore.codeWrap = true;

		const saved = JSON.parse(localStorage.getItem('scrapscache-ui-state') ?? '{}');
		expect(saved).toMatchObject({ textSize: 17, titleSize: 20, codeSize: 12, codeWrap: true });
	});

	it('reads saved settings back, dropping sizes out of range or of the wrong kind', async () => {
		localStorage.setItem(
			'scrapscache-ui-state',
			JSON.stringify({ textSize: 40, titleSize: 4, codeSize: 'big', codeWrap: true })
		);
		const { UIStore } = await import('./ui.svelte');
		const store = new UIStore();

		expect(store.textSize).toBe(20);
		expect(store.titleSize).toBe(10);
		expect(store.codeSize).toBe(13);
		expect(store.codeWrap).toBe(true);
	});

	it('defaults Markdown syntax colours and updates the document attributes', () => {
		const root = document.documentElement;
		expect(uiStore.markdownColor).toBe(true);
		expect(uiStore.markdownColors).toEqual({ heading: 'amber', emphasis: 'blue', code: 'amber' });
		expect(root.getAttribute('data-markdown-heading')).toBe('amber');
		expect(root.getAttribute('data-markdown-emphasis')).toBe('blue');
		expect(root.getAttribute('data-markdown-code')).toBe('amber');

		uiStore.setMarkdownColor('heading', 'green');
		uiStore.setMarkdownColor('emphasis', 'rose');
		uiStore.setMarkdownColor('code', 'none');
		expect(root.getAttribute('data-markdown-heading')).toBe('green');
		expect(root.getAttribute('data-markdown-emphasis')).toBe('rose');
		expect(root.getAttribute('data-markdown-code')).toBe('none');
	});

	it('sets all three attributes to none when the switch is off, and restores picks when on', () => {
		const root = document.documentElement;
		uiStore.setMarkdownColor('heading', 'green');
		uiStore.setMarkdownColor('emphasis', 'rose');
		uiStore.setMarkdownColor('code', 'blue');

		uiStore.markdownColor = false;
		expect(root.getAttribute('data-markdown-heading')).toBe('none');
		expect(root.getAttribute('data-markdown-emphasis')).toBe('none');
		expect(root.getAttribute('data-markdown-code')).toBe('none');
		expect(uiStore.markdownColors).toEqual({ heading: 'green', emphasis: 'rose', code: 'blue' });

		uiStore.markdownColor = true;
		expect(root.getAttribute('data-markdown-heading')).toBe('green');
		expect(root.getAttribute('data-markdown-emphasis')).toBe('rose');
		expect(root.getAttribute('data-markdown-code')).toBe('blue');
	});

	it('persists Markdown colour settings and falls back on invalid stored values', async () => {
		uiStore.setMarkdownColor('heading', 'green');
		uiStore.setMarkdownColor('code', 'rose');
		uiStore.markdownColor = false;

		const { UIStore } = await import('./ui.svelte');
		const reloaded = new UIStore();
		expect(reloaded.markdownColor).toBe(false);
		expect(reloaded.markdownColors).toEqual({ heading: 'green', emphasis: 'blue', code: 'rose' });
		expect(document.documentElement.getAttribute('data-markdown-heading')).toBe('none');
		expect(document.documentElement.getAttribute('data-markdown-emphasis')).toBe('none');
		expect(document.documentElement.getAttribute('data-markdown-code')).toBe('none');

		localStorage.setItem(
			'scrapscache-ui-state',
			JSON.stringify({
				markdownColor: 'yes',
				markdownColors: { heading: 'purple', emphasis: 'green', code: 42 }
			})
		);
		const invalid = new UIStore();
		expect(invalid.markdownColor).toBe(true);
		expect(invalid.markdownColors).toEqual({ heading: 'amber', emphasis: 'green', code: 'amber' });
		expect(document.documentElement.getAttribute('data-markdown-heading')).toBe('amber');
		expect(document.documentElement.getAttribute('data-markdown-emphasis')).toBe('green');
		expect(document.documentElement.getAttribute('data-markdown-code')).toBe('amber');
	});
});
