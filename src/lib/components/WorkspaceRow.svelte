<script lang="ts">
	import { truncate, workspaceStyles } from '$panda/styles';
	import { tick, type Snippet } from 'svelte';
	import { Check, ChevronDown, CloudOff, Download, Pencil, X } from '@lucide/svelte';
	import { css, cx } from 'styled-system/css';
	import {
		button,
		iconButton as iconButtonRecipe,
		input as inputRecipe
	} from 'styled-system/recipes';
	import { hstack } from 'styled-system/patterns';

	let {
		name,
		caption,
		active,
		disabled,
		selectDisabled = disabled,
		expanded,
		icon,
		onselect,
		onexport,
		onexpand,
		onrename,
		onunlink,
		onbusychange,
		actions,
		danger
	}: {
		name: string;
		caption: string;
		active: boolean;
		disabled: boolean;
		/** Selecting the row can stay possible while its other controls are held. */
		selectDisabled?: boolean;
		expanded: boolean;
		icon: Snippet;
		onselect: () => void;
		onexport: () => void;
		onexpand: () => void;
		onrename?: (next: string) => Promise<boolean>;
		onunlink?: () => Promise<boolean>;
		onbusychange: (holdsEscape: boolean) => void;
		actions?: Snippet;
		danger?: Snippet;
	} = $props();

	const styles = workspaceStyles;

	let mode = $state<'idle' | 'rename' | 'confirm'>('idle');
	let working = $state<'rename' | 'unlink' | null>(null);
	let draft = $state('');
	let rowElement: HTMLDivElement | undefined;
	let optionsElement: HTMLDivElement | undefined;
	let expandButton: HTMLButtonElement | undefined;
	let renameInput: HTMLInputElement | undefined;
	let trigger: HTMLElement | null = null;

	const locked = $derived(disabled || working !== null);
	const nameFieldClass = $derived(
		cx(inputRecipe({ variant: 'outline', size: 'sm' }), css({ w: 'full', font: 'inherit' }))
	);
	const chevronClass = $derived(cx(styles.chevron, expanded && styles.chevronOpen));

	function notifyBusy() {
		onbusychange(mode !== 'idle');
	}

	function setMode(next: typeof mode) {
		mode = next;
		notifyBusy();
	}

	function takeFocus(node: HTMLElement) {
		node.focus();
		return () => {
			const focused = document.activeElement;
			if (focused !== node && focused !== document.body && focused !== null) return;
			// The panel is torn down before the menu holding the trigger is shown
			// again, and a hidden control cannot take focus, so wait for the flush.
			void tick().then(() => trigger?.focus());
		};
	}

	function renameField(node: HTMLInputElement) {
		renameInput = node;
		const release = takeFocus(node);
		node.select();
		return () => {
			if (renameInput === node) renameInput = undefined;
			release();
		};
	}

	function startRename(event: MouseEvent) {
		if (!onrename) return;
		trigger = event.currentTarget as HTMLElement;
		draft = name;
		setMode('rename');
	}

	function askUnlink(event?: MouseEvent) {
		if (!onunlink) return;
		trigger = (event?.currentTarget as HTMLElement | undefined) ?? null;
		setMode('confirm');
	}

	function cancel() {
		setMode('idle');
		draft = name;
	}

	async function saveRename() {
		const next = draft.trim();
		if (!onrename || !next || next === name) {
			cancel();
			return;
		}
		working = 'rename';
		const saved = await onrename(next);
		working = null;
		if (saved) setMode('idle');
		else renameInput?.focus();
	}

	async function confirmUnlink() {
		if (!onunlink) return;
		working = 'unlink';
		const done = await onunlink();
		working = null;
		if (done) setMode('idle');
	}

	function onDocumentPointerDown(event: PointerEvent) {
		if (working || !rowElement || rowElement.contains(event.target as Node)) return;
		if (mode === 'rename') void saveRename();
		else if (mode === 'confirm') cancel();
	}

	function onKeyDown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || (mode === 'idle' && !expanded)) return;
		// Claiming the Escape here is what keeps the modal open: the workspace
		// sheet's own handler runs later on window, once this row's state has
		// already settled, and it must not see a second unclaimed Escape.
		event.preventDefault();
		event.stopPropagation();
		if (mode !== 'idle') cancel();
		else {
			// The options go with whatever in them has focus: their button takes it first.
			if (optionsElement?.contains(document.activeElement)) expandButton?.focus();
			onexpand();
		}
	}
</script>

<svelte:document onkeydown={onKeyDown} onpointerdown={onDocumentPointerDown} />

<div
	bind:this={rowElement}
	class={`row ${styles.row}`}
	class:editing={mode !== 'idle'}
	tabindex="-1"
>
	<div class={`front ${styles.frontBase}`} class:active data-front>
		{#if mode === 'confirm'}
			<div class={`panel confirm ${styles.panel}`}>
				<span class={`${styles.glyph} panel-glyph`} aria-hidden="true"><CloudOff size={18} /></span>
				<p class={cx(styles.content, css({ fontSize: 'compact' }))}>
					Stop syncing <strong>{name}</strong> on this device?<span class={styles.caption}>
						Notes stay here as a private workspace.
					</span>
				</p>
				<div class={`panel-actions ${hstack({ gap: 'xs', flexShrink: 0 })}`}>
					<button
						type="button"
						class={button({ variant: 'quiet', size: 'sm' })}
						{@attach takeFocus}
						disabled={working !== null}
						aria-label="Keep syncing {name}"
						onclick={cancel}
					>
						Cancel
					</button>
					<!-- Neutral, not red: nothing is deleted, the notes stay here. -->
					<button
						type="button"
						class={button({ variant: 'secondary', size: 'sm' })}
						disabled={locked}
						aria-label="Yes, stop syncing {name} on this device"
						onclick={() => void confirmUnlink()}
					>
						{working === 'unlink' ? 'Stopping…' : 'Stop syncing'}
					</button>
				</div>
			</div>
		{:else if mode === 'rename'}
			<form
				class={styles.panel}
				onsubmit={(event) => {
					event.preventDefault();
					void saveRename();
				}}
			>
				<span class={styles.glyph} aria-hidden="true">{@render icon()}</span>
				<span class={styles.content}>
					<input
						{@attach renameField}
						bind:value={draft}
						class={nameFieldClass}
						maxlength="60"
						spellcheck="false"
						disabled={working !== null}
						aria-label="Workspace name"
					/>
					<span class={styles.caption}>
						{#if working === 'rename'}Saving…{:else}<span
								class={css({ display: { base: 'none', sm: 'inline' } })}
							>
								Enter saves · Esc cancels
							</span><span class={css({ display: { base: 'inline', sm: 'none' } })}>
								{caption}
							</span>{/if}
					</span>
				</span>
				<div class={`panel-actions ${hstack({ gap: 'xs', flexShrink: 0 })}`}>
					<button
						type="button"
						class={iconButtonRecipe({ size: 'compact' })}
						disabled={working !== null}
						aria-label="Cancel renaming {name}"
						onclick={cancel}
					>
						<X size={16} aria-hidden="true" />
					</button>
					<button
						type="submit"
						class={cx(iconButtonRecipe({ size: 'compact' }), css({ color: 'scrapscache.success' }))}
						disabled={locked || !draft.trim()}
						aria-label="Save name"
					>
						<Check size={16} aria-hidden="true" />
					</button>
				</div>
			</form>
		{:else}
			<button
				type="button"
				class={styles.select}
				disabled={selectDisabled || working !== null}
				aria-label={active ? `${name} is active` : `Switch to ${name}`}
				onclick={onselect}
			>
				<span class={styles.glyph} aria-hidden="true">{@render icon()}</span>
				<span class={styles.content}>
					<span class={cx(css({ display: 'block' }), truncate)}>{name}</span>
					<span class={styles.caption}>{caption}</span>
				</span>
			</button>
		{/if}
		<div class={`tools ${hstack({ gap: '3xs', flexShrink: 0 })}`} hidden={mode !== 'idle'}>
			<button
				type="button"
				class={iconButtonRecipe({ size: 'compact' })}
				disabled={locked}
				title="Export notes"
				aria-label="Export {name}"
				onclick={(event) => {
					event.stopPropagation();
					onexport();
				}}
			>
				<Download size={16} aria-hidden="true" />
			</button>
			<button
				bind:this={expandButton}
				type="button"
				class={iconButtonRecipe({ size: 'compact' })}
				disabled={locked}
				title={expanded ? 'Hide workspace options' : 'Show workspace options'}
				aria-label={expanded ? `Collapse ${name}` : `Expand ${name}`}
				aria-expanded={expanded}
				onclick={(event) => {
					event.stopPropagation();
					onexpand();
				}}
			>
				<span class={chevronClass}><ChevronDown size={16} aria-hidden="true" /></span>
			</button>
		</div>
	</div>

	<div bind:this={optionsElement} class={styles.menu} hidden={!expanded || mode !== 'idle'}>
		{#if onrename}
			<button
				type="button"
				class={styles.manageRow}
				disabled={locked}
				onclick={startRename}
				aria-label="Rename {name}"
			>
				<Pencil size={16} aria-hidden="true" /><span>
					Rename<small>Change this workspace’s name</small>
				</span>
			</button>
		{/if}
		{@render actions?.()}
		{#if onunlink}
			<button
				type="button"
				class={styles.manageRow}
				disabled={locked}
				onclick={askUnlink}
				aria-label="Stop syncing {name} on this device"
			>
				<CloudOff size={16} aria-hidden="true" /><span>
					Stop syncing on this device<small>Notes stay here as a private workspace.</small>
				</span>
			</button>
		{/if}
		{@render danger?.()}
	</div>
</div>
