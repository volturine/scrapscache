<script lang="ts">
	import { resolve } from '$app/paths';
	import PinnedFirstFeed from '#lib/components/PinnedFirstFeed.svelte';
	import { layout } from '#lib/layout.svelte.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { Tag } from '@lucide/svelte';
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

		<PinnedFirstFeed {notes} onOpen={openEditor} resetKey={label.id} />
	{/if}
</div>
