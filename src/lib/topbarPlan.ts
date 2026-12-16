import type { Layout } from './layout.svelte.js';
import type { View } from './stores/ui.svelte.js';

export type Screen = View | 'labels';
export type ComposerDock = 'none' | 'docked' | 'overlay';

export type TopbarPlan = {
	lead: 'sidebarToggle' | 'title' | 'none';
	/** 'swap': the note bar and the search field take turns (Search button / pencil). */
	search: 'field' | 'swap' | 'none';
	actions: 'bar' | 'column';
};

type LayoutPlanBuilder = (screen: Screen, composer: ComposerDock) => TopbarPlan;

/** Every view has the same search; the Labels screen is a list of places, with nothing to search. */
const duoSearch = (screen: Screen): TopbarPlan['search'] =>
	screen === 'labels' ? 'none' : 'field';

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
