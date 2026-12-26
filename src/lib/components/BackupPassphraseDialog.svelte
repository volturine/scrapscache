<script lang="ts">
	import { backupStyles } from '$panda/styles';
	import { Dialog } from '@ark-ui/svelte/dialog';
	import { BackupOperation } from '#lib/backup.js';
	import { css, cx } from 'styled-system/css';
	import { button, dialog, input } from 'styled-system/recipes';
	import AppDialog from './AppDialog.svelte';

	let {
		open = true,
		mode,
		busy = false,
		error = '',
		notice = '',
		onSubmit,
		onClose
	}: {
		open?: boolean;
		mode: BackupOperation;
		busy?: boolean;
		error?: string;
		/** What the person has to know about the backup just made. */
		notice?: string;
		onSubmit: (passphrase: string) => void | Promise<void>;
		onClose: () => void;
	} = $props();

	let passphrase = $state('');
	let confirmation = $state('');
	let localError = $state('');
	let passphraseInput: HTMLInputElement | null = $state(null);
	const exporting = $derived(mode === BackupOperation.Export);

	// The dialog itself stays mounted, so nothing typed may outlive its closing.
	$effect(() => {
		if (open) return;
		passphrase = '';
		confirmation = '';
		localError = '';
	});

	function submit(event: SubmitEvent) {
		event.preventDefault();
		// The fields stay enabled while it works, so Enter still submits from them.
		if (busy) return;
		localError = '';
		if (exporting && passphrase.length < 12) {
			localError = 'Use at least 12 characters.';
			return;
		}
		if (!passphrase) {
			localError = 'Enter the passphrase.';
			return;
		}
		if (exporting && passphrase !== confirmation) {
			localError = 'The passphrases do not match.';
			return;
		}
		void onSubmit(passphrase);
	}

	const d = dialog({ size: 'sm', presentation: 'appOverlay' });
	const passphraseField = cx(
		input({ variant: 'outline', size: 'md' }),
		css({ w: 'full', py: 'list', fontSize: 'subtitle' })
	);
</script>

<AppDialog
	{open}
	onClose={() => {
		if (!busy) onClose();
	}}
	classes={d}
	closeOnEscape={!busy}
	closeOnInteractOutside={!busy}
	initialFocusEl={() => passphraseInput}
	lazyMount
	unmountOnExit
>
	<div class={d.header}>
		<p class={backupStyles.eyebrow}>Encrypted on this device</p>
		<Dialog.Title class={d.title}>
			{exporting ? 'Protect this backup' : 'Unlock this backup'}
		</Dialog.Title>
		<Dialog.Description class={cx(d.description, backupStyles.description)}>
			{exporting
				? 'Scraps Cache cannot recover this passphrase. Store it separately from the backup file.'
				: 'The passphrase and decrypted notes stay in this browser.'}
		</Dialog.Description>
	</div>

	<form class={cx(d.body, backupStyles.form)} onsubmit={submit}>
		<label class={backupStyles.label}>
			<span class={backupStyles.fieldLabel}> Backup passphrase </span>
			<input
				type="password"
				autocomplete={exporting ? 'new-password' : 'current-password'}
				bind:value={passphrase}
				bind:this={passphraseInput}
				readonly={busy}
				aria-invalid={Boolean(localError || error)}
				class={passphraseField}
			/>
		</label>

		{#if exporting}
			<label class={backupStyles.label}>
				<span class={backupStyles.fieldLabel}> Confirm passphrase </span>
				<input
					type="password"
					autocomplete="new-password"
					bind:value={confirmation}
					readonly={busy}
					aria-invalid={Boolean(localError || error)}
					class={passphraseField}
				/>
			</label>
		{/if}

		{#if localError || error}
			<p class={d.error} role="alert">
				{localError || error}
			</p>
		{:else if notice}
			<p class={d.description} role="alert">{notice}</p>
		{/if}

		<div class={cx(d.footer, backupStyles.footer)}>
			<button
				type="button"
				onclick={onClose}
				disabled={busy}
				class={button({ variant: 'quiet', size: 'md' })}
			>
				{notice ? 'Close' : 'Cancel'}
			</button>
			<button type="submit" disabled={busy} class={button({ variant: 'primary', size: 'md' })}>
				{exporting ? 'Export backup' : 'Unlock and import'}
			</button>
		</div>
	</form>
</AppDialog>
