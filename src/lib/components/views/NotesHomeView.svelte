<script lang="ts">
	import PinnedFirstFeed from '#lib/components/PinnedFirstFeed.svelte';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { StickyNote } from '@lucide/svelte';
	import { viewHeading, viewPage } from '$panda/styles';

	const { openNote: openEditor, startNewNote } = useEditorActions();
</script>

<div class={viewPage}>
	<h1 class={viewHeading}>Notes</h1>
	{#if notesStore.activeNotes.length === 0}
		<EmptyState
			icon={StickyNote}
			tagline="Private, offline-first notes with optional end-to-end encrypted sync."
			description="Capture an idea, task, or anything you want to keep."
			actionLabel="Take a note"
			onAction={startNewNote}
		/>
	{:else}
		<PinnedFirstFeed notes={notesStore.activeNotes} onOpen={openEditor} />
	{/if}
</div>
