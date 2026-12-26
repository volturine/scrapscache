<script lang="ts">
	import { Dialog } from '@ark-ui/svelte/dialog';
	import { css, cx } from 'styled-system/css';
	import { button, dialog } from 'styled-system/recipes';
	import AppDialog from './AppDialog.svelte';

	let { message, onClose }: { message: string; onClose: () => void } = $props();

	const d = dialog({ presentation: 'appOverlay' });
	// What is in the way may be a photo, a canvas or the sync dialog, still open under this.
	const portal = cx(d.portal, css({ zIndex: 110 }));
</script>

<!-- Tells why a note link could not open; mounted only while there is something to say. -->
<AppDialog {onClose} classes={{ ...d, portal }}>
	<div class={d.header}>
		<Dialog.Title class={d.title}>Can't open this note</Dialog.Title>
	</div>
	<div class={d.body}>
		<Dialog.Description class={d.description}>{message}</Dialog.Description>
		<div class={d.footer}>
			<button type="button" onclick={onClose} class={button({ variant: 'primary', size: 'md' })}>
				OK
			</button>
		</div>
	</div>
</AppDialog>
