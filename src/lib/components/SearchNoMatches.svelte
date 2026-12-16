<script lang="ts">
	import { SearchX } from '@lucide/svelte';
	import { button } from 'styled-system/recipes';
	import EmptyState from './EmptyState.svelte';
	import { uiStore, type View } from '#lib/stores/ui.svelte.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import { activeFilterCount } from '#lib/search.js';
	import { noMatchCopy, PLACE_NAMES, shownQuery, type Elsewhere } from '#lib/searchElsewhere.js';

	let {
		here,
		query,
		elsewhere
	}: {
		here: View;
		query: string;
		/** The other places and how many notes the query finds in each. */
		elsewhere: Elsewhere[];
	} = $props();

	const { startNewNote } = useEditorActions();
	const filterCount = $derived(activeFilterCount(uiStore.searchFilters));
	const copy = $derived(noMatchCopy(here, query, elsewhere, filterCount));
	const found = $derived(elsewhere.filter((entry) => entry.count > 0));
	/** A query that found nothing is a fair title for the note that should exist. */
	const canCreate = $derived(query.trim() !== '' && (here === 'notes' || here === 'label'));

	function create() {
		// First the note, which takes after the notes on show, then the search it came from.
		startNewNote({ title: query.trim() });
		uiStore.clearSearch();
	}
</script>

{#snippet nextSteps()}
	{#each found as entry (entry.place)}
		<button
			type="button"
			class={button({ variant: 'primary', size: 'sm' })}
			onclick={() => uiStore.setSearchPlace(entry.place)}
		>
			Show {entry.count} in {PLACE_NAMES[entry.place]}
		</button>
	{/each}
	{#if filterCount > 0}
		<button
			type="button"
			class={button({ variant: 'secondary', size: 'sm' })}
			onclick={() => uiStore.clearSearchFilters()}
		>
			Clear filters
		</button>
	{/if}
	{#if canCreate}
		<button type="button" class={button({ variant: 'secondary', size: 'sm' })} onclick={create}>
			Create a note titled “{shownQuery(query)}”
		</button>
	{/if}
{/snippet}

<EmptyState
	icon={SearchX}
	tagline={copy.title}
	description={copy.description}
	actions={found.length || filterCount > 0 || canCreate ? nextSteps : undefined}
/>
