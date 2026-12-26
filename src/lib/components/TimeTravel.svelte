<script lang="ts">
	import { historyStyles as styles } from '$panda/styles';
	import { Swap } from '@ark-ui/svelte/swap';
	import { ChevronLeft, ChevronRight, X } from '@lucide/svelte';
	import { tick, untrack } from 'svelte';
	import { button, iconButton } from 'styled-system/recipes';
	import { appClock } from '#lib/appClock.svelte.js';
	import {
		loadNoteHistory,
		hydrateHistoryNote,
		type NoteHistoryEntry
	} from '#lib/historyClient.js';
	import {
		describeNoteVersionChange,
		distinctNoteVersions,
		sameVisibleNote,
		type NoteVersionChange
	} from '#lib/noteVersionChange.js';
	import type { Note } from '#lib/types.js';
	import { formatActivityRelative } from '#lib/utils.js';
	import { syncStore } from '#lib/stores/sync.svelte.js';
	import { syncScheduler } from '#lib/stores/syncScheduler.js';
	import { relayNotReached, type SyncAccount } from '#lib/relayClient.js';

	let {
		account,
		note,
		previewEntry,
		restoreConfirmOpen,
		restoringPreview,
		restoreError,
		onPreviewVersion,
		onCancelPreview,
		onStartRestore,
		onCancelRestore,
		onConfirmRestore
	}: {
		account: SyncAccount;
		note: Note;
		previewEntry: NoteHistoryEntry | null;
		restoreConfirmOpen: boolean;
		restoringPreview: boolean;
		restoreError: string;
		onPreviewVersion: (note: Note, entry: NoteHistoryEntry, missingAttachments: number) => void;
		onCancelPreview: () => void;
		onStartRestore: () => void;
		onCancelRestore: () => void;
		onConfirmRestore: () => void;
	} = $props();

	type Row = { entry: NoteHistoryEntry | null; change: NoteVersionChange | null };

	const MAX_TICKS = 24;
	const MAX_DIFF_LINES = 4;

	let entries = $state.raw<NoteHistoryEntry[]>([]);
	// The save of the note the list was last asked for, null until the relay has answered once.
	let loadedFor = $state<number | null>(null);
	let openingId = $state<number | null>(null);
	let loadError = $state('');
	let openError = $state('');
	const error = $derived(openError || loadError);
	let pinned = $state(false);
	// The tick under a mouse pointer and where its preview card sits.
	let hoveredRow = $state<number | null>(null);
	let cardTop = $state(0);
	let anchor = $state<HTMLElement | null>(null);
	let rail = $state<HTMLElement | null>(null);
	let trigger = $state<HTMLButtonElement | null>(null);
	let list = $state<HTMLElement | null>(null);
	let lastPointerType = '';
	let openRequest = 0;
	let loads = 0;
	let shownLoad = 0;

	const versions = $derived(distinctNoteVersions(entries));
	// Row 0 is the live note: its newest save, or "Now" while local edits have not synced.
	const unsynced = $derived(!versions[0] || !sameVisibleNote(versions[0].note, note));
	const rows = $derived<Row[]>([
		...(unsynced ? [{ entry: null, change: null }] : []),
		...versions.map((entry, index) => ({
			entry,
			change: describeNoteVersionChange(entry.note, versions[index + 1]?.note)
		}))
	]);
	const hasHistory = $derived(versions.length > 0 || !!error);
	const liveSummary = $derived(loadedFor === null ? '' : 'Not synced yet');
	const activeRow = $derived(previewEntry ? rowOf(previewEntry) : 0);
	const expanded = $derived(pinned);
	const hoveredCard = $derived(hoveredRow === null || expanded ? null : (rows[hoveredRow] ?? null));
	const tickWidths = $derived(
		rows.map(({ change }) => (change ? 6 + Math.min(4, change.added + change.removed) * 3 : 12))
	);
	const tickStart = $derived(
		Math.max(0, Math.min(activeRow - MAX_TICKS / 2, tickWidths.length - MAX_TICKS))
	);
	const ticks = $derived(
		tickWidths.map((width, row) => ({ width, row })).slice(tickStart, tickStart + MAX_TICKS)
	);
	const extraRows = $derived(error ? 1 : 0);

	function rowOf(shown: NoteHistoryEntry): number {
		const listed = rows.findIndex((row) => row.entry?.historyId === shown.historyId);
		if (listed >= 0) return listed;
		// A later save can replace the version being looked at while it is open. The save
		// that took its place is the oldest one that is not older than it.
		const newer = rows.findLastIndex((row) => !row.entry || row.entry.savedAt >= shown.savedAt);
		return Math.max(0, newer);
	}

	function currentAccount(): boolean {
		return syncStore.account?.accountId === account.accountId;
	}

	// Saves are often seconds apart, so the exact time keeps them distinguishable.
	function exact(at: number): string {
		const date = new Date(at);
		return date.toLocaleString([], {
			month: 'short',
			day: 'numeric',
			year: date.getFullYear() === new Date(appClock.now).getFullYear() ? undefined : 'numeric',
			hour: 'numeric',
			minute: '2-digit',
			second: '2-digit'
		});
	}

	function relative(at: number): string {
		const label = formatActivityRelative(at, appClock.now);
		return label === 'just now' ? 'Just now' : label;
	}

	function failure(cause: unknown, fallback: string): string {
		if (relayNotReached(cause)) return 'The server could not be reached.';
		return cause instanceof Error ? cause.message : fallback;
	}

	async function load() {
		const mine = ++loads;
		const savedAt = note.updatedAt;
		try {
			const loaded = await loadNoteHistory(account, note.id);
			if (mine < shownLoad || !currentAccount()) return;
			shownLoad = mine;
			entries = loaded.filter((entry) => entry.note.id === note.id);
			loadedFor = savedAt;
			loadError = '';
		} catch (cause) {
			// The list on screen stays good when a newer one cannot be had.
			if (mine < shownLoad || loadedFor !== null) return;
			// Being offline is no error: the list is loaded with the next sync that goes through.
			loadError = relayNotReached(cause) ? '' : failure(cause, 'Could not load note history.');
		}
	}

	/** The relay may have a version of this note the list does not. */
	let outdated = $state(true);
	/** After a sync, a restore's included; one that left the listed note as it was changes nothing. */
	function noteSynced() {
		if (loadedFor !== note.updatedAt || unsynced) outdated = true;
	}
	$effect(() => {
		void syncStore.lastSync;
		untrack(noteSynced);
	});
	// Another window's sync does not say what it saved.
	$effect(() =>
		syncScheduler.whenSynced((pid, saved) => {
			if (pid === syncStore.activePid && !saved) noteSynced();
		})
	);

	// Rows do not change under a finger or the keyboard, nor beside the version being read.
	$effect(() => {
		if (!outdated || (loadedFor !== null && (pinned || previewEntry))) return;
		outdated = false;
		untrack(() => void load());
	});

	// Touch has no hover, so a tap pins the panel open until the next tap elsewhere.
	$effect(() => {
		if (!pinned) return;
		const dismiss = (event: PointerEvent) => {
			if (!(event.target instanceof Node) || !rail?.contains(event.target)) pinned = false;
		};
		document.addEventListener('pointerdown', dismiss, true);
		return () => document.removeEventListener('pointerdown', dismiss, true);
	});

	function rowButtons(): HTMLButtonElement[] {
		return [...(list?.querySelectorAll<HTMLButtonElement>('[data-history-row]') ?? [])];
	}

	/** Keyboard only: a tap or click must never move focus out of the note. */
	async function expandFromKeyboard() {
		pinned = true;
		await tick();
		const rows = rowButtons();
		(rows[activeRow] ?? rows[0])?.focus({ preventScroll: true });
		rows[activeRow]?.scrollIntoView?.({ block: 'nearest' });
	}

	export function cancelOpening() {
		openRequest++;
		openingId = null;
	}

	export function dismissList(): boolean {
		if (!pinned && openingId === null) return false;
		cancelOpening();
		pinned = false;
		void tick().then(() => trigger?.focus({ preventScroll: true }));
		return true;
	}

	function handleListKeyDown(event: KeyboardEvent) {
		if (event.key === 'Escape' && expanded) {
			event.preventDefault();
			event.stopPropagation();
			dismissList();
			return;
		}
		const rows = rowButtons();
		const index = rows.indexOf(document.activeElement as HTMLButtonElement);
		if (index < 0) return;
		const target =
			event.key === 'ArrowDown'
				? rows[Math.min(index + 1, rows.length - 1)]
				: event.key === 'ArrowUp'
					? rows[Math.max(index - 1, 0)]
					: event.key === 'Home'
						? rows[0]
						: event.key === 'End'
							? rows[rows.length - 1]
							: null;
		if (!target) return;
		event.preventDefault();
		target.focus();
		target.scrollIntoView?.({ block: 'nearest' });
	}

	async function openVersion(entry: NoteHistoryEntry) {
		const request = ++openRequest;
		openingId = entry.historyId;
		openError = '';
		try {
			const { note: version, missingAttachments } = await hydrateHistoryNote(account, entry);
			if (request !== openRequest || !currentAccount()) return;
			pinned = false;
			onPreviewVersion(version, entry, missingAttachments);
		} catch (cause) {
			if (request === openRequest) openError = failure(cause, 'Could not load this note version.');
		} finally {
			if (request === openRequest) openingId = null;
		}
	}

	function selectRow(index: number) {
		if (lastPointerType === 'touch') pinned = false;
		const entry = rows[index]?.entry;
		if (index === 0 || !entry) {
			cancelOpening();
			if (previewEntry) onCancelPreview();
			return;
		}
		if (entry.historyId !== previewEntry?.historyId) void openVersion(entry);
	}

	function stepOlder() {
		const next = rows[activeRow + 1]?.entry;
		if (next) void openVersion(next);
	}

	function stepNewer() {
		selectRow(activeRow - 1);
	}

	// Like T3 Code's message rail: the nearest tick follows the pointer and shows its card.
	function trackTick(clientY: number) {
		let nearest: { row: number; center: number; distance: number } | null = null;
		for (const tick of trigger?.querySelectorAll<HTMLElement>('[data-tick]') ?? []) {
			const box = tick.getBoundingClientRect();
			const center = box.top + box.height / 2;
			const distance = Math.abs(clientY - center);
			if (!nearest || distance < nearest.distance)
				nearest = { row: Number(tick.dataset.tick), center, distance };
		}
		if (!nearest || !anchor) return;
		hoveredRow = nearest.row;
		cardTop = nearest.center - anchor.getBoundingClientRect().top;
	}

	// A finger works like the mouse: drag along the rail to scrub versions, lift (or tap) to open
	// the one under it. The list opens only from the keyboard.
	let scrub: { pointerId: number } | null = null;
	// The click a lift produces, if any, is already handled by the lift.
	let liftClickUntil = 0;

	function handleTriggerPointerDown(event: PointerEvent) {
		if (event.pointerType !== 'touch') return;
		scrub = { pointerId: event.pointerId };
		trigger?.setPointerCapture(event.pointerId);
		trackTick(event.clientY);
	}

	function handleTriggerPointerMove(event: PointerEvent) {
		if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
			trackTick(event.clientY);
			return;
		}
		if (!scrub || event.pointerId !== scrub.pointerId) return;
		trackTick(event.clientY);
	}

	function handleTriggerPointerUp(event: PointerEvent) {
		if (!scrub || event.pointerId !== scrub.pointerId) return;
		const row = hoveredRow;
		scrub = null;
		hoveredRow = null;
		liftClickUntil = event.timeStamp + 500;
		if (row !== null) selectRow(row);
	}

	function cancelScrub() {
		scrub = null;
		hoveredRow = null;
	}

	function handleTriggerClick(event: MouseEvent) {
		if (event.timeStamp < liftClickUntil) return;
		// Enter or Space on the focused rail: open the list and move into it.
		if (event.detail === 0) void expandFromKeyboard();
		else if (hoveredRow !== null) selectRow(hoveredRow);
	}
</script>

{#snippet stats(added: number, removed: number)}
	{#if added || removed}
		<span class={styles.rowStats}>
			{#if added}<span class={styles.added}>+{added}</span>{/if}
			{#if removed}<span class={styles.removed}>−{removed}</span>{/if}
		</span>
	{/if}
{/snippet}

{#if hasHistory}
	<div class={styles.railAnchor} bind:this={anchor}>
		<nav
			bind:this={rail}
			class={styles.rail}
			aria-label="Note version history"
			data-expanded={expanded || undefined}
			style:--history-ticks={ticks.length}
			style:--history-rows={rows.length + extraRows}
			onpointerdown={(event) => (lastPointerType = event.pointerType)}
			onfocusout={(event) => {
				if (!(event.relatedTarget instanceof Node) || !rail?.contains(event.relatedTarget))
					pinned = false;
			}}
		>
			<Swap.Root swap={expanded} class={styles.swap}>
				<Swap.Indicator type="off" class={styles.ticksLayer}>
					<button
						bind:this={trigger}
						type="button"
						class={styles.trigger}
						aria-label={`Version history, ${versions.length} saved ${versions.length === 1 ? 'version' : 'versions'}`}
						aria-expanded={expanded}
						aria-controls="note-history-versions"
						onpointerdown={handleTriggerPointerDown}
						onpointermove={handleTriggerPointerMove}
						onpointerup={handleTriggerPointerUp}
						onpointercancel={cancelScrub}
						onpointerleave={() => {
							if (!scrub) hoveredRow = null;
						}}
						onclick={handleTriggerClick}
					>
						{#each ticks as mark (mark.row)}
							<span
								class={styles.tick}
								style:width="{mark.width}px"
								data-tick={mark.row}
								data-active={mark.row === activeRow || undefined}
								data-hovered={mark.row === hoveredRow || undefined}
								aria-hidden="true"
							></span>
						{/each}
					</button>
				</Swap.Indicator>
				<Swap.Indicator type="on" class={styles.panelLayer}>
					<div class={styles.panel}>
						<div class={styles.panelHeader}>
							<span>History</span>
							<span class={styles.panelCount}>
								{versions.length}
								{versions.length === 1 ? 'version' : 'versions'}
							</span>
						</div>
						<div
							id="note-history-versions"
							class={['scrollable note-scrollbar-hidden', styles.list]}
							role="toolbar"
							aria-orientation="vertical"
							aria-label="Saved versions"
							tabindex="-1"
							bind:this={list}
							onkeydown={handleListKeyDown}
						>
							{#each rows as row, index (row.entry?.historyId ?? 'now')}
								<button
									type="button"
									class={styles.row}
									data-history-row
									data-loading={(row.entry && openingId === row.entry.historyId) || undefined}
									aria-current={activeRow === index ? 'true' : undefined}
									title={row.entry ? exact(row.entry.savedAt) : undefined}
									onclick={() => selectRow(index)}
								>
									<span class={styles.rowTop}>
										<span class={styles.rowLabel}>
											<span class={styles.rowTime}>
												{row.entry ? relative(row.entry.savedAt) : 'Now'}
											</span>
											{#if index === 0 && row.entry}
												<span class={styles.rowBadge}>Current</span>
											{/if}
										</span>
										{#if row.change}{@render stats(row.change.added, row.change.removed)}{/if}
									</span>
									<span class={styles.rowSummary}>{row.change?.summary ?? liveSummary}</span>
								</button>
							{/each}
							{#if error}
								<p class={styles.message} role="alert">{error}</p>
							{/if}
						</div>
					</div>
				</Swap.Indicator>
			</Swap.Root>
		</nav>
		{#if hoveredCard}
			<!-- Pointer-only preview; the same details are in the keyboard-reachable list. -->
			<div class={styles.tickCard} style:top="{cardTop}px" aria-hidden="true">
				<p class={styles.tickCardTitle}>
					<span>{hoveredCard.entry ? relative(hoveredCard.entry.savedAt) : 'Now'}</span>
					{#if hoveredCard.change}{@render stats(
							hoveredCard.change.added,
							hoveredCard.change.removed
						)}{/if}
				</p>
				{#if !hoveredCard.change?.summaryInDiff}
					<p class={styles.tickCardText}>{hoveredCard.change?.summary ?? liveSummary}</p>
				{/if}
				{#if hoveredCard.change?.diff.length}
					{@const diff = hoveredCard.change.diff}
					<ul class={styles.tickDiff}>
						{#each diff.slice(0, MAX_DIFF_LINES) as line, index (index)}
							<li
								class={[styles.tickDiffLine, line.kind === 'added' ? styles.added : styles.removed]}
							>
								{line.kind === 'added' ? '+' : '−'}
								{line.text}
							</li>
						{/each}
						{#if diff.length > MAX_DIFF_LINES}
							<li class={styles.tickDiffMore}>
								{diff.length - MAX_DIFF_LINES} more {diff.length - MAX_DIFF_LINES === 1
									? 'line'
									: 'lines'}
							</li>
						{/if}
					</ul>
				{/if}
			</div>
		{/if}
	</div>
{/if}

{#if previewEntry}
	<div class={styles.bar} role="group" aria-label="Time travel">
		<!-- Only the left side changes while confirming; Restore and X stay put and confirm or cancel. -->
		<div class={styles.barStack}>
			<div
				class={styles.barState}
				inert={restoreConfirmOpen}
				data-hidden={restoreConfirmOpen || undefined}
			>
				<button
					type="button"
					class={iconButton({ variant: 'ghost', size: 'compact' })}
					aria-label="Older version"
					title="Older version"
					onclick={stepOlder}
					disabled={restoringPreview || activeRow >= rows.length - 1}
				>
					<ChevronLeft size={18} aria-hidden="true" />
				</button>
				{#key previewEntry.historyId}
					<div class={styles.barLabel} aria-live="polite">
						<span class={styles.barTime}>{relative(previewEntry.savedAt)}</span>
						<span class={styles.barDate}>{exact(previewEntry.savedAt)}</span>
					</div>
				{/key}
				<button
					type="button"
					class={iconButton({ variant: 'ghost', size: 'compact' })}
					aria-label={activeRow <= 1 ? 'Back to current note' : 'Newer version'}
					title={activeRow <= 1 ? 'Back to current note' : 'Newer version'}
					onclick={stepNewer}
					disabled={restoringPreview}
				>
					<ChevronRight size={18} aria-hidden="true" />
				</button>
			</div>
			<div
				class={styles.barState}
				inert={!restoreConfirmOpen}
				data-hidden={!restoreConfirmOpen || undefined}
			>
				<span class={styles.barPrompt}>Restore this version?</span>
			</div>
		</div>
		<span class={styles.barDivider} aria-hidden="true"></span>
		<button
			type="button"
			class={[button({ variant: 'primary', size: 'xs' }), styles.barAction]}
			data-history-restore-action={restoreConfirmOpen ? 'confirm' : 'start'}
			aria-label={restoreConfirmOpen ? 'Confirm restore' : undefined}
			onclick={restoreConfirmOpen ? onConfirmRestore : onStartRestore}
			disabled={restoringPreview || openingId !== null}
		>
			{restoringPreview ? 'Restoring…' : 'Restore'}
		</button>
		<button
			type="button"
			class={iconButton({ variant: 'ghost', size: 'compact' })}
			aria-label={restoreConfirmOpen ? 'Cancel restore' : 'Close time travel'}
			title={restoreConfirmOpen ? 'Cancel restore' : 'Close time travel'}
			onclick={restoreConfirmOpen ? onCancelRestore : onCancelPreview}
			disabled={restoringPreview}
		>
			<X size={18} aria-hidden="true" />
		</button>
		{#if restoreError}<p class={styles.barError} role="alert">{restoreError}</p>{/if}
	</div>
{/if}
