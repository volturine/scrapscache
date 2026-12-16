// Rune-based UI store: sidebar open, dark mode, density, Markdown mode, active view, search.
import { writeMirror } from '#lib/localMirror.js';
import { selectionStore } from './selection.svelte.js';
import { activeFilterCount, NO_FILTERS, type SearchFilters } from '#lib/search.js';
import type { SearchPlace } from '#lib/searchElsewhere.js';
import {
	defaultReminderLanguages,
	isReminderLanguage,
	type ReminderLanguage
} from '#lib/reminderPhrase.js';

export type Layout = 'grid' | 'list';
export type Theme = 'system' | 'light' | 'dark';
export type View = 'notes' | 'kanban' | 'reminders' | 'archive' | 'trash' | 'label';

interface UIState {
	sidebarOpen: boolean;
	dark: boolean | null; // null = follow system
	layout: Layout;
	view: View;
	activeLabelId: string | null;
	search: string;
	settingsOpen: boolean;
	rawMarkdown: boolean;
	reminderLanguages: ReminderLanguage[];
	textSize: number;
	titleSize: number;
	codeSize: number;
	codeWrap: boolean;
	markdownColor: boolean;
	markdownColors: MarkdownColors;
}

export const MARKDOWN_COLORS = ['none', 'amber', 'blue', 'green', 'rose'] as const;
export type MarkdownColor = (typeof MARKDOWN_COLORS)[number];
export const MARKDOWN_KINDS = ['heading', 'emphasis', 'code'] as const;
export type MarkdownKind = (typeof MARKDOWN_KINDS)[number];
export type MarkdownColors = Record<MarkdownKind, MarkdownColor>;
export const MARKDOWN_COLOR_DEFAULTS: Readonly<MarkdownColors> = {
	heading: 'amber',
	emphasis: 'blue',
	code: 'amber'
};

function isMarkdownColor(value: unknown): value is MarkdownColor {
	return typeof value === 'string' && (MARKDOWN_COLORS as readonly string[]).includes(value);
}

function readMarkdownColors(value: unknown): MarkdownColors {
	const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
	return {
		heading: isMarkdownColor(raw?.heading) ? raw.heading : MARKDOWN_COLOR_DEFAULTS.heading,
		emphasis: isMarkdownColor(raw?.emphasis) ? raw.emphasis : MARKDOWN_COLOR_DEFAULTS.emphasis,
		code: isMarkdownColor(raw?.code) ? raw.code : MARKDOWN_COLOR_DEFAULTS.code
	};
}

/** Body text in px; the rest of the app is in rem and scales with it. */
export const TEXT_SIZE = { min: 10, max: 20, default: 14 } as const;
/** Note titles in px, on cards; an open note's title keeps its larger share of this. */
export const TITLE_SIZE = { min: 10, max: 24, default: 15 } as const;
/** Code blocks in px. */
export const CODE_SIZE = { min: 8, max: 20, default: 13 } as const;

function sizeIn(value: unknown, range: { min: number; max: number }): number | null {
	if (typeof value !== 'number' || !Number.isFinite(value)) return null;
	return Math.min(range.max, Math.max(range.min, Math.round(value)));
}

/**
 * Put the text settings on the document. Every size in the app is in rem, so the
 * root size scales all of it; note titles and code blocks read their own sizes, in px
 * so they stay put when the text size moves, and code's wrap from here.
 */
function applyDocumentText(
	textSize: number,
	titleSize: number,
	codeSize: number,
	codeWrap: boolean,
	markdownColor: boolean,
	markdownColors: MarkdownColors
) {
	if (typeof document === 'undefined') return;
	const root = document.documentElement;
	root.style.fontSize =
		textSize === TEXT_SIZE.default ? '' : `${(textSize / TEXT_SIZE.default) * 100}%`;
	root.style.setProperty('--title-font-size', `${titleSize}px`);
	root.style.setProperty('--code-font-size', `${codeSize}px`);
	root.toggleAttribute('data-code-wrap', codeWrap);
	for (const kind of MARKDOWN_KINDS) {
		root.setAttribute(`data-markdown-${kind}`, markdownColor ? markdownColors[kind] : 'none');
	}
}

function prefersDark(): boolean {
	if (typeof matchMedia === 'undefined') return false;
	return matchMedia('(prefers-color-scheme: dark)').matches;
}

let themeSwitchFrame: number | null = null;

/** Same colours as the boot script in src/app.html. */
function themeBackground(dark: boolean) {
	return dark ? '#1a1a1a' : '#ffffff';
}

// Update the permanent fixed strip that installed iOS samples at the top edge.
function paintDocumentChrome(dark: boolean) {
	const color = themeBackground(dark);
	const root = document.documentElement;
	root.style.backgroundColor = color;
	root.style.colorScheme = dark ? 'dark' : 'light';
	document.body.style.backgroundColor = color;
	document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
	const sample = document.querySelector<HTMLElement>('[data-status-sample]');
	if (sample) sample.style.backgroundColor = color;
}

function applyDocumentTheme(dark: boolean) {
	if (typeof document === 'undefined' || !document.body) return;
	const root = document.documentElement;
	// A theme switch is one frame. Without this, every control with a colour
	// transition (sidebar rows, icon buttons, inputs) would start one now and
	// settle over the next 150 ms while the page around it had already flipped.
	// app.css turns transitions off under this class; the first frame computes
	// the new colours with them off, so none starts, and the second frame
	// restores them.
	root.classList.add('theme-switching');
	root.classList.toggle('dark', dark);
	// Nothing here reads a computed style: that would recalculate the whole
	// document inside the click.
	paintDocumentChrome(dark);
	if (themeSwitchFrame !== null) cancelAnimationFrame(themeSwitchFrame);
	themeSwitchFrame = requestAnimationFrame(() => {
		themeSwitchFrame = requestAnimationFrame(() => {
			themeSwitchFrame = null;
			root.classList.remove('theme-switching');
		});
	});
}

const LS_KEY = 'scrapscache-ui-state';

const VIEWS: readonly View[] = ['notes', 'kanban', 'reminders', 'archive', 'trash', 'label'];

function isView(value: unknown): value is View {
	return typeof value === 'string' && (VIEWS as readonly string[]).includes(value);
}

const CLOSED_VIEWS: Record<View, boolean> = {
	notes: false,
	kanban: false,
	reminders: false,
	archive: false,
	trash: false,
	label: false
};

export class UIStore {
	#sidebarOpen = $state(true);
	/** Explicit preference. `null` means follow the operating system. */
	#dark = $state<boolean | null>(null);
	private systemDark = $state(prefersDark());
	#layout = $state<Layout>('grid');
	#view = $state<View>('notes');
	#rawMarkdown = $state(false);
	#textSize = $state<number>(TEXT_SIZE.default);
	#titleSize = $state<number>(TITLE_SIZE.default);
	#codeSize = $state<number>(CODE_SIZE.default);
	#codeWrap = $state(false);
	#markdownColor = $state(true);
	#markdownColors = $state<MarkdownColors>({ ...MARKDOWN_COLOR_DEFAULTS });
	#reminderLanguages = $state<ReminderLanguage[]>(
		defaultReminderLanguages(typeof navigator === 'undefined' ? [] : navigator.languages)
	);
	activeLabelId = $state<string | null>(null);
	// Ephemeral route-feedback state; never persisted across a reload.
	pendingPath = $state<string | null>(null);
	/** What the search input shows; updates on every keystroke. */
	searchInput = $state('');
	/** Committed search value; lags the input by a short debounce. */
	search = $state('');
	/** The filters in the search field: label, colour, type, edited and reminder. */
	searchFilters = $state<SearchFilters>(NO_FILTERS);
	/** Where "Search in" sent the search; null searches the view itself. */
	#searchPlace = $state<SearchPlace | null>(null);
	settingsOpen = $state(false);
	/** The command palette: Mod+K or the phone's Search tab. */
	paletteOpen = $state(false);
	/** The phone's Labels screen, opened from the Labels tab. */
	labelsOpen = $state(false);
	/** The sync (cloud) dialog. The top bar shows it; anything that points to Sync opens it. */
	syncOpen = $state(false);
	/** Ephemeral calendar selection used when creating notes from the reminders view. */
	reminderFilter = $state<{ from: string; to: string | null } | null>(null);
	/** Views that have been shown this session and should stay mounted. */
	opened = $state<Record<View, boolean>>({ ...CLOSED_VIEWS });

	#persistable = false;
	#searchTimer: ReturnType<typeof setTimeout> | null = null;
	viewChangeHandler: (() => void) | null = null;

	get sidebarOpen() {
		return this.#sidebarOpen;
	}
	set sidebarOpen(value: boolean) {
		this.#sidebarOpen = value;
		this.#persist();
	}

	get dark() {
		return this.#dark;
	}
	set dark(value: boolean | null) {
		this.#dark = value;
		this.#persist();
		applyDocumentTheme(this.effectiveDark);
	}

	get layout() {
		return this.#layout;
	}
	set layout(value: Layout) {
		this.#layout = value;
		this.#persist();
	}

	/** The languages a typed reminder time is read in, the first winning a tie. */
	get reminderLanguages(): readonly ReminderLanguage[] {
		return this.#reminderLanguages;
	}

	/** Add or remove a language. The last one stays: a typed time needs at least one. */
	toggleReminderLanguage(code: ReminderLanguage) {
		const on = this.#reminderLanguages.includes(code);
		if (on && this.#reminderLanguages.length === 1) return;
		this.#reminderLanguages = on
			? this.#reminderLanguages.filter((language) => language !== code)
			: [...this.#reminderLanguages, code];
		this.#persist();
	}

	get textSize(): number {
		return this.#textSize;
	}
	set textSize(value: number) {
		this.#textSize = sizeIn(value, TEXT_SIZE) ?? TEXT_SIZE.default;
		this.#applyText();
	}

	get titleSize(): number {
		return this.#titleSize;
	}
	set titleSize(value: number) {
		this.#titleSize = sizeIn(value, TITLE_SIZE) ?? TITLE_SIZE.default;
		this.#applyText();
	}

	get codeSize(): number {
		return this.#codeSize;
	}
	set codeSize(value: number) {
		this.#codeSize = sizeIn(value, CODE_SIZE) ?? CODE_SIZE.default;
		this.#applyText();
	}

	get codeWrap(): boolean {
		return this.#codeWrap;
	}
	set codeWrap(value: boolean) {
		this.#codeWrap = value;
		this.#applyText();
	}

	get markdownColor(): boolean {
		return this.#markdownColor;
	}
	set markdownColor(value: boolean) {
		this.#markdownColor = value;
		this.#applyText();
	}

	get markdownColors(): Readonly<MarkdownColors> {
		return this.#markdownColors;
	}
	setMarkdownColor(kind: MarkdownKind, color: MarkdownColor) {
		if (!isMarkdownColor(color)) return;
		this.#markdownColors = { ...this.#markdownColors, [kind]: color };
		this.#applyText();
	}

	#applyText() {
		this.#persist();
		applyDocumentText(
			this.#textSize,
			this.#titleSize,
			this.#codeSize,
			this.#codeWrap,
			this.#markdownColor,
			this.#markdownColors
		);
	}

	get rawMarkdown() {
		// One editor view: source you can still read, with tables and code drawn as blocks.
		return true;
	}
	set rawMarkdown(value: boolean) {
		this.#rawMarkdown = value;
		this.#persist();
	}

	get view() {
		return this.#view;
	}
	set view(value: View) {
		this.#view = value;
		this.#open(value);
		this.#persist();
	}

	setSearchInput(value: string) {
		if (this.#searchTimer !== null) {
			clearTimeout(this.#searchTimer);
			this.#searchTimer = null;
		}
		this.searchInput = value;
		if (!value.trim()) {
			this.search = '';
			return;
		}
		this.#searchTimer = setTimeout(() => {
			this.#searchTimer = null;
			this.search = this.searchInput;
		}, 120);
	}

	clearSearch() {
		this.setSearchInput('');
		this.searchFilters = NO_FILTERS;
		this.setSearchPlace(null);
	}

	get searchPlace(): SearchPlace | null {
		return this.#searchPlace;
	}

	/**
	 * Search another place from here: its notes show in this view's place, and the view,
	 * its address and the search stay, so ending the search brings the view back.
	 */
	setSearchPlace(place: SearchPlace | null) {
		const next = place === this.view ? null : place;
		if (next === this.#searchPlace) return;
		this.#searchPlace = next;
		if (next) this.#open(next);
		selectionStore.clear();
		this.viewChangeHandler?.();
	}

	/** The view whose notes are on show: the place searched, or the view itself. */
	get shownView(): View {
		return this.#searchPlace ?? this.view;
	}

	setSearchFilter<K extends keyof SearchFilters>(key: K, value: SearchFilters[K]) {
		this.searchFilters = { ...this.searchFilters, [key]: value };
	}

	clearSearchFilters() {
		this.searchFilters = NO_FILTERS;
	}

	/** Whether any search filter is currently active. */
	get searchFiltering(): boolean {
		return activeFilterCount(this.searchFilters) > 0;
	}

	/** Whether the search holds anything: text, a filter, or another place to look in. */
	get searchActive(): boolean {
		return this.searchInput !== '' || this.searchFiltering || this.#searchPlace !== null;
	}

	/** Whether `view` is currently narrowed by a committed query or active search filters. */
	searchingIn(view: View): boolean {
		return this.shownView === view && (this.search.trim() !== '' || this.searchFiltering);
	}

	constructor() {
		if (typeof localStorage !== 'undefined') {
			try {
				const raw = localStorage.getItem(LS_KEY);
				if (raw) {
					const parsed = JSON.parse(raw) as Partial<UIState>;
					if (typeof parsed.sidebarOpen === 'boolean') this.#sidebarOpen = parsed.sidebarOpen;
					if (typeof parsed.dark === 'boolean' || parsed.dark === null) this.#dark = parsed.dark;
					if (parsed.layout === 'grid' || parsed.layout === 'list') this.#layout = parsed.layout;
					if (isView(parsed.view)) this.#view = parsed.view;
					if (typeof parsed.rawMarkdown === 'boolean') this.#rawMarkdown = parsed.rawMarkdown;
					if (Array.isArray(parsed.reminderLanguages)) {
						const languages = [...new Set(parsed.reminderLanguages.filter(isReminderLanguage))];
						if (languages.length > 0) this.#reminderLanguages = languages;
					}
					this.#textSize = sizeIn(parsed.textSize, TEXT_SIZE) ?? TEXT_SIZE.default;
					this.#titleSize = sizeIn(parsed.titleSize, TITLE_SIZE) ?? TITLE_SIZE.default;
					this.#codeSize = sizeIn(parsed.codeSize, CODE_SIZE) ?? CODE_SIZE.default;
					if (typeof parsed.codeWrap === 'boolean') this.#codeWrap = parsed.codeWrap;
					if (typeof parsed.markdownColor === 'boolean') this.#markdownColor = parsed.markdownColor;
					this.#markdownColors = readMarkdownColors(parsed.markdownColors);
				}
			} catch {
				/* ignore */
			}
		}
		this.#open(this.#view);
		this.#persistable = true;
		applyDocumentTheme(this.effectiveDark);
		applyDocumentText(
			this.#textSize,
			this.#titleSize,
			this.#codeSize,
			this.#codeWrap,
			this.#markdownColor,
			this.#markdownColors
		);

		// Watch system theme changes when following system.
		if (typeof matchMedia !== 'undefined') {
			const mq = matchMedia('(prefers-color-scheme: dark)');
			mq.addEventListener?.('change', (e) => {
				this.systemDark = e.matches;
				if (this.#dark === null) applyDocumentTheme(e.matches);
			});
		}
	}

	#open(view: View) {
		if (this.opened[view]) return;
		this.opened = { ...this.opened, [view]: true };
	}

	#persist() {
		if (!this.#persistable || typeof localStorage === 'undefined') return;
		const snap: Partial<UIState> = {
			sidebarOpen: this.#sidebarOpen,
			dark: this.#dark,
			layout: this.#layout,
			view: this.#view,
			rawMarkdown: this.#rawMarkdown,
			reminderLanguages: this.#reminderLanguages,
			textSize: this.#textSize,
			titleSize: this.#titleSize,
			codeSize: this.#codeSize,
			codeWrap: this.#codeWrap,
			markdownColor: this.#markdownColor,
			markdownColors: this.#markdownColors
		};
		// Preferences only: a full localStorage must not abort the sync or import
		// that is restoring them.
		writeMirror(LS_KEY, JSON.stringify(snap));
	}

	get effectiveDark(): boolean {
		return this.dark ?? this.systemDark;
	}

	toggleSidebar() {
		this.sidebarOpen = !this.sidebarOpen;
	}

	/** The theme as a person picks it: follow the system, or one of the two. */
	get theme(): Theme {
		return this.dark === null ? 'system' : this.dark ? 'dark' : 'light';
	}

	setTheme(theme: Theme) {
		this.dark = theme === 'system' ? null : theme === 'dark';
	}

	toggleRawMarkdown() {
		this.rawMarkdown = !this.rawMarkdown;
	}

	/** Show a view with a fresh search. */
	setView(view: View, labelId: string | null = null) {
		this.view = view;
		this.activeLabelId = labelId;
		// Showing a view closes the phone's Labels screen, wherever the move came from
		// (the palette's "Go to…" used to leave it standing over the new view).
		this.labelsOpen = false;
		this.clearSearch();
		selectionStore.clear();
		this.viewChangeHandler?.();
	}

	/** Restore persisted UI preferences from a full device backup. */
	restoreState(state: {
		sidebarOpen?: boolean;
		dark?: boolean | null;
		layout?: Layout;
		view?: View;
		rawMarkdown?: boolean;
	}): void {
		if (typeof state.sidebarOpen === 'boolean') this.sidebarOpen = state.sidebarOpen;
		if (typeof state.dark === 'boolean' || state.dark === null) this.dark = state.dark;
		if (state.layout === 'grid' || state.layout === 'list') this.layout = state.layout;
		if (isView(state.view)) this.view = state.view;
		if (typeof state.rawMarkdown === 'boolean') this.rawMarkdown = state.rawMarkdown;
	}
}

export const uiStore = new UIStore();
