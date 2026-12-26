<script lang="ts">
	import type { Note } from '#lib/types.js';
	import type { Snippet } from 'svelte';
	import { onMount, tick, untrack } from 'svelte';
	import NoteCard from './NoteCard.svelte';
	import MasonryGrid from './MasonryGrid.svelte';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { hstack, vstack } from 'styled-system/patterns';
	import { button, text } from 'styled-system/recipes';
	import { notesShell } from '$panda/styles';

	/** Grid / list feed for notes pages — one place for layout branching. */
	let {
		notes,
		onOpen,
		resetKey,
		class: className = '',
		children
	}: {
		notes: Note[];
		onOpen: (id: string) => void;
		/** What the notes were picked by, for a list that changes with it: another shows its first page. */
		resetKey?: string;
		class?: string;
		children?: Snippet<[Note]>;
	} = $props();

	const PAGE_SIZE = 200;
	/** Cards painted in the first frame of a view; the rest stream in over the next frames. */
	const FIRST_BATCH = 24;
	const BATCH_STEP = 40;
	let pageIndex = $state(0);
	let renderedCount = $state(FIRST_BATCH);
	/**
	 * Only while a page paints in batches. Once it has caught up the page shows in
	 * full, so a list that grows later (a search cleared, a sync) is never capped.
	 */
	let streaming = $state(true);
	const pageCount = $derived(Math.max(1, Math.ceil(notes.length / PAGE_SIZE)));
	const safePageIndex = $derived(Math.min(pageIndex, pageCount - 1));
	const visibleNotes = $derived(
		notes.slice(safePageIndex * PAGE_SIZE, (safePageIndex + 1) * PAGE_SIZE)
	);
	const shownNotes = $derived(streaming ? visibleNotes.slice(0, renderedCount) : visibleNotes);

	let root = $state<HTMLElement | null>(null);
	let streamFrame: number | undefined;

	function pumpStream() {
		if (streamFrame !== undefined) cancelAnimationFrame(streamFrame);
		streaming = true;
		const paint = () => {
			streamFrame = undefined;
			if (renderedCount >= visibleNotes.length) {
				streaming = false;
				return;
			}
			renderedCount += BATCH_STEP;
			streamFrame = requestAnimationFrame(paint);
		};
		streamFrame = requestAnimationFrame(paint);
	}

	/** Go to another page, from its first note: the old offset means nothing on it. */
	async function turnTo(page: number) {
		pageIndex = page;
		renderedCount = FIRST_BATCH;
		pumpStream();
		await tick();
		root?.scrollIntoView({ block: 'start' });
	}

	onMount(() => {
		pumpStream();
		return () => {
			if (streamFrame !== undefined) cancelAnimationFrame(streamFrame);
		};
	});

	function showPage(index: number) {
		pageIndex = index;
		renderedCount = FIRST_BATCH;
		pumpStream();
	}

	$effect.pre(() => {
		void resetKey;
		untrack(() => {
			if (pageIndex > 0) showPage(0);
		});
	});

	const paginationBtn = button({ variant: 'secondary', size: 'sm' });
</script>

<div bind:this={root} class={[notesShell(), className]}>
	{#if uiStore.layout === 'grid'}
		<MasonryGrid notes={shownNotes} {onOpen} {children} />
	{:else}
		<div class={[notesShell('list'), vstack({ gap: 'list', '& > *': { w: 'full' } })]}>
			{#each shownNotes as note (note.id)}
				<div>
					{#if children}
						{@render children(note)}
					{:else}
						<NoteCard {note} {onOpen} />
					{/if}
				</div>
			{/each}
		</div>
	{/if}

	{#if pageCount > 1}
		<nav class={hstack({ justify: 'center', gap: 'md', mt: '2xl' })} aria-label="Note pages">
			<button
				type="button"
				disabled={safePageIndex === 0}
				onclick={() => void turnTo(safePageIndex - 1)}
				class={paginationBtn}
			>
				Previous
			</button>
			<span class={text({ style: 'caption' })}>
				{safePageIndex * PAGE_SIZE + 1}–{Math.min(notes.length, (safePageIndex + 1) * PAGE_SIZE)} of {notes.length}
			</span>
			<button
				type="button"
				disabled={safePageIndex >= pageCount - 1}
				onclick={() => void turnTo(safePageIndex + 1)}
				class={paginationBtn}
			>
				Next
			</button>
		</nav>
	{/if}
</div>
