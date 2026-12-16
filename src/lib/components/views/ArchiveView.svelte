<script lang="ts">
	import NotesFeed from '#lib/components/NotesFeed.svelte';
	import SearchAnnouncer from '#lib/components/SearchAnnouncer.svelte';
	import SearchNoMatches from '#lib/components/SearchNoMatches.svelte';
	import { viewSearch } from '#lib/viewSearch.svelte.js';
	import SectionHeader from '#lib/components/SectionHeader.svelte';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { Archive } from '@lucide/svelte';
	import { viewHeading, viewPage } from '$panda/styles';

	const { openNote: openEditor } = useEditorActions();
	const archived = $derived(notesStore.archivedNotes);
	const search = viewSearch('archive', () => archived);
</script>

<div class={viewPage}>
	<h1 class={viewHeading}>Archive</h1>
	{#if archived.length === 0}
		<EmptyState
			icon={Archive}
			description="Archive notes you want to keep without showing them in Notes."
		/>
	{:else if search.notes.length === 0}
		<SearchNoMatches here="archive" query={search.query} elsewhere={search.elsewhere} />
	{:else}
		<SectionHeader label="Archive" count={search.notes.length} />
		<NotesFeed notes={search.notes} onOpen={openEditor} />
	{/if}
	<SearchAnnouncer message={search.announcement} />
</div>
