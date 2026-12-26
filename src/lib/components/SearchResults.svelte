<script lang="ts">
	// What a search shows, whichever view it started on: every note it finds, under the
	// place each one lives in. AppViews puts this in the view's place while a search is on.
	import { SearchX } from '@lucide/svelte';
	import { css, cx } from 'styled-system/css';
	import { button } from 'styled-system/recipes';
	import { emptyStateStyles, viewHeading, viewPage } from '$panda/styles';
	import { skipCardEntrance } from '#lib/cardEntrance.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import {
		noMatchTitle,
		resultsAnnouncement,
		searchEverywhere,
		shownQuery
	} from '#lib/searchResults.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import EmptyState from './EmptyState.svelte';
	import NotesFeed from './NotesFeed.svelte';
	import SearchAnnouncer from './SearchAnnouncer.svelte';
	import SectionHeader from './SectionHeader.svelte';

	const { openNote, startNewNote } = useEditorActions();
	skipCardEntrance();

	const query = $derived(uiStore.search.trim());
	const filters = $derived(uiStore.searchFilters);
	const results = $derived(uiStore.searching ? searchEverywhere(query, filters) : []);

	/** A query that found nothing is a fair title for the note that should exist. */
	function create() {
		// First the note, which belongs to no view while a search is on, then the search it came from.
		startNewNote({ title: query });
		uiStore.clearSearch();
	}
</script>

{#snippet nextSteps()}
	{#if uiStore.searchFiltering}
		<button
			type="button"
			class={button({ variant: 'secondary', size: 'sm' })}
			onclick={() => uiStore.clearSearchFilters()}
		>
			Clear filters
		</button>
	{/if}
	{#if query}
		<button
			type="button"
			class={cx(button({ variant: 'secondary', size: 'sm' }), emptyStateStyles.longAction)}
			onclick={create}
		>
			Create a note titled “{shownQuery(query)}”
		</button>
	{/if}
{/snippet}

{#if uiStore.searching}
	<div class={viewPage} data-search-results>
		<h1 class={viewHeading}>Search results</h1>
		{#each results as { place, notes } (place)}
			<section aria-label={place}>
				<SectionHeader label={place} count={notes.length} />
				<NotesFeed
					{notes}
					onOpen={openNote}
					resetKey={JSON.stringify([query, filters])}
					class={css({ mb: '2xl' })}
				/>
			</section>
		{:else}
			<EmptyState
				icon={SearchX}
				tagline={noMatchTitle(query, filters)}
				description="Searched Notes, Archive and Trash."
				actions={nextSteps}
			/>
		{/each}
	</div>
{/if}
<!-- Always here, so screen readers know the live region before it speaks. -->
<SearchAnnouncer message={uiStore.searching ? resultsAnnouncement(query, filters, results) : ''} />
