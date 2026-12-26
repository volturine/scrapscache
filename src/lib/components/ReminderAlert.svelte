<script lang="ts">
	import { goto } from '$app/navigation';
	import { reminderAlertStyles } from '$panda/styles';
	import { tick } from 'svelte';
	import { fly } from 'svelte/transition';
	import { AlarmClock, X } from '@lucide/svelte';
	import { appClock } from '#lib/appClock.svelte.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import { reminderStore } from '#lib/stores/reminders.svelte.js';
	import { syncStore } from '#lib/stores/sync.svelte.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { formatReminder } from '#lib/utils.js';
	import { pathForView } from '#lib/viewRoutes.js';
	import { iconButton } from 'styled-system/recipes';

	/** More than these would cover a phone, tab bar and all; the rest share one card. */
	const MAX_SHOWN = 3;

	const { closeNote } = useEditorActions();
	const alerts = $derived(reminderStore.alerts.toSorted((a, b) => a.reminder - b.reminder));
	/** The latest due keep a card each, so one that comes due now is always seen. */
	const shown = $derived(alerts.slice(-MAX_SHOWN));
	const rest = $derived(alerts.slice(0, -MAX_SHOWN));
	/**
	 * Whose Reminders the shared card opens: the open workspace's when it lists any of the
	 * rest. A reminder whose note has yet to sync is listed nowhere.
	 */
	const restWorkspaceId = $derived.by(() => {
		const listed = rest.filter((alert) => alert.noteId);
		const here = listed.find((alert) => alert.workspaceId === syncStore.activeId);
		return (here ?? listed.at(-1) ?? rest.at(-1))?.workspaceId ?? syncStore.activeId;
	});
	const restWorkspace = $derived(workspaceName(restWorkspaceId));

	let region = $state<HTMLElement | null>(null);
	/** What had focus before it moved to an alert. */
	let focusedBefore: HTMLElement | null = null;

	/** Named only when the reminder is from a workspace other than the open one. */
	function workspaceName(workspaceId: string): string | null {
		if (workspaceId === syncStore.activeId) return null;
		return syncStore.profiles.find((profile) => profile.id === workspaceId)?.name ?? null;
	}

	function rememberFocus(event: FocusEvent) {
		if (event.relatedTarget instanceof HTMLElement && !region?.contains(event.relatedTarget)) {
			focusedBefore = event.relatedTarget;
		}
	}

	/** A dismissed card takes the focused button with it: the next card gets focus, or what had it before. */
	async function dismiss(wakeIds: string[]) {
		const hadFocus = region?.contains(document.activeElement) ?? false;
		for (const wakeId of wakeIds) reminderStore.dismiss(wakeId);
		if (!hadFocus) return;
		await tick();
		const next = shown.at(-1);
		const card = next && region?.querySelector(`[data-alert="${next.wakeId}"]`);
		const target = card ? card.querySelector<HTMLElement>('[data-dismiss]') : focusedBefore;
		if (target?.isConnected) target.focus({ preventScroll: true });
	}

	/**
	 * The Reminders view lists what is overdue in one workspace, so the alerts of that one
	 * without a card are answered there. The others stay until they are listed too.
	 */
	async function openRest() {
		const workspaceId = restWorkspaceId;
		const listed = rest.filter((alert) => alert.workspaceId === workspaceId && alert.noteId);
		uiStore.paletteOpen = false;
		await closeNote();
		if (workspaceId !== syncStore.activeId) {
			if (!(await reminderStore.host?.openWorkspace(workspaceId))) return;
		}
		for (const alert of listed) reminderStore.dismiss(alert.wakeId);
		// Days picked in the calendar would leave out what is overdue.
		uiStore.reminderFilter = null;
		uiStore.setView('reminders');
		void goto(pathForView('reminders')!);
	}
</script>

<!-- Pressing the cross must not take the caret from a note being written: the card
     it stands on is gone a moment later, and the next words with it. -->
{#snippet dismissButton(label: string, wakeIds: string[])}
	<button
		type="button"
		class={iconButton({ variant: 'ghost', size: 'compact' })}
		aria-label={label}
		data-dismiss
		onmousedown={(event) => event.preventDefault()}
		onclick={() => dismiss(wakeIds)}
	>
		<X class={reminderAlertStyles.dismissIcon} aria-hidden="true" />
	</button>
{/snippet}

{#if alerts.length > 0}
	<div
		bind:this={region}
		class={reminderAlertStyles.root}
		style="top: max(0.75rem, calc(env(safe-area-inset-top, 0px) + 0.35rem))"
		role="region"
		aria-label="Due reminders"
		data-over-modals
		onfocusin={rememberFocus}
	>
		{#each shown as alert (alert.wakeId)}
			{@const workspace = workspaceName(alert.workspaceId)}
			{@const when = formatReminder(alert.reminder, appClock.now)}
			<div
				class={reminderAlertStyles.card}
				role="alert"
				data-alert={alert.wakeId}
				transition:fly={{ y: -16, duration: 180 }}
			>
				<AlarmClock class={reminderAlertStyles.icon} aria-hidden="true" />
				<button
					type="button"
					class={reminderAlertStyles.content}
					onclick={() => reminderStore.open(alert.wakeId)}
				>
					<div class={reminderAlertStyles.title}>
						{alert.title}
					</div>
					<div class={reminderAlertStyles.subtitle}>
						{workspace ? `${when} · ${workspace}` : when}
					</div>
				</button>
				{@render dismissButton('Dismiss reminder', [alert.wakeId])}
			</div>
		{/each}
		{#if rest.length > 0}
			<div class={reminderAlertStyles.card} transition:fly={{ y: -16, duration: 180 }}>
				<AlarmClock class={reminderAlertStyles.icon} aria-hidden="true" />
				<button type="button" class={reminderAlertStyles.content} onclick={openRest}>
					<div class={reminderAlertStyles.title}>{rest.length} more due</div>
					<div class={reminderAlertStyles.subtitle}>
						{restWorkspace ? `Open Reminders · ${restWorkspace}` : 'Open Reminders'}
					</div>
				</button>
				{@render dismissButton(
					'Dismiss the other reminders',
					rest.map((alert) => alert.wakeId)
				)}
			</div>
		{/if}
	</div>
{/if}
