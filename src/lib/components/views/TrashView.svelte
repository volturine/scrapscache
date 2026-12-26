<script lang="ts">
	import { resolve } from '$app/paths';
	import NotesFeed from '#lib/components/NotesFeed.svelte';
	import SectionHeader from '#lib/components/SectionHeader.svelte';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import { focusFirstCard, keyboardFocused } from '#lib/cardFocus.js';
	import { TRASH_PURGE_DAYS } from '#lib/utils.js';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { Info, Trash2 } from '@lucide/svelte';
	import { tick } from 'svelte';
	import { css } from 'styled-system/css';
	import { button, text } from 'styled-system/recipes';
	import { iconSizeSm, notesShell, trashViewStyles, viewHeading, viewPage } from '$panda/styles';

	const { openNote: openEditor } = useEditorActions();
	const trashed = $derived(notesStore.trashedNotes);

	let confirmEmpty = $state(false);
	let emptyButton = $state<HTMLButtonElement | null>(null);
	let noButton = $state<HTMLButtonElement | null>(null);

	// The view stays mounted when another takes its place: the question does not wait there.
	$effect(() => {
		if (uiStore.view !== 'trash' || uiStore.labelsOpen || uiStore.searching) confirmEmpty = false;
	});

	/** Ask, or take the question back; the keyboard goes on with what replaced the pressed button. */
	async function ask(open: boolean) {
		const refocus = keyboardFocused();
		confirmEmpty = open;
		await tick();
		if (refocus) (open ? noButton : emptyButton)?.focus({ preventScroll: true });
	}

	async function emptyTrash() {
		const refocus = keyboardFocused();
		const emptied = notesStore.emptyTrash();
		confirmEmpty = false;
		await emptied;
		if (refocus) void focusFirstCard([]);
	}
</script>

<div class={viewPage}>
	<h1 class={viewHeading}>Trash</h1>
	{#if trashed.length === 0}
		<EmptyState
			icon={Trash2}
			description="Deleted notes stay here for {TRASH_PURGE_DAYS} days before they are deleted forever."
			actionLabel="Back to notes"
			href={resolve('')}
		/>
	{:else}
		<div class={notesShell(uiStore.layout)}>
			<p class={trashViewStyles.banner}>
				<Info class={iconSizeSm} aria-hidden="true" />Notes are deleted forever after {TRASH_PURGE_DAYS}
				days.
			</p>
		</div>
		<SectionHeader label="Trash" count={trashed.length}>
			{#if confirmEmpty}
				<span class={[text({ style: 'caption' }), trashViewStyles.question]}>Delete all?</span>
				<button
					type="button"
					onclick={emptyTrash}
					class={button({ variant: 'danger', size: 'xs' })}
				>
					Yes
				</button>
				<button
					type="button"
					bind:this={noButton}
					onclick={() => void ask(false)}
					class={[button({ variant: 'quiet', size: 'xs' }), trashViewStyles.keep]}
				>
					No
				</button>
			{:else}
				<button
					type="button"
					bind:this={emptyButton}
					onclick={() => void ask(true)}
					class={button({ variant: 'quiet', size: 'xs' })}
				>
					<Trash2 class={iconSizeSm} aria-hidden="true" />Empty trash
				</button>
			{/if}
		</SectionHeader>
		<NotesFeed notes={trashed} onOpen={openEditor} />
	{/if}
</div>
