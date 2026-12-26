<script lang="ts">
	import { Tooltip } from '@ark-ui/svelte/tooltip';
	import type { Snippet } from 'svelte';
	import { portalToAppOverlay } from '#lib/appViewport.js';
	import type { Placement } from '@zag-js/tooltip';
	import { css } from 'styled-system/css';
	import { tooltip } from '$panda/styles';

	let {
		content,
		placement = 'bottom',
		openDelay = 500,
		closeDelay = 100,
		class: className = '',
		children
	}: {
		content: string;
		placement?: Placement;
		openDelay?: number;
		closeDelay?: number;
		class?: string;
		children: Snippet;
	} = $props();

	let open = $state(false);
</script>

<!-- Ark's own Escape would keep the key from the note or bar under the tooltip, which
     then took a second press to close. A hint is not a layer: it goes along with the press. -->
<svelte:window
	onkeydowncapture={(event) => {
		if (event.key === 'Escape') open = false;
	}}
/>

{#if content}
	<Tooltip.Root
		bind:open
		closeOnEscape={false}
		{openDelay}
		{closeDelay}
		positioning={{ placement, gutter: 6 }}
	>
		<Tooltip.Trigger>
			{#snippet asChild(triggerProps)}
				<span {...triggerProps()} class={[css({ display: 'inline-flex' }), className]}>
					{@render children()}
				</span>
			{/snippet}
		</Tooltip.Trigger>
		<div {@attach portalToAppOverlay}>
			<Tooltip.Positioner>
				<Tooltip.Content class={tooltip}>
					{content}
				</Tooltip.Content>
			</Tooltip.Positioner>
		</div>
	</Tooltip.Root>
{:else}
	{@render children()}
{/if}
