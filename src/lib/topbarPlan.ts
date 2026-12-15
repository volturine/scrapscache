import type { Layout } from './layout.svelte.js';
import type { View } from './stores/ui.svelte.js';

export type Screen = View | 'labels';
export type ScreenSearch = 'filtered' | 'plain' | 'none';

/** Adding a view fails to compile until its search is decided here. */
export const SCREEN_SEARCH = {
	notes: 'filtered',
	label: 'filtered',
	archive: 'filtered',
	trash: 'filtered',
	kanban: 'plain',
	reminders: 'plain',
	labels: 'none'
} as const satisfies Record<Screen, ScreenSearch>;

/** The screens whose search has Label and Filters. */
type FilteredScreen = {
	[S in Screen]: (typeof SCREEN_SEARCH)[S] extends 'filtered' ? S : never;
}[Screen];

export function hasFilters(screen: Screen): screen is FilteredScreen {
	return SCREEN_SEARCH[screen] === 'filtered';
}

export type ComposerDock = 'none' | 'docked' | 'overlay';

export type TopbarPlan = {
	lead: 'sidebarToggle' | 'title' | 'none';
	/** 'swap': the note bar and the search field take turns (Search button / pencil). */
	search: 'field' | 'swap' | 'none';
	actions: 'bar' | 'column';
};

type LayoutPlanBuilder = (screen: Screen, composer: ComposerDock) => TopbarPlan;

const duoSearch = (screen: Screen): TopbarPlan['search'] =>
	SCREEN_SEARCH[screen] === 'none' ? 'none' : 'field';

/** What each layout's top bar shows. Adding a layout fails to compile until it is planned here. */
const PLANS: Record<Layout, LayoutPlanBuilder> = {
	wide: (_screen, composer) => ({
		lead: 'sidebarToggle',
		search: composer === 'docked' ? 'swap' : 'field',
		actions: 'bar'
	}),
	phone: (_screen, composer) => ({
		lead: composer === 'docked' ? 'none' : 'title',
		search: 'none',
		actions: 'bar'
	}),
	duoFolded: (screen) => ({
		lead: 'title',
		search: duoSearch(screen),
		actions: 'column'
	}),
	duoOpen: (screen) => ({
		lead: screen === 'labels' ? 'title' : 'none',
		search: duoSearch(screen),
		actions: 'column'
	})
};

export function topbarPlan(layout: Layout, screen: Screen, composer: ComposerDock): TopbarPlan {
	return PLANS[layout](screen, composer);
}
