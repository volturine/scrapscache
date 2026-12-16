import type { Note } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { activeFilterCount, noteCount, type SearchFilters } from '#lib/search.js';

/** Where a note lives: every search looks in all three, and lists them in this order. */
export type SearchPlace = 'Notes' | 'Archive' | 'Trash';

/** The notes a search found in one place. */
export type PlaceResults = { place: SearchPlace; notes: Note[] };

/** What the query and the filters find in each place; a place with nothing is left out. */
export function searchEverywhere(query: string, filters: SearchFilters): PlaceResults[] {
	const find = (pool: Note[]) => notesStore.search(query, pool, filters);
	const active = find(notesStore.activeNotes);
	const results: PlaceResults[] = [
		{
			place: 'Notes',
			notes: [...active.filter((note) => note.pinned), ...active.filter((note) => !note.pinned)]
		},
		{ place: 'Archive', notes: find(notesStore.archivedNotes) },
		{ place: 'Trash', notes: find(notesStore.trashedNotes) }
	];
	return results.filter(({ notes }) => notes.length > 0);
}

/** The longest query a message repeats; the field keeps the whole of it. */
const QUERY_SHOWN = 40;

/** A query as a message repeats it, cut by characters so an emoji stays whole. */
export function shownQuery(query: string): string {
	const characters = Array.from(query.trim());
	return characters.length > QUERY_SHOWN
		? `${characters.slice(0, QUERY_SHOWN - 1).join('')}…`
		: characters.join('');
}

/** The title of a search that found nothing: the query, and the filters when they are part of the reason. */
export function noMatchTitle(query: string, filters: SearchFilters): string {
	const shown = shownQuery(query);
	if (!shown) return 'No notes match these filters';
	return activeFilterCount(filters) > 0
		? `No notes match “${shown}” with these filters`
		: `No notes match “${shown}”`;
}

/** What a screen reader hears of the results: how many notes, and how many in each place. */
export function resultsAnnouncement(
	query: string,
	filters: SearchFilters,
	results: PlaceResults[]
): string {
	if (results.length === 0) return `${noMatchTitle(query, filters)}.`;
	const total = results.reduce((sum, { notes }) => sum + notes.length, 0);
	const shown = shownQuery(query);
	const places = results.map(({ place, notes }) => `${notes.length} in ${place}`).join(', ');
	return `${noteCount(total)} ${shown ? `${total === 1 ? 'matches' : 'match'} “${shown}”` : 'shown'}: ${places}.`;
}
