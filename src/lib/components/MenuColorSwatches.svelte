<script lang="ts">
	import { Check } from '@lucide/svelte';
	import { Menu } from '@ark-ui/svelte/menu';
	import { menuControlStyles as styles } from '$panda/styles';
	import { NOTE_COLOR_NAMES, NOTE_COLOR_ORDER, type NoteColor } from '#lib/types.js';
	import { cx } from 'styled-system/css';
	import { noteSurface } from 'styled-system/recipes';

	let {
		value,
		onChange,
		onClear
	}: {
		value: NoteColor | null;
		onChange: (color: NoteColor) => void;
		/** Given where no colour at all is allowed: pressing the chosen one lets it go. */
		onClear?: () => void;
	} = $props();
</script>

{#snippet check()}
	<Menu.ItemIndicator class={styles.swatchCheck}>
		<Check size={12} aria-hidden="true" />
	</Menu.ItemIndicator>
{/snippet}

<!-- The note colours as dots in a menu. The caller's group names them. -->
{#if onClear}
	<div class={styles.swatches}>
		{#each NOTE_COLOR_ORDER as color (color)}
			<Menu.CheckboxItem
				value={color}
				checked={value === color}
				closeOnSelect={false}
				onCheckedChange={(checked) => (checked ? onChange(color) : onClear())}
				class={cx(styles.swatch, noteSurface({ color }))}
				aria-label={NOTE_COLOR_NAMES[color]}
				title={NOTE_COLOR_NAMES[color]}
			>
				{@render check()}
			</Menu.CheckboxItem>
		{/each}
	</div>
{:else}
	<Menu.RadioItemGroup
		value={value ?? undefined}
		onValueChange={(details) => {
			// The menu reports a press on the chosen one too.
			if (details.value !== value) onChange(details.value as NoteColor);
		}}
		class={styles.swatches}
	>
		{#each NOTE_COLOR_ORDER as color (color)}
			<Menu.RadioItem
				value={color}
				closeOnSelect={false}
				class={cx(styles.swatch, noteSurface({ color }))}
				aria-label={NOTE_COLOR_NAMES[color]}
				title={NOTE_COLOR_NAMES[color]}
			>
				{@render check()}
			</Menu.RadioItem>
		{/each}
	</Menu.RadioItemGroup>
{/if}
