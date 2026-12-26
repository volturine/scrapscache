<script lang="ts">
	import ReminderCalendar, {
		type ReminderDayFilter
	} from '../lib/components/ReminderCalendar.svelte';
	import type { Note } from '#lib/types.js';

	let { notes = [] }: { notes?: Note[] } = $props();
	let selected = $state<ReminderDayFilter | null>(null);
</script>

<ReminderCalendar {notes} bind:selected />
<div data-testid="selected-json">{JSON.stringify(selected)}</div>
