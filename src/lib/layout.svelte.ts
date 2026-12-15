import { MediaQuery } from 'svelte/reactivity';
import { sideColumn, type SideColumn } from './sideColumn.svelte.js';

const PHONE_MEDIA = '(max-width: 767px)';

export type Layout = 'phone' | 'wide' | 'duoFolded' | 'duoOpen';
export type Navigation = 'tabBar' | 'rail' | 'sidebar';

/** How each layout moves between screens. A new layout fails to compile until it is listed. */
const NAVIGATION: Record<Layout, Navigation> = {
	phone: 'tabBar',
	wide: 'sidebar',
	duoFolded: 'rail',
	duoOpen: 'rail'
};

/** Resolve the active layout from viewport width and side-column presence. */
export function layoutOf(narrow: boolean, column: SideColumn): Layout {
	if (column !== null) return narrow ? 'duoFolded' : 'duoOpen';
	return narrow ? 'phone' : 'wide';
}

let narrowQuery: MediaQuery | null = null;
let narrowMatchMedia: typeof window.matchMedia | undefined;

// Create the MediaQuery lazily (and refresh if tests swap window.matchMedia) so
// module import never locks in a pre-stub matchMedia function.
function readNarrow(): boolean {
	if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
	if (!narrowQuery || narrowMatchMedia !== window.matchMedia) {
		narrowMatchMedia = window.matchMedia;
		narrowQuery = new MediaQuery(PHONE_MEDIA, false);
	}
	return narrowQuery.current;
}

/** The layout on screen now. `narrow` is the window's width alone: a phone, or iPhone Duo folded. */
export const layout: {
	readonly kind: Layout;
	readonly narrow: boolean;
	readonly navigation: Navigation;
} = {
	get kind(): Layout {
		return layoutOf(readNarrow(), sideColumn.side);
	},
	get narrow(): boolean {
		return readNarrow();
	},
	get navigation(): Navigation {
		return NAVIGATION[this.kind];
	}
};
