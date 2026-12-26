<script lang="ts">
	import NotesFeed from './NotesFeed.svelte';
	import SectionHeader from './SectionHeader.svelte';
	import type { Note } from '#lib/types.js';
	import { css } from 'styled-system/css';

	let {
		notes,
		onOpen,
		resetKey
	}: { notes: Note[]; onOpen: (id: string) => void; resetKey?: string } = $props();

	const pinned = $derived(notes.filter((note) => note.pinned));
	const others = $derived(notes.filter((note) => !note.pinned));
</script>

{#if pinned.length > 0}
	<SectionHeader label="Pinned" count={pinned.length} />
	<NotesFeed
		notes={pinned}
		{onOpen}
		{resetKey}
		class={others.length > 0 ? css({ mb: '3xl' }) : ''}
	/>
{/if}

{#if others.length > 0}
	{#if pinned.length > 0}
		<SectionHeader label="Others" count={others.length} class={css({ mt: '2xl' })} />
	{/if}
	<NotesFeed notes={others} {onOpen} {resetKey} />
{/if}
