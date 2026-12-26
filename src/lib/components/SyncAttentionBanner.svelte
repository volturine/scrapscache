<script lang="ts">
	import { iconSizeSm, notesShell, syncAttentionStyles as styles } from '$panda/styles';
	import { CloudOff, TriangleAlert } from '@lucide/svelte';
	import { onMount } from 'svelte';
	import { syncAttentions, type SyncAttentionTone } from '#lib/syncAttention.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { syncScheduler } from '#lib/stores/syncScheduler.js';
	import { syncStore } from '#lib/stores/sync.svelte.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { button } from 'styled-system/recipes';

	let online = $state(typeof navigator === 'undefined' || navigator.onLine !== false);
	let now = $state(Date.now());
	/**
	 * The banners the user put away, each for the workspace it was shown for. One is
	 * forgotten once its state has cleared there.
	 */
	let dismissed = $state<ReadonlySet<string>>(new Set());
	const here = (key: string) => `${syncStore.activeId}\n${key}`;
	const titleId = $props.id();

	const active = $derived(
		syncAttentions({
			deviceReadFailed: notesStore.deviceReadFailed,
			workspaceUnsaved: syncStore.workspaceUnsaved,
			deviceSaveFailed: Object.keys(notesStore.failedNoteSaves).length > 0,
			synced: syncStore.isLoggedIn,
			keyRetired: syncStore.keyRetired,
			issue: syncStore.issue,
			usage: syncStore.usage,
			online,
			lastSync: syncStore.lastSync,
			now
		})
	);
	// The most pressing state that was not put away, so a dismissed warning stays away
	// while a later error comes and goes above it.
	const shown = $derived(active.find((candidate) => !dismissed.has(here(candidate.key))) ?? null);

	$effect(() => {
		// Once a state clears, a return of it is news again.
		const keys = new Set(active.map((candidate) => here(candidate.key)));
		const cleared = (key: string) => key.startsWith(here('')) && !keys.has(key);
		if ([...dismissed].some(cleared))
			dismissed = new Set([...dismissed].filter((key) => !cleared(key)));
	});

	function dismiss(key: string) {
		dismissed = new Set([...dismissed, here(key)]);
	}

	onMount(() => {
		const update = () => {
			online = navigator.onLine !== false;
			now = Date.now();
		};
		window.addEventListener('online', update);
		window.addEventListener('offline', update);
		// Keeps "Offline for 2 days" counting without a reload.
		const timer = setInterval(() => (now = Date.now()), 60_000);
		return () => {
			window.removeEventListener('online', update);
			window.removeEventListener('offline', update);
			clearInterval(timer);
		};
	});

	function act() {
		if (!shown) return;
		if (shown.action === 'retry')
			void syncScheduler.request(syncStore.activeId).catch(() => undefined);
		else if (shown.action === 'open-settings') uiStore.syncOpen = true;
		else if (shown.action === 'read-again') void notesStore.readDeviceAgain();
	}

	const icons: Record<SyncAttentionTone, typeof TriangleAlert> = {
		danger: TriangleAlert,
		warning: TriangleAlert,
		muted: CloudOff
	};
</script>

<!-- Always mounted: screen readers announce what changes inside a live region that
     already exists, not one created together with its text. A polite region of its
     own, not role="status", so it stays apart from the undo bar's. -->
<div
	class={shown ? styles.wrap : undefined}
	aria-live="polite"
	aria-atomic="true"
	data-sync-attention-region
>
	{#if shown}
		{@const Icon = icons[shown.tone]}
		<div class={notesShell(uiStore.layout)}>
			<section
				class={styles.banner({ tone: shown.tone })}
				aria-labelledby={titleId}
				data-sync-attention={shown.kind}
			>
				<Icon class={[iconSizeSm, styles.iconTone[shown.tone]]} aria-hidden="true" />
				<p class={styles.text}>
					<strong id={titleId} class={styles.title}>{shown.title}</strong>
					{shown.body}
				</p>
				<div class={styles.actions}>
					{#if shown.action}
						<button type="button" class={button({ variant: 'primary', size: 'xs' })} onclick={act}>
							{shown.actionLabel}
						</button>
					{/if}
					{#if shown.dismissible}
						<button
							type="button"
							class={button({ variant: 'quiet', size: 'xs' })}
							onclick={() => dismiss(shown.key)}
						>
							Dismiss
						</button>
					{/if}
				</div>
			</section>
		</div>
	{/if}
</div>
