<script lang="ts">
	import { Dialog } from '@ark-ui/svelte/dialog';
	import { button, dialog } from 'styled-system/recipes';
	import AppDialog from './AppDialog.svelte';

	// Shown in place of the sync dialog when its code could not be loaded.
	let { message, onClose }: { message: string; onClose: () => void } = $props();

	const d = dialog({ size: 'sm', presentation: 'appOverlay' });
</script>

<AppDialog {onClose} classes={d} lazyMount unmountOnExit>
	<div class={d.header}>
		<Dialog.Title class={d.title}>Sync settings</Dialog.Title>
	</div>
	<div class={d.body}>
		<p class={d.error} role="alert">{message}</p>
		<div class={d.footer}>
			<button type="button" onclick={onClose} class={button({ variant: 'quiet', size: 'md' })}>
				Close
			</button>
		</div>
	</div>
</AppDialog>
