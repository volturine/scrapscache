<script lang="ts">
	import { appLayout as styles } from '$panda/styles';
	import { cx } from 'styled-system/css';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { syncStore, syncEventsClient } from '#lib/stores/sync.svelte.js';
	import Sidebar from '#lib/components/Sidebar.svelte';
	import Topbar from '#lib/components/Topbar.svelte';
	import NoteEditor from '#lib/components/NoteEditor.svelte';
	import ReminderAlert from '#lib/components/ReminderAlert.svelte';
	import { focusBodyEditorSync } from '#lib/bodyCaret.js';
	import { composerStore, type HandOffCaret } from '#lib/stores/composer.svelte.js';
	import { readCopiedNotePaste } from '#lib/noteClipboard.js';
	import { getClipboardFiles } from '#lib/noteImages.js';
	import type { NoteImage } from '#lib/types.js';
	import { iconSizeMd, phoneTabsStyles } from '$panda/styles';
	import { Plus } from '@lucide/svelte';
	import PhoneTabBar from '#lib/components/PhoneTabBar.svelte';
	import AppViews from '#lib/components/AppViews.svelte';
	import { reminderStore } from '#lib/stores/reminders.svelte.js';
	import { reminderHistoryClient } from '#lib/reminderHistoryClient.js';
	import { getAllNotesMetadata } from '#lib/db/idb.js';
	import { withoutTombstoned } from '#lib/model/index.js';
	import { readStoredTombstones } from '#lib/syncTombstones.js';
	import { CAUGHT_UP_MS, syncScheduler } from '#lib/stores/syncScheduler.js';
	import { preloadVapidPublicKey } from '#lib/reminderWake.js';
	import { registerServiceWorker } from '#lib/serviceWorker.js';
	import { provideEditorActions } from '#lib/editorContext.js';
	import { rememberRecentNote } from '#lib/recentNotes.js';
	import { splitPastedHeading } from '#lib/checklistBody.js';
	import { Drawer } from '@ark-ui/svelte/drawer';
	import { flushSync, onMount, tick, untrack } from 'svelte';
	import { attachSyncCloudIndicator } from '#lib/syncCloudIndicator.js';
	import { attachAppViewport } from '#lib/appViewport.js';
	import { isNativeApp } from '#lib/native.js';
	import { layout } from '#lib/layout.svelte.js';
	import { sideColumn } from '#lib/sideColumn.svelte.js';
	import { dayKey, dayKeySpan, reminderTimeForDay } from '#lib/utils.js';
	import { appClock } from '#lib/appClock.svelte.js';
	import { noteAddressHistory } from '#lib/noteAddressHistory.js';
	import { profileForWorkspaceTag, readNoteLink, withNoteLink } from '#lib/noteLinks.js';
	import { beforeNavigate, goto } from '$app/navigation';
	import { page } from '$app/state';
	import { profileCoordinator } from '#lib/stores/profiles.svelte.js';
	import type { StoredProfile } from '#lib/profiles.js';
	import NoteLinkNotice from '#lib/components/NoteLinkNotice.svelte';
	import ServerPrompt from '#lib/components/ServerPrompt.svelte';
	import { serverSetting } from '#lib/serverOrigin.svelte.js';
	import UndoBar from '#lib/components/UndoBar.svelte';
	import SyncAttentionBanner from '#lib/components/SyncAttentionBanner.svelte';
	import { runUndoChord } from '#lib/stores/actionUndo.svelte.js';
	import { storagePersistenceStore } from '#lib/stores/storagePersistence.svelte.js';
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();

	const nativeApp = isNativeApp();
	/** The server question was put away for this launch. */
	let serverAsked = $state(false);
	let editingId = $state<string | null>(null);
	let autoFocusBody = $state(false);
	let editingNewDraft = $state(false);
	let closeOpenNote: (() => Promise<void>) | null = null;
	let dismissEditorLayer: (() => boolean) | undefined;

	function applyEditorOpen(open: boolean) {
		document.documentElement.classList.toggle('editor-open', open);
	}

	function applyHandOffCaret(caret: HandOffCaret) {
		const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Note editor"]');
		if (!dialog) return;
		if (caret.field === 'title') {
			const titleEl = dialog.querySelector<HTMLTextAreaElement>('textarea[placeholder="Title"]');
			if (!titleEl) return;
			titleEl.focus({ preventScroll: true });
			const len = titleEl.value.length;
			titleEl.setSelectionRange(Math.min(caret.start, len), Math.min(caret.end, len));
			return;
		}
		const bodyEl = dialog.querySelector<HTMLElement>('[data-body-editor]');
		focusBodyEditorSync(bodyEl, caret.line, caret.offset);
	}

	function openEditorNow(id: string, handOff: HandOffCaret | null = null) {
		if (handOff) {
			flushSync(() => {
				rememberRecentNote(syncStore.activePid, id);
				// Body hand-offs already place focus synchronously below (so BodyEditor.focusDefault
				// is a no-op); every composer hand-off is still a fresh draft until first close.
				autoFocusBody = handOff.field === 'body';
				editingNewDraft = true;
				editingId = id;
				applyEditorOpen(true);
			});
			applyHandOffCaret(handOff);
			return;
		}
		rememberRecentNote(syncStore.activePid, id);
		autoFocusBody = false;
		editingNewDraft = false;
		editingId = id;
		applyEditorOpen(true);
	}

	function openEditor(id: string) {
		const handOff = composerStore.takeHandOffCaret();
		if (handOff) {
			openEditorNow(id, handOff);
			return;
		}
		if (editingId === id) return;
		if (editingId !== null || composerStore.writing) {
			void closeEditingNote().then(() => openEditorNow(id));
			return;
		}
		openEditorNow(id);
	}

	/**
	 * Save and close the open note or composer, so what it holds is not lost with it.
	 * Done once the note's history entry has gone too: a view or note opened before
	 * then would be the one that Back takes away.
	 */
	async function closeEditingNote() {
		if (composerStore.writing) {
			await composerStore.finish();
		}
		if (editingId !== null) {
			await closeOpenNote?.();
			// The address follows the closed note in an effect.
			await tick();
		}
		await noteEntryLeaving;
	}

	/** Make `pid` the open workspace, closing an open note first. */
	async function switchToWorkspace(pid: string): Promise<boolean> {
		if (pid === syncStore.activeId) return true;
		await closeEditingNote();
		const switched = await profileCoordinator.switchTo(pid);
		if (!switched.success) noteLinkProblem = switched.error ?? 'Could not open that workspace.';
		return switched.success;
	}

	/** Open a note in its own workspace: a reminder from another one switches to it first. */
	async function openNoteInWorkspace(pid: string, noteId: string) {
		if (!(await switchToWorkspace(pid))) return;
		if (editingId !== noteId) await closeEditingNote();
		openEditor(noteId);
	}

	/** Receipts reconcile on their own channel, even while note sync is busy. */
	function reconcileReminders(pid: string) {
		void reminderHistoryClient
			.exchange(pid)
			.catch(() => undefined)
			.finally(() => reminderStore.receiptsSettled(pid));
	}

	let noteLinkProblem = $state<string | null>(null);
	/** Off until the address this window opened with has been read. */
	let addressFollowsNote = $state(false);
	/** History entry pushed so Back closes the note instead of leaving the page. */
	let noteEntry: string | null = null;
	/** Settles when the Back that takes a closed note's entry away has landed. */
	let noteEntryLeaving: Promise<void> | null = null;
	/** Back already popped the note entry; don't push it again while the editor saves and closes. */
	let notePopped = false;
	/** Forward or back landed on a note entry that is already in history. */
	let noteFromHistory = false;

	// The address names the open note and its workspace, so copying it shares
	// the note and reloading reopens it. The note gets its own history entry
	// so Back closes it. Later changes to that entry are replaced, which does
	// not fire hashchange.
	$effect(() => {
		if (!addressFollowsNote) return;
		const noteId = editingId;
		const workspace = syncStore.activeProfile;
		untrack(() => showNoteInAddress(noteId, workspace));
	});

	function addressOf(url: URL): string {
		return `${url.pathname}${url.search}${url.hash}`;
	}

	function showNoteInAddress(noteId: string | null, workspace: StoredProfile | null) {
		if (notePopped) {
			if (!noteId) notePopped = false;
			return;
		}
		const url = new URL(window.location.href);
		const current = addressOf(url);
		const next = withNoteLink(url, noteId && workspace ? { profile: workspace, noteId } : null);
		if (noteFromHistory && noteId) {
			noteFromHistory = false;
			noteEntry = next;
			return;
		}
		const update = noteAddressHistory({
			current,
			next,
			closed: withNoteLink(url, null),
			open: noteId !== null,
			covering: noteEntry
		});
		noteEntry = update.covering;
		if (update.replace)
			void goto(update.replace, { shallow: true, replace: true, state: page.state });
		// Only the hash changes, so SvelteKit treats Back to the page underneath as
		// shallow routing: it restores the address and state without navigating.
		if (update.push) void goto(update.push, { shallow: true, state: page.state });
		if (update.back) {
			const leaving = new Promise<void>((resolve) =>
				window.addEventListener(
					'popstate',
					() => {
						if (noteEntryLeaving === leaving) noteEntryLeaving = null;
						resolve();
					},
					{ once: true }
				)
			);
			noteEntryLeaving = leaving;
			history.back();
		}
	}

	/**
	 * Open the note a link points at, in the workspace the link names. Runs once
	 * the boot workspace has loaded and synced. A link without a workspace opens
	 * in the active one.
	 */
	async function openNoteFromLink() {
		try {
			await followNoteLink();
		} finally {
			addressFollowsNote = true;
		}
	}

	async function followNoteLink() {
		const link = readNoteLink(new URL(window.location.href));
		if (!link || link.noteId === editingId) return;
		// A link pasted into an open tab lands while another note may be open: save it first.
		await closeEditingNote();
		if (link.workspaceTag) {
			const workspace = profileForWorkspaceTag(syncStore.profiles, link.workspaceTag);
			if (!workspace) {
				noteLinkProblem =
					"This note is in a workspace that isn't on this device. Connect this device to that workspace first, then open the link again.";
				return;
			}
			const switched = await profileCoordinator.switchTo(workspace.id);
			if (!switched.success) {
				noteLinkProblem = switched.error ?? `Could not switch to ${workspace.name}.`;
				return;
			}
			// The switch syncs in the background; a note only on the relay arrives with it.
			if (!notesStore.notes.some((note) => note.id === link.noteId))
				await syncScheduler.catchUp(workspace.id);
		}
		if (!notesStore.notes.some((note) => note.id === link.noteId)) {
			noteLinkProblem = `This note isn't in ${syncStore.activeProfile?.name ?? 'this workspace'}. It may have been deleted, or it hasn't synced to this device yet.`;
			return;
		}
		openEditor(link.noteId);
	}

	// A window that narrows into the phone layout must not pop the desktop sidebar
	// open as a drawer over the page; the drawer opens from More when it is wanted.
	// Untracked: the setter persists the UI state, and those reads must not make the
	// drawer's own open state a dependency, or Labels could never open it on a phone.
	$effect(() => {
		if (layout.narrow) untrack(() => (uiStore.sidebarOpen = false));
	});

	onMount(() => {
		applyEditorOpen(editingId !== null);
		const stopViewport = attachAppViewport(document.documentElement);
		// The iPhone app's pieces load only there; the web bundle leaves them out.
		let stopNative: (() => void) | null = null;
		let nativeStopped = false;
		if (isNativeApp()) {
			void import('#lib/native/app.js')
				.then((native) => {
					if (nativeStopped) return;
					stopNative = native.attachNativeApp();
				})
				.catch(() => undefined);
		}
		uiStore.viewChangeHandler = restoreFeedScroll;
		attachSyncCloudIndicator(syncScheduler);
		notesStore.onAfterSync = () => reminderStore.publish(notesStore.notes);
		notesStore.onProfileReload = (pid, notes) => reminderStore.activateProfile(pid, notes);
		void notesStore.init().then(async () => {
			await notesStore.refreshProfileEffects();
			// A note only the relay has yet is here once the catch-up the load asked for ends.
			await syncScheduler.catchUp(syncStore.activeId, CAUGHT_UP_MS);
			await openNoteFromLink();
		});
		// Pasting a link into this tab only changes the fragment; nothing reloads.
		const onHashChange = async () => {
			if (!addressFollowsNote) return;
			await followNoteLink();
			// A link that could not open leaves the address as the open note has it.
			showNoteInAddress(editingId, syncStore.activeProfile);
		};
		window.addEventListener('hashchange', onHashChange);
		const onPopState = () => {
			if (noteEntryLeaving !== null) return;
			const here = addressOf(new URL(window.location.href));
			if (editingId !== null && noteEntry !== null && here !== noteEntry) {
				noteEntry = null;
				if (dismissEditorLayer?.()) {
					showNoteInAddress(editingId, syncStore.activeProfile);
					return;
				}
				notePopped = true;
				if (closeOpenNote) void closeOpenNote();
				else closeEditor();
				return;
			}
			if (editingId === null && composerStore.writing) {
				void composerStore.finish();
			}
			if (editingId === null && readNoteLink(new URL(window.location.href))) noteFromHistory = true;
		};
		window.addEventListener('popstate', onPopState);
		const stopSyncEvents = syncEventsClient.subscribe((seq?: number) => {
			void syncScheduler.heard(syncStore.activeId, seq);
			if (syncStore.activeId) void reminderStore.syncRemoteWakes(syncStore.activeId);
		});
		const stopReminderHistory = reminderHistoryClient.attach();
		const stopReminders = reminderStore.attach({
			workspaces: () =>
				syncStore.profiles.map((profile) => ({
					id: profile.id,
					name: profile.name,
					syncKey: profile.syncKey || null
				})),
			// A note deleted for good may still have a row until its workspace next syncs.
			loadNotes: async (pid) =>
				withoutTombstoned(await getAllNotesMetadata(pid), (await readStoredTombstones(pid)).notes),
			reconcile: reconcileReminders,
			openNote: (pid, noteId) => void openNoteInWorkspace(pid, noteId),
			// A reminder fired before its note synced: the workspace is shown and pulls it.
			openWorkspace: (pid) =>
				void switchToWorkspace(pid).then((shown) => shown && syncScheduler.request(pid)),
			triggerSync: (pid) => void syncScheduler.request(pid)
		});
		void preloadVapidPublicKey();
		if ('serviceWorker' in navigator) {
			if (import.meta.env.PROD) {
				void registerServiceWorker()
					.then((reg) => reg.update())
					.then(() => reminderStore.sync(notesStore.notes))
					.catch(() => undefined);
			} else {
				void navigator.serviceWorker
					.getRegistrations()
					.then((registrations) => {
						for (const registration of registrations) void registration.unregister();
					})
					.catch(() => undefined);
			}
		}
		return () => {
			window.removeEventListener('hashchange', onHashChange);
			window.removeEventListener('popstate', onPopState);
			stopSyncEvents();
			notesStore.onProfileReload = null;
			notesStore.onAfterSync = null;
			uiStore.viewChangeHandler = null;
			stopViewport();
			nativeStopped = true;
			stopNative?.();
			applyEditorOpen(false);
			stopReminders();
			stopReminderHistory();
		};
	});

	beforeNavigate(() => {
		if (composerStore.writing) void composerStore.finish();
	});

	type NoteSeed = { title?: string; body?: string; images?: NoteImage[] };

	/**
	 * Whether a note started now belongs to no view: a search shows notes from everywhere,
	 * so the label or the day of the view under them is not the note's.
	 */
	const startsPlain = () => uiStore.searching;
	/** On while the composer opens for such a note; it reads its label and day as it opens. */
	let composerPlain = $state(false);

	function openComposer(seed?: NoteSeed & { files?: File[] }, plain = startsPlain()): boolean {
		if (!composer || composer.overlay) return composerStore.open(seed);
		// On a view whose top bar swaps the composer for search mode, mount the
		// composer synchronously before asking it to open.
		if (uiStore.searchActive) uiStore.clearSearch();
		composerPlain = plain;
		flushSync();
		const opened = composerStore.open(seed);
		composerPlain = false;
		return opened;
	}

	function startNewNote(seed?: NoteSeed, plain = startsPlain()) {
		if (editingId !== null) {
			void closeEditingNote().then(() => {
				if (openComposer(seed, plain)) return;
				startNoteInEditor(seed, plain);
			});
			return;
		}
		// A view with the composer writes the note there; the others open the editor.
		if (openComposer(seed, plain)) return;
		startNoteInEditor(seed, plain);
	}

	function startNoteInEditor(seed?: NoteSeed, plain = startsPlain()) {
		const labels =
			!plain &&
			uiStore.view === 'label' &&
			uiStore.activeLabelId &&
			notesStore.labels.some((label) => label.id === uiStore.activeLabelId)
				? [uiStore.activeLabelId]
				: [];
		const seededReminder =
			!plain && uiStore.view === 'reminders'
				? reminderTimeForDay(uiStore.reminderFilter?.from ?? dayKey(Date.now()))
				: null;
		const n = notesStore.createNote({
			title: seed?.title ?? '',
			body: seed?.body ?? '',
			images: seed?.images,
			labels,
			reminder: seededReminder
		});
		if (seededReminder != null && !seed?.title && !seed?.body && !seed?.images?.length) {
			composerStore.markSeededReminder(n.id, seededReminder);
		}
		storagePersistenceStore.requestOnce();
		autoFocusBody = true;
		editingNewDraft = true;
		editingId = n.id;
		applyEditorOpen(true);
	}

	/**
	 * Where the composer is and what a note from it starts with: Notes, a label's view,
	 * Reminders. Beside iPhone Duo's column there is none: the column's New note
	 * starts notes there, in the editor. A bar already open stays mounted (as an
	 * overlay in the top bar) until it has finished saving and importing any pending
	 * attachments.
	 */
	const composer = $derived.by(() => {
		if (uiStore.labelsOpen) {
			return composerStore.writing
				? { labels: [], reminderDay: null, placeholder: 'Take a note…', overlay: true }
				: null;
		}
		if (layout.navigation === 'rail') {
			return composerStore.writing
				? { labels: [], reminderDay: null, placeholder: 'Take a note…', overlay: true }
				: null;
		}
		switch (uiStore.view) {
			case 'notes':
				return { labels: [], reminderDay: null, placeholder: 'Take a note…', overlay: false };
			case 'label': {
				if (composerPlain)
					return { labels: [], reminderDay: null, placeholder: 'Take a note…', overlay: false };
				const id = uiStore.activeLabelId;
				const label = id ? notesStore.labels.find((entry) => entry.id === id) : undefined;
				if (!label) {
					return composerStore.writing
						? { labels: [], reminderDay: null, placeholder: 'Take a note…', overlay: true }
						: null;
				}
				return {
					labels: [label.id],
					reminderDay: null,
					placeholder: `Take a note in ${label.name}…`,
					overlay: false
				};
			}
			case 'reminders': {
				if (composerPlain)
					return { labels: [], reminderDay: null, placeholder: 'Take a note…', overlay: false };
				const today = dayKey(appClock.now);
				const day = uiStore.reminderFilter?.from ?? today;
				const { start } = dayKeySpan(day);
				const words =
					day === today
						? 'today'
						: new Date(start).toLocaleDateString([], {
								weekday: 'short',
								month: 'short',
								day: 'numeric'
							});
				return {
					labels: [],
					reminderDay: day,
					placeholder: `Take a note for ${words}…`,
					overlay: false
				};
			}
			default:
				return composerStore.writing
					? { labels: [], reminderDay: null, placeholder: 'Take a note…', overlay: true }
					: null;
		}
	});

	// Paste on the note gallery (no editor open, no editable field focused)
	// starts a new note seeded with the pasted text (or copied note with photos) and opens it.
	function handleGalleryPaste(event: ClipboardEvent) {
		if (editingId !== null) return;
		// An editor that took the paste may have redrawn the row it landed in, which
		// leaves the target outside any field by the time the event arrives here.
		if (event.defaultPrevented) return;
		if (!(event.target instanceof Element)) return;
		if (event.target.closest('input, textarea, [contenteditable], .canvas-editor-shell')) return;
		const copied = readCopiedNotePaste(event.clipboardData);
		if (copied) {
			event.preventDefault();
			startNewNote({
				title: copied.title,
				body: copied.body,
				images: copied.images
			});
			return;
		}
		// Files go to the composer's note; a view without one has nothing to take them.
		const files = getClipboardFiles(event.clipboardData);
		if (files.length > 0) {
			if (openComposer({ files })) event.preventDefault();
			return;
		}
		const text = event.clipboardData?.getData('text/plain');
		if (!text?.trim()) return;
		event.preventDefault();
		const split = splitPastedHeading(text);
		startNewNote(split ? { title: split.title, body: split.body } : { body: text });
	}

	/**
	 * The column's New note. It leaves the palette and the Labels screen, so the note
	 * it opens in the editor is put away into the view it was written for, and a note
	 * already open is saved and put away first: its close would otherwise take the new
	 * one with it. Always the editor: a bar still open from before the fold is being
	 * put away by this very press.
	 */
	async function newNoteFromColumn() {
		uiStore.paletteOpen = false;
		uiStore.labelsOpen = false;
		await closeEditingNote();
		startNoteInEditor();
	}

	provideEditorActions({ openNote: openEditor, startNewNote, closeNote: closeEditingNote });

	let feedEl: HTMLElement | null = $state(null);

	// Preserve each view's scroll offset across switches; display:none panes
	// would otherwise lose it. Save on scroll so restore does not need to
	// read scrollTop after the outgoing pane is already hidden.
	const scrollTops = new Map<string, number>();

	/**
	 * The phone's Labels screen and a search's results take the feed's place without
	 * changing the view, so each has a key of its own: the scroll reset it causes must
	 * not overwrite the offset of the view it covers.
	 */
	function viewKey(): string {
		if (uiStore.labelsOpen) return 'labels-screen';
		if (uiStore.searching) return 'search';
		const { view, activeLabelId: labelId } = uiStore;
		return labelId ? `${view}:${labelId}` : view;
	}

	function rememberFeedScroll() {
		if (!feedEl) return;
		scrollTops.set(viewKey(), feedEl.scrollTop);
	}

	function restoreFeedScroll() {
		if (!feedEl) return;
		const key = viewKey();
		const target = scrollTops.get(key) ?? 0;
		queueMicrotask(() => {
			if (feedEl && viewKey() === key) {
				feedEl.scrollTop = target;
			}
		});
	}

	// Opening or leaving the Labels screen swaps what the feed shows, like a view change.
	$effect(() => {
		void uiStore.labelsOpen;
		untrack(restoreFeedScroll);
	});

	// So does a search, and each one starts at the top of its results.
	$effect(() => {
		if (uiStore.searching) scrollTops.delete('search');
		untrack(restoreFeedScroll);
	});

	function closeEditor() {
		const closingId = editingId;
		editingId = null;
		autoFocusBody = false;
		editingNewDraft = false;
		dismissEditorLayer = undefined;
		applyEditorOpen(false);
		if (closingId !== null && composerStore.draftId === closingId) {
			composerStore.draftId = null;
		}
	}

	function closeMobileSidebar() {
		uiStore.sidebarOpen = false;
	}

	const metaTitle = $derived.by(() => {
		// The phone's Labels screen covers the view without changing it, and is a place of its own.
		if (uiStore.labelsOpen) return 'Labels · Scraps Cache';
		switch (uiStore.view) {
			case 'kanban':
				return 'Kanban · Scraps Cache';
			case 'reminders':
				return 'Reminders · Scraps Cache';
			case 'archive':
				return 'Archive · Scraps Cache';
			case 'trash':
				return 'Trash · Scraps Cache';
			case 'label': {
				const label = notesStore.labels.find((l) => l.id === uiStore.activeLabelId);
				return label ? `${label.name} · Scraps Cache` : 'Label · Scraps Cache';
			}
			default:
				return 'Scraps Cache';
		}
	});
</script>

<!-- Description and preview tags are the app's defaults in src/app.html; only the
     tab title follows the view. -->
<svelte:head>
	<title>{metaTitle}</title>
</svelte:head>

<svelte:window onpaste={handleGalleryPaste} onkeydown={runUndoChord} />

<!-- Before the frame in the document, so the frame paints over it. -->
{#if layout.narrow}
	<div class={styles.tabBarSafeArea} data-tabbar-safe-area aria-hidden="true"></div>
{/if}
<div class="app-viewport">
	<div class={cx('app-shell', styles.shell)}>
		{#if layout.narrow}
			<Drawer.Root
				open={uiStore.sidebarOpen}
				onOpenChange={(details) => {
					uiStore.sidebarOpen = details.open;
				}}
				preventScroll={false}
				lazyMount
				unmountOnExit
			>
				<Drawer.Backdrop
					data-sidebar-backdrop
					class={styles.backdrop}
					onclick={closeMobileSidebar}
				/>
				<Drawer.Positioner class={styles.drawerPositioner}>
					<Drawer.Content
						draggable={false}
						class={styles.drawer}
						aria-label="Sidebar"
						data-sidebar-drawer
					>
						<Sidebar onNavigate={closeMobileSidebar} />
					</Drawer.Content>
				</Drawer.Positioner>
			</Drawer.Root>
		{:else}
			<!-- iPhone Duo's rail carries the navigation; the open phone on its side has no sidebar. -->
			{#if uiStore.sidebarOpen && layout.navigation === 'sidebar'}
				<div class={styles.sidebar}>
					<Sidebar />
				</div>
			{/if}
		{/if}

		<div class={styles.column}>
			<Topbar {composer} />
			<SyncAttentionBanner />
			<div class={cx('app-canvas', styles.canvas)}>
				<main
					bind:this={feedEl}
					class={cx('app-feed scrollable', styles.feed)}
					onscroll={rememberFeedScroll}
				>
					<AppViews />
				</main>
				<div class="app-float" data-app-float>
					<ReminderAlert />
					{#key editingId}
						<NoteEditor
							noteId={editingId}
							autofocusBody={autoFocusBody}
							newDraft={editingNewDraft}
							onClose={closeEditor}
							registerClose={(fn: () => Promise<void>, dismiss?: () => boolean) => {
								closeOpenNote = fn;
								dismissEditorLayer = dismiss;
							}}
						/>
					{/key}
				</div>
			</div>
			{#if layout.navigation === 'tabBar'}
				<PhoneTabBar />
			{/if}
		</div>
	</div>
</div>
<!-- iPhone Duo's status column lies outside the frame; the column's controls stand in it
     at every width: New note, which stands in for the composer there, sync and settings
     (the top bar portals them in), then the places. Search is the bar's field, so the
     places leave it out. The column stays in use beside an open note (see NoteEditor),
     and each of its controls puts the note away. -->
{#if layout.navigation === 'rail'}
	<div
		class={cx(
			phoneTabsStyles.stack,
			sideColumn.side === 'left' ? phoneTabsStyles.stackLeft : phoneTabsStyles.stackRight
		)}
		data-column-stack
	>
		<div class={phoneTabsStyles.actions}>
			<button type="button" aria-label="New note" onclick={newNoteFromColumn}>
				<Plus class={iconSizeMd} aria-hidden="true" />
			</button>
		</div>
		<div class={phoneTabsStyles.actions} data-column-actions></div>
		<PhoneTabBar rail={sideColumn.side} />
	</div>
{/if}
{#if layout.narrow && uiStore.sidebarOpen}
	<div class={styles.drawerSafeArea} aria-hidden="true"></div>
{/if}
<div class="app-overlay" data-app-overlay>
	<UndoBar />
</div>
{#if noteLinkProblem}
	<NoteLinkNotice message={noteLinkProblem} onClose={() => (noteLinkProblem = null)} />
{/if}
<!-- The iPhone app asks which server it syncs with until that is answered. -->
{#if nativeApp && !serverSetting.chosen && !serverAsked}
	<ServerPrompt onClose={() => (serverAsked = true)} />
{/if}
{@render children()}
