<script lang="ts">
	import { resolve } from '$app/paths';
	import NotesFeed from '#lib/components/NotesFeed.svelte';
	import SectionHeader from '#lib/components/SectionHeader.svelte';
	import { layout } from '#lib/layout.svelte.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { Tag } from '@lucide/svelte';
	import { css } from 'styled-system/css';
	import { hstack } from 'styled-system/patterns';
	import { text } from 'styled-system/recipes';
	import { notesShell, viewHeading, viewPage } from '$panda/styles';

	const { openNote: openEditor } = useEditorActions();

	let lastLabelId: string | null = null;
	/** Behind another view this keeps the label it showed, so its cards stay as the other views' do. */
	const labelId = $derived.by(() => {
		if (uiStore.view === 'label') lastLabelId = uiStore.activeLabelId;
		return lastLabelId;
	});
	const label = $derived(labelId ? notesStore.labelsById.get(labelId) : undefined);
	const notes = $derived(
		label ? notesStore.activeNotes.filter((n) => n.labels.includes(label.id)) : []
	);
	const pinned = $derived(notes.filter((n) => n.pinned));
	const others = $derived(notes.filter((n) => !n.pinned));
	const shell = $derived(notesShell(uiStore.layout));
</script>

<div class={viewPage}>
	{#if !label}
		<EmptyState
			icon={Tag}
			description="This label no longer exists."
			actionLabel="Go to Notes"
			href={resolve('')}
		/>
	{:else if notes.length === 0}
		<EmptyState
			icon={Tag}
			description="Create a note to start collecting ideas under this label."
		/>
	{:else}
		<div class={shell}>
			<!-- The top bar of a folded iPhone Duo names the label already. -->
			<h1
				class={layout.kind === 'duoFolded'
					? viewHeading
					: [hstack({ mb: 'lg', px: 'sm', overflowWrap: 'anywhere' }), text({ style: 'heading' })]}
			>
				{label.name}
			</h1>
		</div>

		{#if pinned.length > 0}
			<SectionHeader label="Pinned" count={pinned.length} />
			<NotesFeed
				notes={pinned}
				onOpen={openEditor}
				resetKey={label.id}
				class={others.length > 0 ? css({ mb: '3xl' }) : ''}
			/>
		{/if}

		{#if others.length > 0}
			{#if pinned.length > 0}
				<SectionHeader label="Others" count={others.length} class={css({ mt: '2xl' })} />
			{/if}
			<NotesFeed notes={others} onOpen={openEditor} resetKey={label.id} />
		{/if}
	{/if}
</div>
