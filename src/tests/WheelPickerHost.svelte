<script lang="ts">
	import WheelPicker from '#lib/components/WheelPicker.svelte';

	/** A parent that keeps the picked hour, as the reminder dialog does; `accept` may alter it. */
	let {
		value = $bindable(12),
		accept = (hour) => hour
	}: { value?: number; accept?: (hour: number) => number } = $props();

	const items = Array.from({ length: 24 }, (_, hour) => ({ value: hour, label: String(hour) }));
</script>

<WheelPicker {items} {value} onChange={(hour) => (value = accept(hour))} ariaLabel="Hour" />
