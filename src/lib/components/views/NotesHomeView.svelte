<script lang="ts">
	import NotesFeed from '#lib/components/NotesFeed.svelte';
	import SectionHeader from '#lib/components/SectionHeader.svelte';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { StickyNote } from '@lucide/svelte';
	import { css } from 'styled-system/css';
	import { viewHeading, viewPage } from '$panda/styles';

	const { openNote: openEditor, startNewNote } = useEditorActions();

	const pinned = $derived(notesStore.activeNotes.filter((note) => note.pinned));
	const others = $derived(notesStore.activeNotes.filter((note) => !note.pinned));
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
		{#if pinned.length > 0}
			<SectionHeader label="Pinned" count={pinned.length} />
			<NotesFeed
				notes={pinned}
				onOpen={openEditor}
				class={others.length > 0 ? css({ mb: '3xl' }) : ''}
			/>
		{/if}

		{#if others.length > 0}
			{#if pinned.length > 0}
				<SectionHeader label="Others" count={others.length} class={css({ mt: '2xl' })} />
			{/if}
			<NotesFeed notes={others} onOpen={openEditor} />
		{/if}
	{/if}
</div>
