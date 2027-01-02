<script lang="ts">
	import {
		iconSizeMd as iconMd,
		noteComposerStyles,
		topbarStyles as styles,
		topbarSyncTone as syncTone
	} from '$panda/styles';
	import { cx } from 'styled-system/css';
	import { iconButton, input } from 'styled-system/recipes';
	import { hstack } from 'styled-system/patterns';
	import { backLayers } from '#lib/backLayers.svelte.js';
	import { shortcutLetter } from '#lib/shortcutLetter.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { portalToColumnActions } from '#lib/appViewport.js';
	import { layout } from '#lib/layout.svelte.js';
	import { topbarPlan, type ComposerDock, type Screen } from '#lib/topbarPlan.js';
	import { composerStore } from '#lib/stores/composer.svelte.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { workspaceRewrites } from '#lib/stores/workspaceRewrites.svelte.js';
	import { syncScheduler } from '#lib/stores/syncScheduler.js';
	import { saveFile } from '#lib/saveFile.js';
	import { syncStore } from '#lib/stores/sync.svelte.js';
	import { profileCoordinator } from '#lib/stores/profiles.svelte.js';
	import NoteComposer from './NoteComposer.svelte';
	import SyncModalUnavailable from './SyncModalUnavailable.svelte';
	import Tooltip from './Tooltip.svelte';
	import SettingsMenu from './SettingsMenu.svelte';
	import CommandPalette from './CommandPalette.svelte';
	import SelectionBar from './SelectionBar.svelte';
	import SearchFilters from './SearchFilters.svelte';
	import { selectionStore } from '#lib/stores/selection.svelte.js';
	import BackupPassphraseDialog from './BackupPassphraseDialog.svelte';
	import BackupImportModeDialog from './BackupImportModeDialog.svelte';
	import ImportGuideDialog from './ImportGuideDialog.svelte';
	import TextSettingsDialog from './TextSettingsDialog.svelte';
	import { BackupImportMode, BackupOperation } from '#lib/backup.js';
	import { resolveSyncStatus, SyncStatus } from '#lib/syncStatus.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
	import { pairingCodeFromUrl } from '#lib/syncPairing.js';
	import { flushSync, onMount, tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { EncryptedScrapsCacheBackup } from '#lib/backupCrypto.js';
	import { loadLazyModule } from '#lib/staleModuleReload.js';
	import { Cloud, Menu as MenuIcon, Search, SquarePen, X } from '@lucide/svelte';
	import type { View } from '#lib/stores/ui.svelte.js';
	import { isApplePlatform } from '#lib/platform.js';

	const SYNC_CONTROL_LABEL: Record<SyncStatus, string> = {
		[SyncStatus.Normal]: 'Sync settings',
		[SyncStatus.Warning]: 'Sync settings, storage nearly full',
		[SyncStatus.Danger]: 'Sync settings, sync needs attention'
	};

	type TopbarComposer = {
		labels: string[];
		reminderDay: string | null;
		placeholder: string;
		overlay?: boolean;
	};

	let { composer = null }: { composer?: TopbarComposer | null } = $props();

	const { startNewNote, closeNote } = useEditorActions();

	let settingsOpen = $state(false);
	let textSettingsOpen = $state(false);
	let appIconOpen = $state(false);
	let pairingCode = $state('');
	/** How a visit to the payment provider's page ended, while Sync shows what came of it. */
	let planReturn = $state<'paid' | 'cancelled' | 'managed' | null>(null);
	let importingBackup = $state(false);
	let backupImportError = $state('');
	let backupDialogMode = $state<BackupOperation | null>(null);
	let backupBusy = $state(false);
	let backupNotice = $state('');
	let pendingEncryptedBackup = $state<EncryptedScrapsCacheBackup | null>(null);
	let pendingImportData = $state.raw<unknown>(null);
	let pendingImportMissing = $state(0);
	let pendingKeepFiles = $state.raw<Record<string, Uint8Array> | null>(null);
	let choosingImportMode = $state(false);
	let showingImportGuide = $state(false);
	let keepImportReady = $state(false);
	// A server that could not be reached needs nothing from the user: the cloud stays calm.
	let syncStatus = $derived(
		resolveSyncStatus(syncStore.relayUnreachable ? null : syncStore.lastError, syncStore.usage)
	);
	let syncControlLabel = $derived(SYNC_CONTROL_LABEL[syncStatus]);

	let searchOpen = $state(false);
	let filterMenuOpen = $state(false);
	let searchButton = $state<HTMLButtonElement | undefined>();
	let closeSearchButton = $state<HTMLButtonElement | undefined>();
	let searchField = $state<HTMLInputElement | undefined>();

	const screen = $derived<Screen>(uiStore.labelsOpen ? 'labels' : uiStore.view);
	const dock = $derived<ComposerDock>(!composer ? 'none' : composer.overlay ? 'overlay' : 'docked');
	const plan = $derived(topbarPlan(layout.kind, screen, dock));
	const hasInlineComposer = $derived(plan.search === 'swap');
	const searchMode = $derived(hasInlineComposer && (searchOpen || uiStore.searchActive));
	const showSearchBox = $derived(plan.search === 'field' || searchMode);
	const VIEW_TITLES: Record<Exclude<View, 'label'>, string> = {
		notes: 'Notes',
		kanban: 'Kanban',
		reminders: 'Reminders',
		archive: 'Archive',
		trash: 'Trash'
	};
	const viewTitle = $derived(
		uiStore.labelsOpen
			? 'Labels'
			: uiStore.view === 'label'
				? (notesStore.labelsById.get(uiStore.activeLabelId ?? '')?.name ?? 'Label')
				: VIEW_TITLES[uiStore.view]
	);

	/**
	 * A phone without iPhone Duo's column searches in the palette, so its bar has no field.
	 * A query typed on a wide window goes when the window narrows to that layout: nothing
	 * would show it or clear it there, and it would keep filtering the notes.
	 */
	$effect(() => {
		if (layout.navigation === 'tabBar') untrack(() => uiStore.clearSearch());
	});

	/**
	 * Settings open over the feed. Beside iPhone Duo's column a note can be open when
	 * they do, and it is saved and put away; the menu opens on a key as well as a tap,
	 * so this follows the menu, not a press on its button.
	 */
	$effect(() => {
		if (settingsOpen) untrack(() => void closeNote());
	});

	$effect(() => {
		if (!hasInlineComposer) searchOpen = false;
	});

	$effect(() => {
		void uiStore.view;
		void uiStore.activeLabelId;
		if (!untrack(() => uiStore.searchActive)) searchOpen = false;
	});

	async function openSearch() {
		if (composerStore.writing) await closeNote();
		searchOpen = true;
		await tick();
		searchField?.focus();
	}

	async function closeSearch() {
		uiStore.clearSearch();
		searchOpen = false;
		await tick();
		searchButton?.focus();
	}

	function onSearchFocusOut(event: FocusEvent) {
		if (filterMenuOpen) return;
		// The window or tab was left, not the field: it still has the focus to come back to.
		if (document.activeElement === event.target) return;
		const next = event.relatedTarget;
		// Focus on its way to the close button or a portalled filter menu is still inside search.
		if (next === closeSearchButton) return;
		if (next instanceof Element && next.closest('[data-search-filter-menu]')) return;
		if (
			next instanceof Node &&
			event.currentTarget instanceof Node &&
			event.currentTarget.contains(next)
		) {
			return;
		}
		searchOpen = false;
	}

	function onHeaderPointerDown(event: PointerEvent) {
		if (
			event.target instanceof Element &&
			event.target.closest('[data-composer-dock], [data-note-composer]')
		) {
			return;
		}
		void closeNote();
	}

	/** The palette's shortcut: Cmd+K on Apple devices, Ctrl+K elsewhere. */
	const apple = isApplePlatform();

	function openPairingLink() {
		const found = pairingCodeFromUrl(window.location.href);
		// The payment provider sends the buyer back to `#plan=…`.
		const plan = new URLSearchParams(window.location.hash.slice(1)).get('plan');
		const back = plan === 'paid' || plan === 'cancelled' || plan === 'managed' ? plan : null;
		if (!found && !back) return;
		pairingCode = found ?? '';
		planReturn = found ? null : back;
		settingsOpen = false;
		uiStore.syncOpen = true;
		// The entry with the code in it is replaced before Sync gets one of its own.
		const release = backLayers.hold();
		void goto(resolve(''), { replace: true, reset: false }).finally(release);
	}

	onMount(openPairingLink);

	// Pairing (with its QR scanner), backup encryption and Keep import load when
	// first used, keeping them out of the first page load.
	const loadSyncModal = () => loadLazyModule(() => import('./SyncModal.svelte'));
	const loadBackupCrypto = () => loadLazyModule(() => import('#lib/backupCrypto.js'));
	const loadKeepImport = () => loadLazyModule(() => import('#lib/keepImport.js'));
	const loadAppIconDialog = () => loadLazyModule(() => import('./AppIconDialog.svelte'));

	function openTextSettings() {
		settingsOpen = false;
		textSettingsOpen = true;
	}

	function openAppIcon() {
		settingsOpen = false;
		appIconOpen = true;
	}

	function startBackupExport() {
		settingsOpen = false;
		backupImportError = '';
		backupDialogMode = BackupOperation.Export;
	}

	function startBackupImport() {
		settingsOpen = false;
		backupImportError = '';
		keepImportReady = false;
		pendingKeepFiles = null;
		void tick().then(() => {
			showingImportGuide = true;
		});
	}

	async function submitBackupPassphrase(passphrase: string) {
		backupBusy = true;
		backupImportError = '';
		backupNotice = '';
		try {
			if (backupDialogMode === BackupOperation.Export) {
				const { encryptBackup } = await loadBackupCrypto();
				const { backup, missing } = await notesStore.exportBackup();
				const encrypted = await encryptBackup(backup, passphrase);
				await saveFile(
					new Blob([JSON.stringify(encrypted, null, 2)], { type: 'application/json' }),
					`scrapscache-backup-${new Date().toISOString().slice(0, 10)}.scraps-cache-backup`
				);
				// The dialog stays for this: a line that goes by itself could be missed.
				if (missing === null)
					backupNotice =
						'The backup was made, but this device\u2019s storage could not be read, so some notes or attachments may not be in it.';
				else if (missing === 1)
					backupNotice =
						'The backup was made, but 1 attachment is not ready on this device yet and is not in it.';
				else if (missing > 1)
					backupNotice = `The backup was made, but ${missing} attachments are not ready on this device yet and are not in it.`;
				else backupDialogMode = null;
				return;
			}
			if (backupDialogMode === BackupOperation.Import && pendingEncryptedBackup) {
				const { decryptBackup } = await loadBackupCrypto();
				const decrypted = await decryptBackup(pendingEncryptedBackup, passphrase);
				pendingImportMissing = await workspaceRewrites.attachmentsNowhere(decrypted);
				pendingImportData = decrypted;
				pendingEncryptedBackup = null;
				backupDialogMode = null;
				await tick();
				choosingImportMode = true;
			}
		} catch (error) {
			backupImportError = error instanceof Error ? error.message : 'Backup operation failed.';
		} finally {
			backupBusy = false;
		}
	}

	const settingsTrigger = () => document.querySelector<HTMLElement>('[data-settings-trigger]');

	async function selectImportMode(mode: BackupImportMode) {
		if (!pendingKeepFiles && !pendingImportData) return;
		// The import belongs to the open workspace, so it cannot start mid-switch.
		if (profileCoordinator.switching) {
			backupImportError = 'A workspace change is still running. Try again when it finishes.';
			return;
		}
		showingImportGuide = false;
		keepImportReady = false;
		choosingImportMode = false;
		backupImportError = '';
		// The import runs on with every dialog closed and holds nothing up: it lands
		// in the workspace it was started for, even if another one is open by then.
		const workspace = syncStore.activeProfile;
		let problem = '';
		try {
			const result = pendingKeepFiles
				? await workspaceRewrites.importKeepTakeout(pendingKeepFiles, mode)
				: await workspaceRewrites.importBackup(pendingImportData, mode);
			if (!result.success) problem = result.error || 'Could not import that file.';
		} catch (error) {
			problem = error instanceof Error ? error.message : 'Backup operation failed.';
		}
		if (!problem) {
			pendingImportData = null;
			pendingKeepFiles = null;
			actionUndo.announce(
				!workspace || syncStore.activeId === workspace.id
					? 'Notes imported'
					: `Notes imported into ${workspace.name}`
			);
			return;
		}
		if (syncStore.activeId === workspace?.id) {
			backupImportError = problem;
			choosingImportMode = true;
			return;
		}
		// Trying again from here would import into the workspace now open, so the
		// file is let go and the import has to be started again where it belongs.
		pendingImportData = null;
		pendingKeepFiles = null;
		backupImportError = `The import into ${workspace?.name ?? 'the other workspace'} did not finish. ${problem}`;
		showingImportGuide = true;
	}

	async function importBackupFile(file: File) {
		if (importingBackup) return;
		importingBackup = true;
		backupImportError = '';
		try {
			const bytes = new Uint8Array(await file.arrayBuffer());
			const { isZipBytes, readKeepTakeout, unzipKeepTakeout } = await loadKeepImport();
			if (isZipBytes(bytes)) {
				const files = await unzipKeepTakeout(bytes);
				const { notes, missingAttachments } = readKeepTakeout(files);
				if (notes.length === 0) throw new Error('That zip does not contain Google Keep notes.');
				pendingImportMissing = missingAttachments;
				pendingKeepFiles = files;
				pendingImportData = null;
				keepImportReady = true;
				settingsOpen = false;
				return;
			}
			const { isEncryptedScrapsCacheBackup } = await loadBackupCrypto();
			let data: unknown = null;
			try {
				data = JSON.parse(new TextDecoder().decode(bytes));
			} catch {
				// Not JSON, so not a backup: the check below says so in the app's own words.
			}
			if (!isEncryptedScrapsCacheBackup(data))
				throw new Error('This is not a Scraps Cache backup or Google Keep Takeout.');
			pendingEncryptedBackup = data;
			pendingKeepFiles = null;
			keepImportReady = false;
			backupDialogMode = BackupOperation.Import;
			showingImportGuide = false;
			settingsOpen = false;
		} catch (err) {
			backupImportError = err instanceof Error ? err.message : 'Could not read that file.';
		} finally {
			importingBackup = false;
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if ((apple ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey && shortcutLetter(e) === 'k') {
			e.preventDefault();
			// A dialog keeps the keyboard until it is answered; a menu makes way.
			if (backLayers.isOpen('dialog')) return;
			const front = backLayers.top;
			if (front?.name === 'menu') front.close();
			uiStore.paletteOpen = !uiStore.paletteOpen;
			return;
		}
		// Ctrl+/ focuses composer.
		if ((e.ctrlKey || e.metaKey) && e.key === '/') {
			e.preventDefault();
			// A dialog keeps the keyboard until it is answered. An open note is not one of
			// these: it is put away for the new one.
			if (backLayers.isOpen('dialog') || backLayers.isOpen('palette')) return;
			if (searchMode) {
				searchOpen = false;
				flushSync();
			}
			startNewNote();
		}
		if (importingBackup && e.key === 'Escape') {
			e.preventDefault();
			e.stopImmediatePropagation();
		}
	}
</script>

{#snippet searchBox()}
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		role="search"
		class={cx(styles.searchBox, layout.kind === 'wide' && styles.searchBoxCentred)}
		onfocusin={() => (searchOpen = hasInlineComposer)}
		onfocusout={onSearchFocusOut}
		onkeydown={(event) => {
			if (event.key !== 'Escape' || event.defaultPrevented || filterMenuOpen) return;
			event.preventDefault();
			if (hasInlineComposer) void closeSearch();
			else uiStore.clearSearch();
		}}
	>
		<input
			bind:this={searchField}
			value={uiStore.searchInput}
			oninput={(event) => uiStore.setSearchInput(event.currentTarget.value)}
			type="search"
			placeholder="Search"
			aria-label="Search notes"
			class={cx(input({ variant: 'unstyled' }), styles.searchInput)}
		/>
		<!-- Opening a filter is being in search: one cleared after the field lost focus keeps the field. -->
		<SearchFilters
			onOpenChange={(open) => {
				filterMenuOpen = open;
				if (open && hasInlineComposer) searchOpen = true;
			}}
		/>
		{#if uiStore.searchActive}
			<!-- Something to clear: the cross replaces the magnifier in the same box so nothing shifts. -->
			<button
				type="button"
				class={cx(
					iconButton({ variant: 'ghost', size: { base: 'compact', md: 'standard' } }),
					styles.searchClear
				)}
				data-search-mark
				onmousedown={(event) => event.preventDefault()}
				onclick={() => {
					uiStore.clearSearch();
					searchField?.focus();
				}}
				aria-label="Clear search"
			>
				<X class={iconMd} aria-hidden="true" />
			</button>
		{:else}
			<!-- A press on the magnifier keeps the cursor in the field: losing it would close an empty search. -->
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<span
				class={styles.searchMark}
				data-search-mark
				onmousedown={(event) => {
					event.preventDefault();
					searchField?.focus();
				}}
			>
				<Search class={iconMd} aria-hidden="true" />
			</span>
		{/if}
	</div>
{/snippet}

{#snippet syncButton()}
	<Tooltip content={syncControlLabel}>
		<button
			type="button"
			class={iconButton({ variant: 'ghost', size: { base: 'compact', sm: 'standard' } })}
			onclick={() => {
				pairingCode = '';
				settingsOpen = false;
				// Sync opens over the feed: a note open beside iPhone Duo's column is put away.
				void closeNote();
				uiStore.syncOpen = !uiStore.syncOpen;
			}}
			aria-label={syncControlLabel}
			aria-haspopup="dialog"
			aria-expanded={uiStore.syncOpen}
			data-scrapscache-sync-control
		>
			<!-- The spin turns this span, not the icon: Safari treats a transform on
			     an svg root as its own user space, so the icon sat still there. -->
			<span
				class={[
					iconMd,
					styles.syncIcon,
					(syncScheduler.busy || importingBackup || workspaceRewrites.importing) &&
						'scrapscache-sync-icon-active'
				]}
				data-scrapscache-sync-spinner
			>
				<Cloud
					class={[iconMd, syncTone[syncStatus]]}
					data-scrapscache-sync-icon
					aria-hidden="true"
				/>
			</span>
		</button>
	</Tooltip>
{/snippet}

{#snippet settingsMenu(placement?: 'left-start')}
	<SettingsMenu
		phone={layout.narrow}
		{placement}
		bind:open={settingsOpen}
		onExport={startBackupExport}
		onImport={startBackupImport}
		onTextSettings={openTextSettings}
		onAppIcon={openAppIcon}
		importing={importingBackup || workspaceRewrites.importing}
		importError={backupImportError}
	/>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<header
	class={hstack({
		h: 'var(--app-topbar-height)',
		flexShrink: 0,
		px: { base: 'sm', sm: 'md' },
		gap: { base: '2xs', sm: 'sm' },
		position: 'relative',
		zIndex: 20
	})}
	onpointerdown={onHeaderPointerDown}
>
	{#if selectionStore.active}
		<!-- The bar works on the picked notes until the selection is let go. -->
		<SelectionBar />
	{:else}
		{#if plan.lead === 'sidebarToggle'}
			<Tooltip content="Toggle sidebar">
				<button
					class={iconButton({ variant: 'ghost', size: { base: 'compact', sm: 'standard' } })}
					onclick={() => uiStore.toggleSidebar()}
					aria-label="Toggle sidebar"
				>
					<MenuIcon class={iconMd} aria-hidden="true" />
				</button>
			</Tooltip>
		{:else if plan.lead === 'title'}
			<!-- Beside iPhone Duo's column, folded or on the Labels screen, or on a phone view
			     without a composer: the view name heads the bar. -->
			<span
				class={plan.actions === 'column' ? styles.columnTitle : styles.phoneTitle}
				data-view-title
			>
				{viewTitle}
			</span>
		{/if}

		<!-- Kept in a single branch across posture and viewport transitions so an open
		     composer (and any in-flight attachment) never unmounts when folding or resizing. -->
		{#if composer && !searchMode}
			<div
				class={composer.overlay ? noteComposerStyles.dockOverlay : noteComposerStyles.dock}
				data-composer-dock={composer.overlay ? 'overlay' : 'inline'}
			>
				<NoteComposer
					labels={composer.labels}
					reminderDay={composer.reminderDay}
					placeholder={composer.placeholder}
				/>
			</div>
		{/if}

		{#if showSearchBox}
			{@render searchBox()}
		{/if}

		<!-- Search and its close button take turns in one place, so the field has the note
		     bar's exact box. Neither has the app's tooltip: the pointer that pressed one
		     rests on the other, where a tooltip would open unasked and take the next Escape. -->
		{#if searchMode}
			<!-- The press keeps focus in the field until the click closes it. -->
			<button
				bind:this={closeSearchButton}
				type="button"
				class={cx(
					iconButton({ variant: 'ghost', size: { base: 'compact', sm: 'standard' } }),
					styles.searchToggle
				)}
				onmousedown={(event) => event.preventDefault()}
				onclick={() => void closeSearch()}
				aria-label="Close search"
			>
				<SquarePen class={iconMd} aria-hidden="true" />
			</button>
		{:else if hasInlineComposer}
			<button
				bind:this={searchButton}
				type="button"
				class={cx(
					iconButton({ variant: 'ghost', size: { base: 'compact', sm: 'standard' } }),
					styles.searchToggle
				)}
				title="Search notes"
				onclick={() => void openSearch()}
				aria-label="Search notes"
			>
				<Search class={iconMd} aria-hidden="true" />
			</button>
		{:else if layout.kind === 'wide'}
			<!-- No note bar to go back to: the button's place stays, so the field stands where it does on every view. -->
			<span class={styles.searchToggleSpace} aria-hidden="true"></span>
		{/if}

		{#if plan.actions !== 'column'}
			{@render syncButton()}
			{@render settingsMenu()}
		{/if}
	{/if}

	{#if plan.actions === 'column'}
		<!-- Beside iPhone Duo's column: sync and settings stand in the column's stack
		     (portalToColumnActions), and stay there while notes are selected. -->
		<div {@attach portalToColumnActions} class={styles.columnActions} data-column-controls>
			{@render syncButton()}
			{@render settingsMenu('left-start')}
		</div>
	{/if}
</header>

<svelte:window
	onkeydown={handleKeydown}
	onhashchange={openPairingLink}
	onpageshow={openPairingLink}
	onfocus={openPairingLink}
	onpopstate={openPairingLink}
/>
<svelte:document onvisibilitychange={openPairingLink} />

{#if uiStore.paletteOpen}
	<CommandPalette onClose={() => (uiStore.paletteOpen = false)} onBackup={startBackupExport} />
{/if}

{#if uiStore.syncOpen}
	{#await loadSyncModal() then { default: SyncModal }}
		{#key `${pairingCode}:${planReturn}`}
			<SyncModal
				initialPairingCode={pairingCode}
				{planReturn}
				onClose={() => {
					uiStore.syncOpen = false;
					pairingCode = '';
					planReturn = null;
				}}
			/>
		{/key}
	{:catch cause}
		<SyncModalUnavailable
			message={cause instanceof Error ? cause.message : 'Could not open sync settings.'}
			onClose={() => {
				uiStore.syncOpen = false;
				pairingCode = '';
			}}
		/>
	{/await}
{/if}

{#if textSettingsOpen}
	<TextSettingsDialog onClose={() => (textSettingsOpen = false)} />
{/if}

<!-- The iPhone app's alone, so it loads when first opened. -->
{#if appIconOpen}
	{#await loadAppIconDialog() then { default: AppIconDialog }}
		<AppIconDialog onClose={() => (appIconOpen = false)} />
	{/await}
{/if}

<ImportGuideDialog
	open={showingImportGuide}
	busy={importingBackup}
	error={backupImportError}
	keepReady={keepImportReady}
	missing={pendingImportMissing}
	onFile={importBackupFile}
	onSelectMode={selectImportMode}
	finalFocusEl={() => (backupDialogMode === null ? settingsTrigger() : null)}
	onClose={() => {
		showingImportGuide = false;
		keepImportReady = false;
		pendingKeepFiles = null;
		backupImportError = '';
	}}
/>

<BackupImportModeDialog
	open={choosingImportMode}
	error={backupImportError}
	keepImport={pendingKeepFiles !== null}
	missing={pendingKeepFiles ? 0 : pendingImportMissing}
	onSelect={selectImportMode}
	finalFocusEl={settingsTrigger}
	onClose={() => {
		choosingImportMode = false;
		pendingImportData = null;
		pendingKeepFiles = null;
		backupImportError = '';
	}}
/>

<BackupPassphraseDialog
	open={backupDialogMode !== null}
	mode={backupDialogMode ?? BackupOperation.Export}
	busy={backupBusy}
	error={backupImportError}
	notice={backupNotice}
	onSubmit={submitBackupPassphrase}
	onClose={() => {
		backupDialogMode = null;
		pendingEncryptedBackup = null;
		backupImportError = '';
		backupNotice = '';
	}}
/>
