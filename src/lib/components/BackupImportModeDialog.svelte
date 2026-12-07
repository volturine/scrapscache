<script lang="ts">
	import { Dialog } from '@ark-ui/svelte/dialog';
	import type { BackupImportMode } from '#lib/backup.js';
	import { button, dialog } from 'styled-system/recipes';
	import AppDialog from './AppDialog.svelte';
	import ImportModeChoices from './ImportModeChoices.svelte';

	let {
		open = true,
		busy = false,
		error = '',
		keepImport = false,
		onSelect,
		onClose
	}: {
		open?: boolean;
		busy?: boolean;
		error?: string;
		keepImport?: boolean;
		onSelect: (mode: BackupImportMode) => void | Promise<void>;
		onClose: () => void;
	} = $props();

	let keepButton: HTMLButtonElement | null = $state(null);

	const d = dialog({ size: 'sm', presentation: 'appOverlay' });
</script>

<AppDialog
	{open}
	onClose={() => {
		if (!busy) onClose();
	}}
	classes={d}
	closeOnEscape={!busy}
	closeOnInteractOutside={!busy}
	initialFocusEl={() => keepButton}
	lazyMount
	unmountOnExit
>
	<div class={d.header}>
		<Dialog.Title class={d.title}>
			{keepImport
				? 'How should these Keep notes be imported?'
				: 'How should this backup be imported?'}
		</Dialog.Title>
	</div>

	<div class={d.body}>
		<ImportModeChoices {busy} {keepImport} bind:keepButton {onSelect} />
		{#if error}
			<p class={d.error} role="alert">
				{error}
			</p>
		{/if}
		<div class={d.footer}>
			<button
				type="button"
				disabled={busy}
				onclick={onClose}
				class={button({ variant: 'quiet', size: 'md' })}
			>
				Cancel
			</button>
		</div>
	</div>
</AppDialog>
