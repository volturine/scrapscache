<script lang="ts">
	import { backupStyles } from '$panda/styles';
	import { Dialog } from '@ark-ui/svelte/dialog';
	import type { BackupImportMode } from '#lib/backup.js';
	import { cx } from 'styled-system/css';
	import { button, dialog } from 'styled-system/recipes';
	import AppDialog from './AppDialog.svelte';
	import ImportModeChoices from './ImportModeChoices.svelte';

	let {
		open = true,
		busy = false,
		error = '',
		keepImport = false,
		missing = 0,
		onSelect,
		onClose,
		finalFocusEl
	}: {
		open?: boolean;
		busy?: boolean;
		error?: string;
		keepImport?: boolean;
		/** How many attachments are neither in the backup nor on this device. */
		missing?: number;
		onSelect: (mode: BackupImportMode) => void | Promise<void>;
		onClose: () => void;
		/** Where focus goes when this closes: what opened the import is long gone. */
		finalFocusEl?: () => HTMLElement | null;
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
	{finalFocusEl}
	lazyMount
	unmountOnExit
>
	<div class={d.header}>
		<Dialog.Title class={d.title}>
			{keepImport
				? 'How should these Keep notes be imported?'
				: 'How should this backup be imported?'}
		</Dialog.Title>
		{#if missing > 0}
			<Dialog.Description class={cx(d.description, backupStyles.description)}>
				{missing === 1
					? '1 attachment is neither in this backup nor on this device, and may be missing from the restored notes.'
					: `${missing} attachments are neither in this backup nor on this device, and may be missing from the restored notes.`}
			</Dialog.Description>
		{/if}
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
