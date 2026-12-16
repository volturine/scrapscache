import type { Note } from './types.js';
import { activeFilterCount, noteCount } from './search.js';
import { matchesElsewhere, noMatchCopy } from './searchElsewhere.js';
import { notesStore } from './stores/notes.svelte.js';
import { uiStore, type View } from './stores/ui.svelte.js';

/**
 * The search as one view shows it: its notes narrowed by the query and the filters, and
 * what it says about them. A view that is not on show keeps its whole list.
 */
export function viewSearch(view: View, pool: () => Note[]) {
	const active = $derived(uiStore.searchingIn(view));
	const query = $derived(active ? uiStore.search.trim() : '');
	const notes = $derived(active ? notesStore.search(query, pool(), uiStore.searchFilters) : pool());
	const noMatches = $derived(active && notes.length === 0);
	const elsewhere = $derived(noMatches ? matchesElsewhere(view, query, uiStore.searchFilters) : []);
	const announcement = $derived.by(() => {
		if (!active) return '';
		if (noMatches)
			return noMatchCopy(view, query, elsewhere, activeFilterCount(uiStore.searchFilters))
				.announcement;
		return query
			? `${noteCount(notes.length)} match “${query}”.`
			: `${noteCount(notes.length)} shown.`;
	});
	return {
		get active() {
			return active;
		},
		get query() {
			return query;
		},
		get notes() {
			return notes;
		},
		get noMatches() {
			return noMatches;
		},
		get elsewhere() {
			return elsewhere;
		},
		get announcement() {
			return announcement;
		}
	};
}
