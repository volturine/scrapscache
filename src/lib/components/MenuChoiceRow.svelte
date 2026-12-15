<script lang="ts" generics="T extends string">
	import { Menu } from '@ark-ui/svelte/menu';
	import { menuControlStyles as styles } from '$panda/styles';

	let {
		label,
		options,
		value,
		onChange,
		onClear,
		closeOnChange = false
	}: {
		label: string;
		/** `title` is the full name of a choice whose label is shortened to fit. */
		options: readonly { value: T; label: string; title?: string }[];
		value: T | null;
		onChange: (value: T) => void;
		/** Given where no choice at all is allowed: pressing the chosen one lets it go. */
		onClear?: () => void;
		closeOnChange?: boolean;
	} = $props();

	const labelId = $props.id();
</script>

<!-- A menu row with a name and its choices side by side, on two lines where they do not fit on one. -->
<div class={styles.row}>
	<span id={labelId} class={styles.label}>{label}</span>
	{#if onClear}
		<div role="group" aria-labelledby={labelId} class={styles.segment}>
			{#each options as option (option.value)}
				<Menu.CheckboxItem
					value={option.value}
					checked={option.value === value}
					closeOnSelect={closeOnChange}
					onCheckedChange={(checked) => (checked ? onChange(option.value) : onClear())}
					class={styles.segmentItem}
					aria-label={option.title}
					title={option.title}
				>
					<Menu.ItemText>{option.label}</Menu.ItemText>
				</Menu.CheckboxItem>
			{/each}
		</div>
	{:else}
		<Menu.RadioItemGroup
			value={value ?? undefined}
			onValueChange={(details) => {
				// The menu reports a press on the chosen one too.
				if (details.value !== value) onChange(details.value as T);
			}}
			class={styles.segment}
			aria-labelledby={labelId}
		>
			{#each options as option (option.value)}
				<Menu.RadioItem
					value={option.value}
					closeOnSelect={closeOnChange && option.value !== value}
					class={styles.segmentItem}
					aria-label={option.title}
					title={option.title}
				>
					<Menu.ItemText>{option.label}</Menu.ItemText>
				</Menu.RadioItem>
			{/each}
		</Menu.RadioItemGroup>
	{/if}
</div>
