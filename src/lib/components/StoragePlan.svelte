<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { Format } from '@ark-ui/svelte/format';
	import { HardDrive } from '@lucide/svelte';
	import { css, cx } from 'styled-system/css';
	import { hstack, vstack } from 'styled-system/patterns';
	import { button, text } from 'styled-system/recipes';
	import { progressMeter as meter, syncStyles as styles } from '$panda/styles';
	import ChoiceCard from './ChoiceCard.svelte';
	import { billingStore, type PlanOffer } from '#lib/stores/billing.svelte.js';
	import { syncStore } from '#lib/stores/sync.svelte.js';
	import { syncScheduler } from '#lib/stores/syncScheduler.js';
	import { identityFromSyncKey } from '#lib/syncPairing.js';
	import { isLocalWorkspace } from '#lib/profiles.js';
	import { isNativeApp } from '#lib/native.js';
	import { serverUrl } from '#lib/serverOrigin.svelte.js';

	/**
	 * Cloud storage of the open workspace, in the Sync dialog. `summary` is the
	 * line under the workspaces: how much is used, and the way to more. `plans` is
	 * the step that line opens: the plans to buy, or the one that is held.
	 */
	let {
		view,
		returned = null,
		disabled = false,
		onopen,
		onback
	}: {
		view: 'summary' | 'plans';
		/** How a visit to the payment provider's page ended, when the window has just come back from one. */
		returned?: 'paid' | 'cancelled' | 'managed' | null;
		disabled?: boolean;
		onopen?: () => void;
		onback?: () => void;
	} = $props();

	const status = $derived(billingStore.status);
	const subscription = $derived(status?.subscription ?? null);
	const plan = $derived(billingStore.plan);
	const usage = $derived(syncStore.usage);
	const used = $derived(usage?.storageBytes ?? 0);
	const limit = $derived(usage?.maxBytes ?? plan?.bytes ?? status?.freeBytes ?? 0);
	const native = isNativeApp();

	let working = $state<string | null>(null);
	let error = $state('');
	let info = $state('');
	const leaving = new AbortController();
	onDestroy(() => leaving.abort());

	// The storage limit reaches the app with a sync, so a change of plan is followed by one.
	function resync() {
		void syncScheduler.request(syncStore.activeId);
	}

	async function run(what: string, work: () => Promise<void>) {
		if (working) return;
		working = what;
		error = '';
		info = '';
		try {
			await work();
		} catch (cause) {
			error =
				cause instanceof Error && cause.message
					? cause.message
					: 'That did not work. Try again in a moment.';
		} finally {
			working = null;
		}
	}

	// Back from the payment provider: the plan shows once the provider has told
	// the server. Asked once for a return, not each time this screen is opened.
	let awaited = false;
	$effect(() => {
		const account = syncStore.account;
		if (view !== 'plans' || returned !== 'paid' || !account || awaited) return;
		awaited = true;
		// `run` reads what it is busy with, which must not start this over.
		untrack(() =>
			run('payment', async () => {
				if (await billingStore.awaitPayment(account, leaving.signal)) resync();
				else if (!leaving.signal.aborted)
					info = 'Thank you. The payment is still being confirmed; the plan shows here once it is.';
			})
		);
	});

	function day(time: number): string {
		return new Date(time).toLocaleDateString(undefined, {
			day: 'numeric',
			month: 'long',
			year: 'numeric'
		});
	}

	/** "5 GB", for a plan's badge. */
	function size(bytes: number): string {
		const giga = bytes >= 1e9;
		return new Intl.NumberFormat(undefined, {
			style: 'unit',
			unit: giga ? 'gigabyte' : 'megabyte',
			maximumFractionDigits: 1
		}).format(bytes / (giga ? 1e9 : 1e6));
	}

	function buy(offer: PlanOffer) {
		const account = syncStore.account;
		if (!account) return;
		void run(`buy-${offer.plan.id}-${offer.interval}`, async () => {
			const outcome = await billingStore.buy(account, offer);
			if (outcome === 'purchased') resync();
			else if (outcome === 'pending' && native)
				info =
					'The purchase is waiting for approval. Once it is approved, open this screen again to use the plan.';
		});
	}

	/** `afresh` asks the App Store again first, which may ask for a sign-in. */
	function restore(afresh: boolean) {
		const account = syncStore.account;
		if (!account) return;
		void run(afresh ? 'restore' : 'apply', async () => {
			if (await billingStore.restore(account, afresh)) resync();
			else info = 'This Apple Account has no storage plan to restore.';
		});
	}

	function share() {
		const account = syncStore.account;
		if (!account) return;
		void run('share', async () => {
			const others = syncStore.profiles
				.filter((profile) => !isLocalWorkspace(profile) && profile.id !== syncStore.activeId)
				.map((profile) => identityFromSyncKey(profile.syncKey));
			if (await billingStore.shareFrom(account, others)) resync();
			else info = 'No other workspace on this device has a plan.';
		});
	}

	function manage() {
		const account = syncStore.account;
		if (!account) return;
		void run('manage', async () => {
			await billingStore.manage(account);
		});
	}

	/** The step between asking to withdraw and doing it. */
	let withdrawing = $state(false);

	function moment(time: number): string {
		return new Date(time).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' });
	}

	function withdraw() {
		const account = syncStore.account;
		if (!account) return;
		void run('withdraw', async () => {
			const receipt = await billingStore.withdraw(account);
			withdrawing = false;
			resync();
			info = `Your withdrawal was received on ${moment(receipt.receivedAt)}. ${
				receipt.refunded && receipt.ended
					? 'The plan has ended and the payment is refunded in full to the card or account you paid with.'
					: receipt.refunded
						? 'The payment is refunded in full to the card or account you paid with, and the plan ends shortly.'
						: 'The plan ends and the payment is refunded in full within 14 days.'
			} The payment provider confirms the refund by email.`;
		});
	}

	const otherSynced = $derived(
		syncStore.profiles.some(
			(profile) => !isLocalWorkspace(profile) && profile.id !== syncStore.activeId
		)
	);
	/** Whether this app can open where the subscription is managed. */
	const manageable = $derived(
		subscription !== null && (subscription.source === 'apple') === native
	);
	const muted = text({ style: 'bodyMuted' });
	const caption = cx(
		text({ style: 'caption' }),
		css({ color: 'scrapscache.textMuted', '& a': { textDecoration: 'underline' } })
	);
	const link = cx(caption, styles.linkAction);
</script>

{#snippet usageMeter()}
	<div class={vstack({ gap: 'xs', alignItems: 'stretch' })}>
		<div class={hstack({ justify: 'space-between', fontSize: 'label' })}>
			<span>Cloud storage{plan ? ` · ${plan.name}` : ''}</span>
			<span class={cx(styles.timerText, css({ color: 'scrapscache.textMuted' }))}>
				<Format.Byte value={used} /> of <Format.Byte value={limit} />
			</span>
		</div>
		<div
			class={meter.track}
			role="meter"
			aria-label="Cloud storage used"
			aria-valuemin={0}
			aria-valuemax={limit}
			aria-valuenow={Math.min(used, limit)}
		>
			<div
				class={meter.bar}
				style={`width: ${limit > 0 ? Math.min(100, (used / limit) * 100) : 0}%`}
			></div>
		</div>
	</div>
{/snippet}

{#if view === 'summary'}
	{#if status && syncStore.account}
		<div class={vstack({ gap: 'sm', alignItems: 'stretch' })} data-storage-plan>
			{@render usageMeter()}
			<button
				type="button"
				{disabled}
				class={cx(
					button({ variant: 'quiet', size: 'sm' }),
					css({ color: 'scrapscache.accent', alignSelf: 'flex-start' })
				)}
				onclick={() => onopen?.()}
			>
				{plan ? 'Storage plan' : 'Get more storage'}
			</button>
		</div>
	{/if}
{:else}
	<div class={vstack({ gap: 'lg', alignItems: 'stretch' })} data-storage-plan>
		{@render usageMeter()}
		{#if !status}
			<p class={muted} role="status">
				{working === 'payment' ? 'Confirming the payment…' : 'Asking the server about plans…'}
			</p>
		{:else if subscription && plan}
			<div class={vstack({ gap: 'xs', alignItems: 'stretch' })}>
				<p>
					<strong>{plan.name}</strong> · <Format.Byte value={plan.bytes} />
					{subscription.workspaces > 1
						? `shared by ${subscription.workspaces} workspaces`
						: 'for this workspace'}
				</p>
				<p class={muted}>
					{#if subscription.periodEnd <= Date.now()}
						The last payment did not go through. Storage returns to
						<Format.Byte value={status.freeBytes} /> on {day(subscription.entitledUntil)} unless it does.
					{:else if subscription.renews}
						Renews on {day(subscription.periodEnd)}.
					{:else}
						Ends on {day(subscription.periodEnd)} and does not renew.
					{/if}
				</p>
			</div>
			{#if manageable}
				<button
					type="button"
					disabled={disabled || working !== null}
					class={cx(button({ variant: 'secondary', size: 'md' }), styles.fullButton)}
					onclick={manage}
				>
					{working === 'manage' ? 'Opening…' : 'Change or cancel'}
				</button>
			{:else if subscription.source === 'apple'}
				<p class={muted}>
					Billed by the App Store. Change or cancel it in the iPhone app, or under Subscriptions in
					your Apple Account settings.
				</p>
			{:else}
				<p class={muted}>Billed on the web. Change or cancel it in the web app.</p>
			{/if}
			<p class={caption}>
				When a plan ends, nothing is deleted from your devices. A workspace holding more than
				<Format.Byte value={status.freeBytes} /> stops syncing new changes until it fits again.
			</p>
			{#if subscription.withdrawUntil && !native}
				{#if withdrawing}
					<div class={vstack({ gap: 'sm', alignItems: 'stretch' })} data-withdrawal>
						<p>
							Withdraw from the purchase of {plan.name}? The plan ends now for every workspace under
							it, and the payment is refunded in full.
						</p>
						<button
							type="button"
							disabled={disabled || working !== null}
							class={cx(button({ variant: 'danger', size: 'md' }), styles.fullButton)}
							onclick={withdraw}
						>
							{working === 'withdraw' ? 'Withdrawing…' : 'Confirm withdrawal'}
						</button>
						<button
							type="button"
							disabled={disabled || working !== null}
							class={link}
							onclick={() => (withdrawing = false)}
						>
							Keep the plan
						</button>
					</div>
				{:else}
					<p class={caption}>
						You bought this plan less than 14 days ago and may withdraw from the purchase until
						{day(subscription.withdrawUntil)}.
					</p>
					<button
						type="button"
						disabled={disabled || working !== null}
						class={link}
						onclick={() => (withdrawing = true)}
					>
						Withdraw from the contract here
					</button>
				{/if}
			{/if}
		{:else}
			<p class={muted}>
				Every synced workspace has <Format.Byte value={status.freeBytes} /> of encrypted cloud storage
				for free. A plan gives more, and any of your workspaces can share it.
			</p>
			{#if billingStore.unapplied}
				<p>This Apple Account has a storage plan that does not cover this workspace yet.</p>
				<button
					type="button"
					disabled={disabled || working !== null}
					class={cx(button({ variant: 'primary', size: 'md' }), styles.fullButton)}
					onclick={() => restore(false)}
				>
					{working === 'apply' ? 'Applying…' : 'Use it for this workspace'}
				</button>
			{:else if billingStore.offers.length}
				<div class={css({ display: 'grid', gap: 'sm' })}>
					{#each billingStore.offers as offer (`${offer.plan.id}-${offer.interval}`)}
						<ChoiceCard
							title={`${offer.plan.name} · ${offer.interval === 'year' ? 'Yearly' : 'Monthly'}`}
							caption={`${offer.price} a ${offer.interval}`}
							badge={size(offer.plan.bytes)}
							disabled={disabled || working !== null}
							onclick={() => buy(offer)}
						>
							{#snippet icon()}<HardDrive size={18} />{/snippet}
						</ChoiceCard>
					{/each}
				</div>
				<p class={caption}>
					The plan renews automatically at the price shown until it is cancelled.
					{native
						? 'Cancel at any time in your Apple Account settings, at least a day before it renews.'
						: 'Cancel at any time from here; it then runs to the end of the paid period.'}
					<a href={serverUrl('/terms')} target="_blank" rel="noreferrer">Terms of Service</a>
					·
					<a href={serverUrl('/privacy')} target="_blank" rel="noreferrer">Privacy Policy</a>
				</p>
			{:else if billingStore.shop === null}
				<p class={muted}>Plans for this server cannot be bought in the app.</p>
			{:else}
				<p class={muted}>Plans cannot be bought here right now.</p>
			{/if}
			{#if otherSynced}
				<button type="button" disabled={disabled || working !== null} class={link} onclick={share}>
					{working === 'share' ? 'Looking…' : 'Use the plan of another workspace'}
				</button>
			{/if}
			{#if billingStore.shop === 'apple'}
				<button
					type="button"
					disabled={disabled || working !== null}
					class={link}
					onclick={() => restore(true)}
				>
					{working === 'restore' ? 'Restoring…' : 'Restore purchases'}
				</button>
			{/if}
		{/if}
		{#if error}<p class={text({ tone: 'danger' })} role="alert">{error}</p>{/if}
		{#if info}<p class={muted} role="status">{info}</p>{/if}
		<button type="button" {disabled} class={link} onclick={() => onback?.()}>
			← Back to workspaces
		</button>
	</div>
{/if}
