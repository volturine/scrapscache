<script lang="ts">
	import { Dialog, type DialogRootProps } from '@ark-ui/svelte/dialog';
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	import { portalToAppOverlay } from '#lib/appViewport.js';
	import { layerWhile, type LayerName } from '#lib/backLayers.svelte.js';

	type Part = HTMLAttributes<HTMLDivElement> & Record<symbol, unknown>;

	/**
	 * One Ark dialog: backdrop, positioner and panel, never locking page scroll
	 * (the app shell scrolls its own areas). `classes` takes the dialog recipe
	 * (`portal`, `backdrop`, `positioner`, `panel`); with a `portal` class it
	 * renders into the app overlay box, without one in place, and without a
	 * `backdrop` class it has no backdrop. `positioner` and
	 * `panel` add attributes or handlers to those parts. The panel needs a name:
	 * a `Dialog.Title` inside, or `label`. The browser's Back closes it.
	 */
	let {
		open = true,
		onClose,
		classes,
		positioner,
		panel,
		label,
		layer = 'dialog',
		children,
		...root
	}: Omit<DialogRootProps, 'open' | 'onOpenChange' | 'children'> & {
		open?: boolean;
		onClose: () => void;
		classes: { portal?: string; backdrop?: string; positioner?: string; panel?: string };
		positioner?: Part;
		panel?: Part;
		label?: string;
		layer?: LayerName;
		children: Snippet;
	} = $props();

	layerWhile(
		() => open,
		// svelte-ignore state_referenced_locally
		layer,
		() => onClose()
	);
</script>

{#snippet parts()}
	{#if classes.backdrop}
		<Dialog.Backdrop class={classes.backdrop} />
	{/if}
	<Dialog.Positioner class={classes.positioner} {...positioner}>
		<Dialog.Content class={classes.panel} aria-label={label} {...panel}>
			{@render children()}
		</Dialog.Content>
	</Dialog.Positioner>
{/snippet}

<Dialog.Root
	{open}
	onOpenChange={(details) => {
		if (!details.open) onClose();
	}}
	preventScroll={false}
	{...root}
>
	{#if open}
		{#if classes.portal}
			<div {@attach portalToAppOverlay} class={classes.portal} role="presentation">
				{@render parts()}
			</div>
		{:else}
			{@render parts()}
		{/if}
	{/if}
</Dialog.Root>
