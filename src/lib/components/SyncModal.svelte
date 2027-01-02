<script lang="ts">
	import { friendlySyncError } from '#lib/syncAttention.js';
	import { composing } from '#lib/imeEnter.js';
	import ChoiceCard from './ChoiceCard.svelte';
	import { progressMeter as meter, syncStyles as styles } from '$panda/styles';
	import { css, cx } from 'styled-system/css';
	import { button, dialog, iconButton, input, text } from 'styled-system/recipes';
	import { hstack, vstack } from 'styled-system/patterns';
	import WorkspaceRow from './WorkspaceRow.svelte';
	import StoragePlan from './StoragePlan.svelte';
	import { billingStore } from '#lib/stores/billing.svelte.js';
	import TurnstileWidget from './TurnstileWidget.svelte';
	import PairingQrScanner from './PairingQrScanner.svelte';
	import { loadTurnstileNeed, type TurnstileNeed } from '#lib/turnstileOrigin.js';
	import { onDestroy, onMount, tick } from 'svelte';
	import QRCode from 'qrcode';
	import { Clipboard } from '@ark-ui/svelte/clipboard';
	import { Dialog } from '@ark-ui/svelte/dialog';
	import { Format } from '@ark-ui/svelte/format';
	import { Progress } from '@ark-ui/svelte/progress';
	import { createPairingUrl, formatPairingCode, normalizePairingCode } from '#lib/syncPairing.js';
	import { appLinkBase } from '#lib/serverOrigin.svelte.js';
	import { syncStore } from '#lib/stores/sync.svelte.js';
	import {
		startDeviceLink,
		startExistingDeviceLink,
		type StartedDeviceLink
	} from '#lib/deviceLink.js';
	import { waitForDeviceLink } from '#lib/deviceLinkWait.js';
	import type { SyncAccount } from '#lib/relayClient.js';
	import { profileCoordinator } from '#lib/stores/profiles.svelte.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { syncScheduler } from '#lib/stores/syncScheduler.js';
	import { buildProfileMarkdownNotes, isLocalWorkspace } from '#lib/profiles.js';
	import { buildNotesMarkdownZip, safeSegment } from '#lib/notesMarkdownExport.js';
	import { estimateProfileBytes } from '#lib/db/idb.js';
	import { saveFile } from '#lib/saveFile.js';
	import {
		Cloud,
		CloudOff,
		FolderPlus,
		MonitorSmartphone,
		RefreshCw,
		ScanQrCode,
		Trash2,
		X
	} from '@lucide/svelte';
	import { portalToAppOverlay } from '#lib/appViewport.js';
	import { layerWhile } from '#lib/backLayers.svelte.js';

	let {
		onClose,
		initialPairingCode = '',
		planReturn = null
	}: {
		onClose: () => void;
		initialPairingCode?: string;
		/** How a visit to the payment provider's page ended, when the window has just come back from one. */
		planReturn?: 'paid' | 'cancelled' | 'managed' | null;
	} = $props();
	let mode = $state<
		'menu' | 'new' | 'register' | 'link' | 'waiting' | 'pairing' | 'confirm' | 'plan'
	>(
		// svelte-ignore state_referenced_locally
		planReturn ? 'plan' : 'menu'
	);
	/** The heading of the step shown, which names it. */
	let stepTitle = $state<HTMLElement | null>(null);
	let shownStep = 'menu';
	// The button that moves on goes with its step, and focus with it. The new step's
	// heading takes it, so a screen reader says where the dialog is now; not a field,
	// which would raise a phone's keyboard.
	$effect(() => {
		if (mode === shownStep) return;
		shownStep = mode;
		void tick().then(() => {
			if (document.activeElement === document.body) stepTitle?.focus();
		});
	});
	let code = $state('');
	let scanningQr = $state(false);
	let error = $state('');
	let info = $state('');
	type Operation =
		| 'create'
		| 'connect'
		| 'export'
		| 'pair'
		| 'rename'
		| 'sync'
		| 'switch'
		| 'unlink'
		| 'delete'
		| 'force-sync'
		| 'replace-key';
	let operation = $state<Operation | null>(null);
	/** What was just copied, for its "Copied" moment. */
	let copied = $state<'code' | 'link' | null>(null);
	let qrDataUrl = $state('');
	let copyFlashTimer: ReturnType<typeof setTimeout> | null = null;
	let waiting = $state<StartedDeviceLink | null>(null);
	/**
	 * The account whose key the link under way hands over. Taken when the link starts:
	 * the key sent is the one of the workspace it was started for, whichever workspace
	 * the window shows by the time the other device answers.
	 */
	let sharing: SyncAccount | null = null;
	let now = $state(Date.now());
	/** Stops the wait for the other device of the link under way. */
	let watching: AbortController | null = null;
	let confirmation = $state<'delete' | 'force' | 'remove' | 'new-key' | null>(null);
	let confirmTarget = $state<string | null>(null);
	let expandedId = $state<string | null>(null);
	let newName = $state('');
	let promoteSource = $state<string | null>(null);
	// Account creation, including recovery that may recreate the account, needs a Turnstile token
	// when the sync server names a challenge origin. Until the server has answered (null), or when
	// it could not be asked or its check cannot open here, those actions stay off. Each surface owns
	// its own single-use widget.
	let turnstile = $state<TurnstileNeed | null>(null);
	const turnstileOrigin = $derived(turnstile?.kind === 'check' ? turnstile.origin : '');
	const checkBlocked = $derived(
		turnstile === null || turnstile.kind === 'unknown' || turnstile.kind === 'unsupported'
	);
	let registerCheck = $state<TurnstileWidget>();
	let registerToken = $state('');
	let confirmCheck = $state<TurnstileWidget>();
	let confirmToken = $state('');

	// What the server sells and what covers the open workspace: asked in the
	// background, and the dialog shows nothing about plans until it is known.
	$effect(() => {
		const account = syncStore.account;
		if (account) void billingStore.refresh(account);
		else billingStore.show(null);
	});

	const authenticationFailed = $derived(syncStore.issue?.kind === 'sign-in');
	let syncError = $derived(syncStore.lastError ?? '');
	const confirmProfile = $derived(
		syncStore.profiles.find((profile) => profile.id === confirmTarget) ?? syncStore.activeProfile
	);

	// Background pulls and outbox retries are silent and hold nothing up: a workspace
	// change takes over from a sync instead of waiting on the relay. Only a sync
	// started from this modal owns its visible "Syncing" state.
	const syncing = $derived(operation === 'sync' || operation === 'force-sync');
	const busy = $derived(operation !== null || profileCoordinator.switching);
	// "Sync now" waits on the relay too, so it holds up neither a switch nor leaving:
	// the sync goes on in the background.
	const leaveBlocked = $derived(busy && operation !== 'sync');

	// Approximate on-device footprint per saved key. Measured when the modal
	// opens and after any operation that can change what is stored, rather than
	// reactively, so opening the modal costs one pass instead of one per sync.
	let sizes = $state<Record<string, number>>({});
	let sizeGeneration = 0;
	async function refreshSizes() {
		const generation = ++sizeGeneration;
		const ids = syncStore.profiles.map((profile) => profile.id);
		const entries = await Promise.all(
			ids.map(async (id) => [id, await estimateProfileBytes(id).catch(() => 0)] as const)
		);
		if (generation === sizeGeneration) sizes = Object.fromEntries(entries);
	}
	void refreshSizes();

	async function runOperation<T>(
		kind: Operation,
		fallback: string,
		run: () => Promise<T>
	): Promise<T | undefined> {
		if (kind === 'switch' ? leaveBlocked : busy) return undefined;
		operation = kind;
		try {
			return await run();
		} catch (err) {
			error = friendlyError(err instanceof Error ? err.message : null, fallback);
			return undefined;
		} finally {
			if (operation === kind) operation = null;
			// Exporting and renaming are the only operations that cannot move bytes.
			if (kind !== 'export' && kind !== 'rename') void refreshSizes();
		}
	}

	async function exportProfile(id: string) {
		error = '';
		await runOperation('export', 'Could not export that workspace’s notes.', async () => {
			const name = syncStore.profiles.find((profile) => profile.id === id)?.name ?? 'workspace';
			const notes = await buildProfileMarkdownNotes(id);
			if (!notes) {
				info = 'That workspace has no notes stored on this device yet.';
				return;
			}
			const archive = await buildNotesMarkdownZip(notes);
			await saveFile(
				new Blob([archive], { type: 'application/zip' }),
				`scrapscache-${safeSegment(name, 'workspace').toLowerCase()}-${new Date()
					.toISOString()
					.slice(0, 10)}.zip`
			);
		});
	}

	function sizeLabel(id: string): string {
		const bytes = sizes[id];
		if (!bytes) return '';
		return bytes < 1024 * 1024
			? `${Math.max(1, Math.round(bytes / 1024))} KB`
			: `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	}

	function stopWaiting() {
		watching?.abort();
		watching = null;
	}

	onDestroy(() => {
		stopWaiting();
		if (copyFlashTimer !== null) clearTimeout(copyFlashTimer);
	});

	async function askTurnstile() {
		turnstile = null;
		turnstile = await loadTurnstileNeed();
	}

	onMount(() => {
		void askTurnstile();
	});

	// A pairing link can come from anyone. It fills in the code; joining the
	// account behind it waits for the person to start the connection.
	onMount(() => {
		if (!initialPairingCode) return;
		code = formatPairingCode(initialPairingCode);
		mode = 'link';
		info =
			'This link joins a workspace on another account. New notes you write in it sync to that account. Start the connection only if the link came from you or someone you trust.';
	});

	function secondsLeft(): number {
		if (!waiting) return 0;
		return Math.max(0, Math.round((waiting.expiresAt - now) / 1000));
	}

	function expiryRatio(): number {
		return Math.max(0, Math.min(1, secondsLeft() / 60));
	}

	function pairingGroups(raw: string): string[] {
		const formatted = formatPairingCode(raw);
		return formatted ? formatted.split('-') : [];
	}

	async function createLocalWorkspace() {
		error = '';
		info = '';
		const result = await runOperation('create', 'Could not create workspace', () =>
			profileCoordinator.createLocal()
		);
		if (!result) return;
		if (!result.success) {
			error = friendlyError(result.error, 'Could not create workspace');
			return;
		}
		mode = 'menu';
		info = 'Created a local workspace on this device.';
	}

	async function create() {
		if (checkBlocked || (turnstileOrigin && !registerToken)) return;
		error = '';
		info = '';
		const name = newName;
		const token = registerToken || undefined;
		const source = promoteSource;
		if (!source) return;
		const result = await runOperation('create', 'Could not create sync', () =>
			profileCoordinator.startSync(source, name, token)
		);
		registerCheck?.reset();
		if (!result) return;
		if (!result.success) {
			error = friendlyError(result.error, 'Could not create sync');
			return;
		}
		newName = '';
		promoteSource = null;
		mode = 'menu';
	}

	async function forceResync() {
		if (!confirmTarget || checkBlocked || (turnstileOrigin && !confirmToken)) return;
		error = '';
		info = '';
		const token = confirmToken || undefined;
		const target = confirmTarget;
		const result = await runOperation('force-sync', 'Could not replace the cloud copy', () =>
			profileCoordinator.forceResync(token, target)
		);
		confirmCheck?.reset();
		if (!result) return;
		if (!result.success) {
			error = friendlyError(result.error, 'Could not replace the cloud copy');
			return;
		}
		confirmation = null;
		confirmTarget = null;
		mode = 'menu';
		info = 'This device’s notes are now the latest cloud version.';
	}

	async function replaceRetiredKey() {
		if (!confirmTarget || checkBlocked || (turnstileOrigin && !confirmToken)) return;
		error = '';
		info = '';
		const token = confirmToken || undefined;
		const target = confirmTarget;
		const result = await runOperation('replace-key', 'Could not create a new sync key', () =>
			profileCoordinator.replaceRetiredKey(target, token)
		);
		confirmCheck?.reset();
		if (!result) return;
		if (!result.success) {
			error = friendlyError(result.error, 'Could not create a new sync key');
			return;
		}
		confirmation = null;
		confirmTarget = null;
		mode = 'menu';
		info = 'This workspace has a new sync key. Pair your other devices again with a new code.';
	}

	async function beginLink() {
		const normalized = normalizePairingCode(code);
		if (!normalized || normalized.length !== 16) {
			error = 'Enter the full one-time code';
			return;
		}
		error = '';
		info = '';
		const result = await runOperation('connect', 'Could not start connection', () =>
			startDeviceLink(normalized)
		);
		if (!result) return;
		if (!result.success || !result.link) {
			error = friendlyError(result.error, 'Could not start connection');
			return;
		}
		sharing = null;
		waiting = result.link;
		now = Date.now();
		mode = 'waiting';
		void pollLink(result.link);
	}

	/** Wait for the other device, and finish the link when it answers. */
	async function pollLink(active: StartedDeviceLink) {
		stopWaiting();
		const mine = (watching = new AbortController());
		const result = await waitForDeviceLink(active, sharing, mine.signal, () => (now = Date.now()));
		if (!result) return;
		if (waiting?.id !== active.id) return;
		if (result.linked) {
			const wasExisting = active.role === 'existing';
			stopWaiting();
			waiting = null;
			if (wasExisting) {
				mode = 'menu';
				info = 'Key sent. This device can go offline.';
				error = '';
				return;
			}
			mode = 'pairing';
			const adopted = await runOperation('pair', 'Could not set up the received sync key', () =>
				profileCoordinator.receiveLinkedKey(result.receivedSyncKey ?? '')
			);
			if (!adopted) {
				mode = syncStore.isLoggedIn ? 'menu' : 'link';
				if (!error) error = 'Could not finish connecting. Try again.';
				return;
			}
			if (adopted.error || !result.receivedSyncKey) {
				mode = syncStore.isLoggedIn ? 'menu' : 'link';
				error = friendlyError(
					adopted.error ?? 'Invalid encrypted sync key',
					'Could not set up the received sync key'
				);
				return;
			}
			mode = 'menu';
			info = 'Paired and synced.';
			error = '';
			return;
		}
		stopWaiting();
		waiting = null;
		mode = active.role === 'existing' ? 'menu' : 'link';
		error = friendlyError(result.error, 'Connection timed out. Try again on both devices.');
	}

	async function startExistingConnection() {
		error = '';
		info = '';
		const account = syncStore.account;
		if (!account) {
			error = 'Sync is not set up on this device';
			return;
		}
		const result = await runOperation('connect', 'Could not start connection', () =>
			startExistingDeviceLink()
		);
		if (!result) return;
		if (!result.success || !result.link) {
			error = friendlyError(result.error, 'Could not start connection');
			return;
		}
		sharing = account;
		waiting = result.link;
		now = Date.now();
		mode = 'waiting';
		void generatePairingQr(result.link);
		void pollLink(result.link);
	}

	async function generatePairingQr(active: StartedDeviceLink) {
		try {
			const svg = await QRCode.toString(createPairingUrl(appLinkBase(), active.syncCode), {
				type: 'svg',
				width: 220,
				margin: 1,
				errorCorrectionLevel: 'M'
			});
			if (waiting?.id === active.id)
				qrDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
		} catch {
			// The copyable URL and manual code remain available if QR rendering fails.
		}
	}

	function pairingShareUrl(): string {
		return waiting ? createPairingUrl(appLinkBase(), waiting.syncCode) : '';
	}

	async function renameProfile(id: string, next: string): Promise<boolean> {
		error = '';
		info = '';
		const renamed = await runOperation('rename', 'Could not rename that workspace', () =>
			profileCoordinator.rename(id, next)
		);
		if (renamed) return true;
		if (!error) error = 'Could not rename that workspace';
		return false;
	}

	function startPromote(sourcePid: string) {
		promoteSource = sourcePid;
		mode = 'register';
		error = '';
		info = '';
		newName = '';
	}

	async function switchProfile(id: string) {
		error = '';
		info = '';
		const result = await runOperation('switch', 'Could not switch workspace', () =>
			profileCoordinator.switchTo(id)
		);
		if (!result) return;
		if (!result.success) {
			error = friendlyError(result.error, 'Could not switch workspace');
			return;
		}
		onClose();
	}

	function progressPercent(loaded: number, total: number | null): number {
		if (!total || total <= 0) return 0;
		return Math.min(100, Math.round((loaded / total) * 100));
	}

	async function syncNow() {
		error = '';
		info = '';
		const account = syncStore.account;
		const success = await runOperation('sync', 'Sync failed', () =>
			syncScheduler.request(syncStore.activeId)
		);
		if (success === undefined) return;
		// The window moved to another workspace meanwhile: that sync ended with the
		// move, and its outcome says nothing about the workspace now open.
		if (syncStore.account !== account) return;
		if (!success) {
			// The handshake found the key retired: go straight to replacing it.
			if (syncStore.keyRetired) return confirm('new-key', syncStore.activeId);
			error = friendlyError(syncStore.lastError, 'Sync failed');
			return;
		}
		// Partial success: text synced but quota-blocked photos or hydration
		// failures remain pending. Surface it instead of showing a clean pass.
		const warning = syncStore.lastError || notesStore.lastPersistError;
		if (warning) error = friendlyError(warning, 'Some records are still pending');
	}

	async function unlinkProfile(id: string): Promise<boolean> {
		error = '';
		info = '';
		const result = await runOperation('unlink', 'Could not stop syncing', () =>
			profileCoordinator.unlink(id)
		);
		if (!result) {
			if (!error) error = 'Could not stop syncing';
			return false;
		}
		if (!result.success) {
			error = friendlyError(result.error, 'Could not stop syncing');
			return false;
		}
		info = 'Stopped syncing. Its notes stay on this device as a private workspace.';
		return true;
	}

	function onCopyStatus(what: 'code' | 'link', details: { copied: boolean }) {
		if (!details.copied) return;
		copied = what;
		if (copyFlashTimer !== null) clearTimeout(copyFlashTimer);
		copyFlashTimer = setTimeout(() => {
			copied = null;
			copyFlashTimer = null;
		}, 2000);
	}

	async function removeWorkspace() {
		if (confirmation !== 'remove' || !confirmTarget) return;
		error = '';
		const target = confirmTarget;
		const result = await runOperation('delete', 'Could not delete workspace', () =>
			profileCoordinator.remove(target)
		);
		if (!result) return;
		if (!result.success) {
			error = friendlyError(result.error, 'Could not delete workspace');
			return;
		}
		confirmation = null;
		confirmTarget = null;
		expandedId = null;
		mode = 'menu';
		info = 'Workspace deleted from this device.';
	}

	async function deleteCloudData() {
		if (confirmation !== 'delete' || !confirmTarget) return;
		error = '';
		const target = confirmTarget;
		const result = await runOperation('delete', 'Could not remove from the cloud', () =>
			profileCoordinator.unlink(target, true)
		);
		if (!result) return;
		if (!result.success) {
			error = friendlyError(result.error, 'Could not remove from the cloud');
			return;
		}
		confirmation = null;
		confirmTarget = null;
		mode = 'menu';
		info = 'Removed from the cloud. Its notes stay on this device as a private workspace.';
	}

	function confirm(kind: 'delete' | 'force' | 'remove' | 'new-key', id: string) {
		confirmation = kind;
		confirmTarget = id;
		mode = 'confirm';
		error = '';
	}

	/** The modal's own sentence for a dead connection; other errors come through as they are. */
	function friendlyError(raw: string | null | undefined, fallback: string): string {
		const reason = friendlySyncError(raw, fallback);
		return reason === 'the server could not be reached'
			? 'Could not reach server. Check your connection.'
			: reason;
	}

	function handleCodeInput(event: Event) {
		code = formatPairingCode((event.currentTarget as HTMLInputElement).value);
	}

	function handleScannedCode(scanned: string) {
		scanningQr = false;
		code = formatPairingCode(scanned);
		error = '';
		void beginLink();
	}

	function backTo(step: 'menu' | 'new') {
		error = '';
		info = '';
		mode = step;
	}

	function close() {
		if (leaveBlocked) return;
		stopWaiting();
		onClose();
	}

	layerWhile(() => true, 'dialog', close);

	function onWindowKeyDown(event: KeyboardEvent) {
		// Ark's dialog marks every Escape defaultPrevented when closeOnEscape is
		// false, yet it never acts on it — that flag exists only so the modal can
		// own Escape itself. An expanded or edited row stops the key before it gets here.
		if (event.key !== 'Escape' || leaveBlocked) return;
		event.preventDefault();
		close();
	}
	const d = dialog({ presentation: 'centeredOverlay' });
	const syncMuted = text({ style: 'bodyMuted' });
	const syncMutedBody = cx(text({ style: 'bodyMuted' }), css({ lineHeight: 'relaxed' }));
	const syncMutedLead = cx(text({ style: 'captionStrong' }), css({ letterSpacing: 'wide' }));
	const syncDanger = text({ tone: 'danger' });
	const syncBackLink = cx(
		text({ style: 'caption' }),
		css({ color: 'scrapscache.textMuted' }),
		styles.linkAction
	);
</script>

<svelte:window onkeydown={onWindowKeyDown} />

{#snippet checkProblem()}
	{#if turnstile?.kind === 'unknown'}
		<p class={syncDanger} role="alert">
			Could not reach the server to see what it needs.
			<button type="button" class={syncBackLink} onclick={() => void askTurnstile()}>
				Try again
			</button>
		</p>
	{:else if turnstile?.kind === 'unsupported'}
		<p class={syncDanger} role="alert">
			This server asks for a human check that can’t open in the app. Do this in a web browser
			instead.
		</p>
	{/if}
{/snippet}

<Dialog.Root
	open
	onOpenChange={(details) => !details.open && close()}
	preventScroll={false}
	closeOnEscape={false}
	closeOnInteractOutside={false}
>
	<div {@attach portalToAppOverlay} class={d.portal} role="presentation">
		<Dialog.Backdrop class={d.backdrop} onclick={() => close()} />
		<Dialog.Positioner
			class={d.positioner}
			onclick={(event) => {
				if (event.target === event.currentTarget) close();
			}}
		>
			<Dialog.Content class={d.panel}>
				<div class={d.header}>
					<Dialog.Title bind:ref={stepTitle} tabindex={-1} class={d.title}>
						<Cloud size={20} aria-hidden="true" />
						{mode === 'menu'
							? 'Sync and workspaces'
							: mode === 'new'
								? 'New workspace'
								: mode === 'link'
									? 'Join synced workspace'
									: mode === 'plan'
										? 'Cloud storage'
										: mode === 'register'
											? 'Sync workspace'
											: mode === 'confirm'
												? confirmation === 'force'
													? 'Replace the cloud copy?'
													: confirmation === 'new-key'
														? 'Create a new sync key?'
														: confirmation === 'remove'
															? `Delete “${confirmProfile?.name}” from this device?`
															: `Remove “${confirmProfile?.name}” from the cloud?`
												: 'Connect another device'}
					</Dialog.Title>
					<button
						type="button"
						disabled={leaveBlocked}
						class={iconButton({ variant: 'ghost', size: 'compact' })}
						aria-label="Close"
						onclick={() => close()}
					>
						<X size={16} aria-hidden="true" />
					</button>
				</div>

				{#if mode === 'menu'}
					<div class={vstack({ gap: 'lg', alignItems: 'stretch' })}>
						<div
							class={css({ display: 'grid', gap: '2xs' })}
							aria-label="Workspaces on this device"
						>
							{#each syncStore.profiles as profile (profile.id)}
								{@const active = profile.id === syncStore.activeId}
								{@const synced = !isLocalWorkspace(profile)}
								<WorkspaceRow
									name={profile.name}
									caption={`${synced ? 'Synced' : 'Only on this device'}${sizeLabel(profile.id) ? ' · ' + sizeLabel(profile.id) : ''}`}
									{active}
									disabled={busy}
									selectDisabled={leaveBlocked}
									expanded={expandedId === profile.id}
									onselect={() => {
										if (!active) void switchProfile(profile.id);
									}}
									onexport={() => void exportProfile(profile.id)}
									onexpand={() => {
										expandedId = expandedId === profile.id ? null : profile.id;
									}}
									onrename={(next) => renameProfile(profile.id, next)}
									onunlink={synced ? () => unlinkProfile(profile.id) : undefined}
								>
									{#snippet icon()}
										{#if synced}<Cloud size={18} aria-hidden="true" />{:else}<CloudOff
												size={18}
												aria-hidden="true"
											/>{/if}
									{/snippet}
									{#snippet actions()}
										{#if synced}
											<!-- Amber: it overwrites the cloud, but deletes nothing here. -->
											<button
												type="button"
												class={cx(styles.manageRow, styles.manageRowCaution)}
												disabled={busy}
												onclick={() => confirm('force', profile.id)}
											>
												<RefreshCw
													size={16}
													class={operation === 'force-sync' && confirmTarget === profile.id
														? styles.spinner
														: ''}
													aria-hidden="true"
												/><span>
													{operation === 'force-sync' && confirmTarget === profile.id
														? 'Replacing…'
														: 'Replace the cloud copy'}<small>
														Upload this device’s notes. Notes only in the cloud are removed.
													</small>
												</span>
											</button>
										{:else}
											<button
												type="button"
												class={styles.manageRow}
												disabled={busy}
												onclick={() => startPromote(profile.id)}
											>
												<Cloud size={16} aria-hidden="true" />

												<span>
													Sync this workspace
													<small>Keep these notes and start cloud sync</small>
												</span>
											</button>
										{/if}
									{/snippet}
									{#snippet danger()}
										{#if synced}
											<button
												type="button"
												class={cx(styles.manageRow, syncDanger)}
												disabled={busy}
												onclick={() => confirm('delete', profile.id)}
											>
												<CloudOff size={16} aria-hidden="true" />

												<span>
													Remove from the cloud
													<small>
														Deletes the cloud copy and stops syncing on all devices. Notes stay
														here.
													</small>
												</span>
											</button>
										{/if}
										<button
											type="button"
											class={cx(styles.manageRow, syncDanger)}
											disabled={busy}
											onclick={() => confirm('remove', profile.id)}
										>
											<Trash2 size={16} aria-hidden="true" />

											<span>
												Delete from this device

												<small>
													{synced
														? 'Deletes the workspace and its notes from this device. The cloud copy is not changed.'
														: 'Deletes the workspace and its notes from this device.'}
												</small>
											</span>
										</button>
									{/snippet}
								</WorkspaceRow>
							{/each}
						</div>

						<div class={syncStore.account ? hstack({ gap: 'lg', fontSize: 'body' }) : undefined}>
							<button
								type="button"
								disabled={busy}
								class={cx(
									button({ variant: 'quiet', size: 'sm' }),
									css({ color: 'scrapscache.accent' })
								)}
								onclick={() => {
									mode = 'new';
									error = '';
									info = '';
								}}
							>
								+ New workspace
							</button>
						</div>
						{#if syncStore.account}
							<div
								class={css({
									borderTopWidth: 'hairline',
									borderColor: 'scrapscache.border',
									pt: 'lg'
								})}
							>
								<div class={hstack({ gap: 'sm' })}>
									<button
										type="button"
										onclick={() => {
											if (syncStore.keyRetired) confirm('new-key', syncStore.activeId);
											else if (authenticationFailed) confirm('force', syncStore.activeId);
											else void syncNow();
										}}
										disabled={busy}
										class={cx(
											button({
												variant:
													authenticationFailed && !syncStore.keyRetired ? 'caution' : 'primary',
												size: 'md'
											}),
											styles.growButton,
											styles.pressableButton
										)}
									>
										<RefreshCw size={16} class={syncing ? styles.spinner : ''} aria-hidden="true" />
										<span class={styles.buttonLabel}>
											{operation === 'sync'
												? 'Syncing…'
												: syncStore.keyRetired
													? 'Create new sync key'
													: authenticationFailed
														? 'Replace the cloud copy'
														: 'Sync now'}
										</span>
									</button>
									{#if !authenticationFailed}
										<button
											type="button"
											onclick={() => void startExistingConnection()}
											disabled={busy}
											class={cx(
												button({ variant: 'secondary', size: 'md' }),
												styles.growButton,
												styles.filledSecondaryButton,
												styles.pressableButton
											)}
											title="Connect another device"
										>
											<span class={styles.buttonLabelWrap}>Connect another device</span>
										</button>
									{/if}
								</div>
								{#if syncStore.progress}
									{@const progress = syncStore.progress}
									{@const percent = progressPercent(progress.loadedBytes, progress.totalBytes)}
									<p class={cx(text({ style: 'caption' }), css({ mt: 'sm' }))} role="status">
										{progress.phase === 'upload' ? 'Uploading' : 'Downloading'} · <Format.Byte
											value={progress.loadedBytes}
										/>
									</p>
									<Progress.Root
										value={progress.totalBytes ? percent : null}
										class={css({ mt: 'sm', w: 'full' })}
									>
										<Progress.Track class={meter.track}>
											<Progress.Range
												class={meter.bar}
												style={`width: ${progress.totalBytes ? percent : 100}%`}
											/>
										</Progress.Track>
									</Progress.Root>
								{/if}
							</div>
							<StoragePlan
								view="summary"
								disabled={busy}
								onopen={() => {
									mode = 'plan';
									error = '';
									info = '';
								}}
							/>
						{/if}
						{#if !error && syncStore.relayUnreachable}<p class={syncMuted} role="status">
								Saved on this device · Waiting to sync
							</p>
						{:else if error || syncError}<p class={syncDanger} role="alert">
								{error || syncError}
							</p>{/if}
						{#if info}<p class={syncMuted} role="status">
								{info}
							</p>{/if}
					</div>
				{:else if mode === 'plan'}
					<StoragePlan
						view="plans"
						returned={planReturn}
						disabled={busy}
						onback={() => backTo('menu')}
					/>
				{:else if mode === 'confirm'}
					<div class={vstack({ gap: 'lg', alignItems: 'stretch' })}>
						<p class={syncMutedBody}>
							{#if confirmation === 'force'}
								The cloud copy becomes this device’s notes. Notes that exist only in the cloud are
								removed. Your other devices receive this version as the latest.
							{:else if confirmation === 'new-key'}
								This workspace’s sync key was deleted from the cloud, so it can no longer sync. A
								new key keeps the notes on this device and uploads them to a new cloud account.
								Other devices have to be paired again with a new code.
							{:else if confirmation === 'remove'}
								Permanently delete “{confirmProfile?.name}” and its notes from this device.
								{#if confirmProfile && !isLocalWorkspace(confirmProfile)}
									Its cloud copy and other devices are not changed.
								{/if}
							{:else}
								The cloud copy is deleted for good and syncing stops on all your devices. This
								device keeps its notes as a private workspace.
								{#if confirmTarget === syncStore.activeId && billingStore.plan}
									{billingStore.status?.subscription?.source === 'apple'
										? 'Its storage plan is billed by the App Store and keeps renewing until you cancel it in your Apple Account settings.'
										: 'Its storage plan will not renew, unless it covers another workspace.'}
								{/if}
							{/if}
						</p>
						{#if (confirmation === 'force' || confirmation === 'new-key') && turnstileOrigin}
							<TurnstileWidget
								bind:this={confirmCheck}
								bind:token={confirmToken}
								origin={turnstileOrigin}
								action="register"
							/>
						{/if}
						{#if confirmation === 'force' || confirmation === 'new-key'}
							{@render checkProblem()}
						{/if}
						{#if error}<p class={syncDanger} role="alert">
								{error}
							</p>{/if}
						<div class={hstack({ gap: 'sm' })}>
							<button
								type="button"
								class={cx(button({ variant: 'secondary', size: 'sm' }), styles.growButton)}
								disabled={busy}
								onclick={() => {
									mode = 'menu';
									confirmation = null;
									confirmTarget = null;
									error = '';
								}}
							>
								Cancel
							</button>
							<button
								type="button"
								class={cx(
									button({
										// One rule: amber replaces, red deletes, blue creates.
										variant:
											confirmation === 'force'
												? 'caution'
												: confirmation === 'new-key'
													? 'primary'
													: 'destructive',
										size: 'sm'
									}),
									styles.growButton
								)}
								disabled={busy ||
									((confirmation === 'force' || confirmation === 'new-key') &&
										(checkBlocked || (Boolean(turnstileOrigin) && !confirmToken)))}
								onclick={() =>
									confirmation === 'force'
										? void forceResync()
										: confirmation === 'new-key'
											? void replaceRetiredKey()
											: confirmation === 'remove'
												? void removeWorkspace()
												: void deleteCloudData()}
							>
								{busy
									? 'Working…'
									: confirmation === 'force'
										? 'Replace cloud copy'
										: confirmation === 'new-key'
											? 'Create new key'
											: confirmation === 'remove'
												? 'Delete from this device'
												: 'Remove from cloud'}
							</button>
						</div>
					</div>
				{:else if mode === 'register'}
					<div class={vstack({ gap: 'lg', alignItems: 'stretch' })}>
						<p class={syncMutedBody}>
							The notes in this workspace stay here and are also synced, encrypted.
						</p>
						<div class={vstack({ gap: 'sm', alignItems: 'stretch' })}>
							<input
								bind:value={newName}
								placeholder="Workspace name (optional)"
								maxlength="60"
								class={input({ variant: 'outline', size: 'md' })}
								aria-label="Workspace name (optional)"
								enterkeyhint="go"
								aria-invalid={Boolean(error)}
								onkeydown={(event) => event.key === 'Enter' && !composing(event) && void create()}
							/>
							{#if turnstileOrigin}
								<TurnstileWidget
									bind:this={registerCheck}
									bind:token={registerToken}
									origin={turnstileOrigin}
									action="register"
								/>
							{/if}
							{@render checkProblem()}
							{#if error}<p class={syncDanger} role="alert">{error}</p>{/if}
							<button
								type="button"
								onclick={() => void create()}
								disabled={busy || checkBlocked || (Boolean(turnstileOrigin) && !registerToken)}
								class={cx(button({ variant: 'primary', size: 'md' }), styles.fullButton)}
							>
								{operation === 'create' ? 'Starting sync…' : 'Start sync'}
							</button>
						</div>
						<button
							type="button"
							disabled={busy}
							class={syncBackLink}
							onclick={() => {
								backTo('menu');
								promoteSource = null;
							}}
						>
							← Back to workspaces
						</button>
					</div>
				{:else if mode === 'new'}
					<div class={vstack({ gap: 'lg', alignItems: 'stretch' })}>
						<div class={css({ display: 'grid', gap: 'sm' })}>
							<ChoiceCard
								title="Create workspace"
								caption="Start an empty private workspace on this device. You can sync it later."
								disabled={busy}
								onclick={() => void createLocalWorkspace()}
							>
								{#snippet icon()}<FolderPlus size={18} />{/snippet}
							</ChoiceCard>
							<ChoiceCard
								title="Join a synced workspace"
								caption="Enter a one-time code from another device to sync its workspace here."
								disabled={busy}
								onclick={() => {
									mode = 'link';
									error = '';
								}}
							>
								{#snippet icon()}<MonitorSmartphone size={18} />{/snippet}
							</ChoiceCard>
						</div>
						{#if error}<p class={syncDanger} role="alert">
								{error}
							</p>{/if}
						<button
							type="button"
							onclick={() => backTo('menu')}
							disabled={busy}
							class={syncBackLink}
						>
							← Back to workspaces
						</button>
					</div>
				{:else if mode === 'link'}
					<div class={vstack({ gap: 'md', alignItems: 'stretch' })}>
						<p class={syncMuted}>
							On your other device open Sync and choose Connect another device. Scan the QR code or
							enter the one-time code shown there.
						</p>
						{#if info}<p class={syncMuted} role="status">{info}</p>{/if}
						{#if scanningQr}
							<PairingQrScanner onCode={handleScannedCode} />
						{/if}
						<button
							type="button"
							onclick={() => (scanningQr = !scanningQr)}
							disabled={busy}
							class={cx(
								button({ variant: 'secondary', size: 'md' }),
								styles.fullButton,
								styles.pressableButton
							)}
						>
							<ScanQrCode size={16} aria-hidden="true" />
							<span class={styles.buttonLabel}>
								{scanningQr ? 'Stop scanning' : 'Scan QR code'}
							</span>
						</button>
						<input
							type="text"
							value={code}
							oninput={handleCodeInput}
							autocomplete="one-time-code"
							placeholder="XXXX-XXXX-XXXX-XXXX"
							maxlength="19"
							spellcheck="false"
							autocapitalize="characters"
							autocorrect="off"
							enterkeyhint="go"
							aria-label="Pairing code"
							aria-invalid={Boolean(error)}
							class={cx(input({ variant: 'outline', size: 'md' }), styles.pairingInput)}
							onkeydown={(event) => event.key === 'Enter' && !composing(event) && void beginLink()}
						/>{#if error}<p class={syncDanger} role="alert">{error}</p>{/if}<button
							type="button"
							onclick={() => void beginLink()}
							disabled={busy}
							class={cx(button({ variant: 'primary', size: 'md' }), styles.fullButton)}
						>
							{operation === 'connect' ? 'Starting…' : 'Start connection'}
						</button><button
							type="button"
							onclick={() => {
								scanningQr = false;
								backTo('new');
							}}
							disabled={busy}
							class={syncBackLink}
						>
							← Back
						</button>
					</div>
				{:else if mode === 'pairing'}
					<p role="status">Connected. Syncing workspace…</p>
				{:else if mode === 'waiting'}
					<div class={styles.waitingLayout}>
						{#if waiting?.role === 'existing'}
							<div>
								<p class={syncMutedLead}>On the new device</p>
								<p class={styles.bodySpacing}>
									Scan the QR code, open the link, or type the one-time code
								</p>
							</div>
							{#if qrDataUrl}
								<div class={hstack({ justify: 'center' })}>
									<img src={qrDataUrl} alt="Pair this device" class={styles.qrCode} />
								</div>
							{/if}
							{@const groups = pairingGroups(waiting.syncCode)}
							<Clipboard.Root
								value={groups.join('-')}
								onStatusChange={(details) => onCopyStatus('code', details)}
							>
								<Clipboard.Trigger
									type="button"
									class={styles.pairingCode}
									aria-label={`Copy one-time pairing code ${groups.join(' ')}`}
									data-copied={copied === 'code' ? '' : undefined}
								>
									<span class={styles.pairingGroups} data-pairing-code aria-hidden="true">
										{#each groups as group, index (index)}
											<span class={styles.pairingGroup}>
												<span>{group}</span>
												{#if index < groups.length - 1}
													<span class={styles.pairingSeparator}></span>
												{/if}
											</span>
										{/each}
									</span>
									<span class={styles.pairingCopyHint} aria-live="polite">
										{copied === 'code' ? 'Copied' : 'Copy code'}
									</span>
								</Clipboard.Trigger>
							</Clipboard.Root>
							<Clipboard.Root
								value={pairingShareUrl()}
								onStatusChange={(details) => onCopyStatus('link', details)}
							>
								<Clipboard.Trigger
									type="button"
									aria-label="Copy pairing link"
									class={cx(
										button({ variant: 'secondary', size: 'md' }),
										styles.fullButton,
										copied === 'link' ? styles.copySuccess : ''
									)}
								>
									{copied === 'link' ? 'Copied' : 'Copy pairing link'}
								</Clipboard.Trigger>
							</Clipboard.Root>
						{:else}
							<div>
								<p class={syncMutedLead}>On the other device</p>
								<p class={styles.bodySpacing}>Open Sync and choose Connect another device</p>
							</div>
						{/if}
						<div class={vstack({ gap: 'xs', alignItems: 'stretch' })}>
							<div
								class={hstack({
									justify: 'space-between',
									fontSize: 'label',
									color: 'scrapscache.textMuted'
								})}
							>
								<span>Expires in</span>
								<span class={styles.timerText}>{secondsLeft()}s</span>
							</div>
							<div class={meter.track}>
								<div class={meter.bar} style={`width: ${expiryRatio() * 100}%`}></div>
							</div>
						</div>
						<button
							type="button"
							onclick={() => {
								stopWaiting();
								waiting = null;
								mode = syncStore.isLoggedIn ? 'menu' : 'link';
							}}
							class={cx(
								text({ style: 'bodyMuted' }),
								css({
									w: 'full',
									touchAction: 'manipulation',
									cursor: 'pointer',
									textAlign: 'center'
								})
							)}
						>
							Cancel
						</button>
					</div>
				{/if}
			</Dialog.Content>
		</Dialog.Positioner>
	</div>
</Dialog.Root>
