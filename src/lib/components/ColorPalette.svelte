<script lang="ts">
	import { colorPaletteStyles, popover } from '$panda/styles';
	import { ToggleGroup } from '@ark-ui/svelte/toggle-group';
	import { NOTE_COLOR_NAMES, NOTE_COLOR_ORDER, type NoteColor } from '#lib/types.js';
	import { cx } from 'styled-system/css';
	import { grid } from 'styled-system/patterns';
	import { noteSurface } from 'styled-system/recipes';

	let {
		color,
		onSelect
	}: {
		color: NoteColor;
		onSelect: (c: NoteColor) => void;
	} = $props();
</script>

<ToggleGroup.Root
	class={`${popover} ${grid({ columns: 4, gap: 'md', p: 'lg' })}`}
	value={[color]}
	onValueChange={(details) => {
		const next = (details.value[0] as NoteColor | undefined) ?? color;
		onSelect(next);
	}}
>
	{#each NOTE_COLOR_ORDER as c (c)}
		<ToggleGroup.Item
			value={c}
			class={cx(colorPaletteStyles.swatch, noteSurface({ color: c }))}
			aria-label={NOTE_COLOR_NAMES[c]}
			title={NOTE_COLOR_NAMES[c]}
		>
			{#if c === color}
				<span class={colorPaletteStyles.checkmark}>✓</span>
			{/if}
		</ToggleGroup.Item>
	{/each}
</ToggleGroup.Root>
