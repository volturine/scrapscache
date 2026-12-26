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
	import { pastedText, readCopiedNotePaste } from '#lib/noteClipboard.js';
	import { getClipboardFiles } from '#lib/noteImages.js';
	import { foreignPhotoIds } from '#lib/photoMarker.js';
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
	import { flushSync, onMount, tick, untrack } from 'svelte';
	import { attachSyncCloudIndicator } from '#lib/syncCloudIndicator.js';
	import { attachAppViewport } from '#lib/appViewport.js';
	import { holdCardFocus } from '#lib/cardFocus.js';
	import { attachDoublePressGuard } from '#lib/doublePress.js';
	import { isNativeApp } from '#lib/native.js';
	import { layout } from '#lib/layout.svelte.js';
	import { sideColumn } from '#lib/sideColumn.svelte.js';
	import { dayKey, dayKeySpan, reminderTimeForDay } from '#lib/utils.js';
	import { appClock } from '#lib/appClock.svelte.js';
	import { backLayers, layerWhile, nextTask, type LayerName } from '#lib/backLayers.svelte.js';
	import { profileForWorkspaceTag, readNoteLink, withNoteLink } from '#lib/noteLinks.js';
	import { beforeNavigate, goto } from '$app/navigation';
	import { navigating, page } from '$app/state';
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
	/** Puts the keyboard back by the open note's card, which may be gone by the time it closes. */
	let returnToCard: (() => void) | undefined;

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
		returnToCard = holdCardFocus([id]);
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
		}
		await backLayers.settled();
	}

	/** Make `pid` the open workspace, closing an open note first. */
	async function switchToWorkspace(pid: string): Promise<boolean> {
		if (pid === syncStore.activeId) return true;
		await closeEditingNote();
		const switched = await profileCoordinator.switchTo(pid);
		if (!switched.success) noteLinkProblem = switched.error ?? 'Could not open that workspace.';
		return switched.success;
	}

	/** Put away what would cover a note; what is too busy to close is told, as no note opens. */
	async function clearForNote(): Promise<boolean> {
		const cleared = await backLayers.clearForNote();
		if (cleared === 'blocked')
			noteLinkProblem =
				'Something else is still busy and has to stay open. Wait until it is done, then open the note again.';
		return cleared === 'clear';
	}

	/** Open a note in its own workspace: a reminder from another one switches to it first. */
	async function openNoteInWorkspace(pid: string, noteId: string) {
		if (pid === syncStore.activeId && editingId === noteId) return;
		// A drawing not saved yet asks, and keeps its note open if the answer is no.
		if (!(await clearForNote())) return;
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
	let addressRead = false;

	/**
	 * The open note's own layer: Back first puts away what is open inside the note (a
	 * menu, the find bar, a version preview), then saves and closes the note.
	 */
	layerWhile(
		() => editingId !== null,
		'note',
		() => {
			if (dismissEditorLayer?.()) return;
			if (closeOpenNote) void closeOpenNote();
			else closeEditor();
		}
	);

	// Here, not in the screen itself, which stays mounted while it fades out.
	layerWhile(
		() => uiStore.labelsOpen,
		'labels',
		() => {
			uiStore.labelsOpen = false;
		}
	);

	// The address names the open note and its workspace, so copying it shares
	// the note and reloading reopens it.
	$effect(() => {
		void editingId;
		void syncStore.activeProfile;
		untrack(() => backLayers.changed());
	});

	/** This address with the open note in it, or without one when `layers` holds no note. */
	function addressWith(layers: readonly LayerName[]): string {
		const profile = syncStore.activeProfile;
		const open =
			layers.includes('note') && editingId && profile ? { profile, noteId: editingId } : null;
		return withNoteLink(new URL(window.location.href), open);
	}

	/** Settles once no navigation is under way: two at a time would undo each other. */
	async function navigationIdle() {
		// SvelteKit reads the entry a popstate came to a few microtasks after the event.
		await nextTask();
		let seen: Promise<void> | null = null;
		while (navigating.complete && navigating.complete !== seen) {
			seen = navigating.complete;
			await seen.catch(() => undefined);
			await nextTask();
		}
	}

	// A reload on the phone's Labels screen comes back to it: the entry says it was open.
	if (page.state.layers?.includes('labels') && layout.navigation !== 'sidebar') {
		uiStore.labelsOpen = true;
	}

	/**
	 * Open the note a link points at, in the workspace the link names. A link without a
	 * workspace opens in the active one. The address is left alone until that is done:
	 * a note's entry that Back, Forward or a reload came to is the one it opens in.
	 */
	async function openNoteFromLink() {
		const release = backLayers.hold();
		try {
			await followNoteLink();
		} finally {
			release();
		}
	}

	async function followNoteLink() {
		const link = readNoteLink(new URL(window.location.href));
		if (!link || link.noteId === editingId) return;
		// A link pasted into an open tab lands while another note may be open: save it first.
		// A drawing not saved yet asks, and keeps its note open if the answer is no.
		if (!(await clearForNote())) return;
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

	/**
	 * What decides when a reminder comes, and whether it may show the note's text: one shown
	 * before may still be up after the reminder is taken off. The text itself is left out,
	 * so typing does not count.
	 */
	const reminderTimes = $derived(
		JSON.stringify(
			notesStore.notes.flatMap((note) =>
				note.reminder == null && !note.secret
					? []
					: [[note.id, note.reminder, note.repeat, note.archived, note.trashed, note.secret]]
			)
		)
	);
	// However a note came, changed or went, its reminder follows: a list taken only
	// where one is picked would miss notes made, archived or trashed elsewhere.
	$effect(() => {
		void reminderTimes;
		// Being loaded again, the list is empty for a while: its reminders are not gone.
		if (!notesStore.loaded) return;
		const pid = syncStore.activePid;
		const notes = notesStore.notes;
		untrack(() => reminderStore.sync(pid, notes));
	});

	onMount(() => {
		applyEditorOpen(editingId !== null);
		const stopViewport = attachAppViewport(document.documentElement);
		const stopDoublePressGuard = attachDoublePressGuard();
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
		const stopLayers = backLayers.attach({
			// A link pasted into the tab makes an entry of the browser's own, with no state.
			here: () => (history.state === null ? [] : (page.state.layers ?? [])),
			address: () => {
				const { pathname, search, hash } = window.location;
				return `${pathname}${search}${hash}`;
			},
			addressWith,
			write: (how, address, layers) =>
				goto(address, {
					shallow: true,
					replace: how === 'replace',
					state: { layers: [...layers] },
					persistState: true
				}),
			back: (entries) => history.go(-entries),
			idle: navigationIdle
		});
		// The link this window opened with waits for its workspace to load and sync.
		const releaseAddress = readNoteLink(new URL(window.location.href)) ? backLayers.hold() : null;
		uiStore.viewChangeHandler = restoreFeedScroll;
		attachSyncCloudIndicator(syncScheduler);
		notesStore.onAfterSync = () => reminderStore.sync(syncStore.activePid, notesStore.notes);
		// Whichever workspace it was: its reminders are due with the workspace closed too.
		const stopPublishing = syncScheduler.whenCommitted((pid, notes) =>
			reminderStore.publish(pid, notes)
		);
		notesStore.onProfileReload = (pid, notes) => reminderStore.activateProfile(pid, notes);
		void notesStore.init().then(async () => {
			await notesStore.refreshProfileEffects();
			// A note only the relay has yet is here once the catch-up the load asked for ends.
			await syncScheduler.catchUp(syncStore.activeId, CAUGHT_UP_MS);
			await openNoteFromLink();
			addressRead = true;
			releaseAddress?.();
		});
		const onPopState = (event: PopStateEvent) => {
			// A link pasted into this tab only changes the fragment, on an entry with no state
			// yet. Nothing was gone back from, so what is open closes as for any other note.
			if (event.state === null) backLayers.changed();
			else if (backLayers.popped()) return;
			const link = readNoteLink(new URL(window.location.href));
			if (addressRead && link && link.noteId !== editingId) void openNoteFromLink();
		};
		window.addEventListener('popstate', onPopState);
		// First of all: SvelteKit has the open bar put away on this event, and its layer with it.
		const onBeforeUnload = () => backLayers.unloading();
		window.addEventListener('beforeunload', onBeforeUnload, true);
		// Gone back to, the browser may show this very page again, its layers still open.
		const onPageShow = (event: PageTransitionEvent) => {
			if (event.persisted) backLayers.stayed();
		};
		window.addEventListener('pageshow', onPageShow);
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
			notesRead: () => !notesStore.loading && !notesStore.deviceReadFailed,
			reconcile: reconcileReminders,
			openNote: (pid, noteId) => void openNoteInWorkspace(pid, noteId),
			// A reminder fired before its note synced: the workspace is shown and pulls it.
			openWorkspace: async (pid) => {
				const shown = await switchToWorkspace(pid);
				if (shown) void syncScheduler.request(pid);
				return shown;
			},
			triggerSync: (pid) => void syncScheduler.request(pid)
		});
		void preloadVapidPublicKey();
		if ('serviceWorker' in navigator) {
			if (import.meta.env.PROD) {
				void registerServiceWorker()
					.then((reg) => reg.update())
					.then(() => reminderStore.sync(syncStore.activePid, notesStore.notes))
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
			window.removeEventListener('popstate', onPopState);
			window.removeEventListener('beforeunload', onBeforeUnload, true);
			window.removeEventListener('pageshow', onPageShow);
			stopLayers();
			stopSyncEvents();
			notesStore.onProfileReload = null;
			notesStore.onAfterSync = null;
			stopPublishing();
			uiStore.viewChangeHandler = null;
			stopViewport();
			stopDoublePressGuard();
			nativeStopped = true;
			stopNative?.();
			applyEditorOpen(false);
			stopReminders();
			stopReminderHistory();
		};
	});

	beforeNavigate((navigation) => {
		// Only a layer's entry comes or goes; the view stays.
		if (navigation.shallow) return;
		if (composerStore.writing) void composerStore.finish();
		const { to, type, willUnload } = navigation;
		if (willUnload || !to || type === 'popstate' || !backLayers.covering) return;
		// A page gone to from a layer (a label from the Labels screen, a place from the
		// palette) waits for the layer's entry to go: Back would stop at it on the way.
		navigation.cancel();
		void backLayers.toPage(() =>
			goto(to.url, { replace: to.url.pathname === window.location.pathname })
		);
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

	/** What a note started in the view that is open begins with. */
	function viewDefaults(plain: boolean): { labels: string[]; reminder: number | null } {
		const labels =
			!plain &&
			uiStore.view === 'label' &&
			uiStore.activeLabelId &&
			notesStore.labels.some((label) => label.id === uiStore.activeLabelId)
				? [uiStore.activeLabelId]
				: [];
		const reminder =
			!plain && uiStore.view === 'reminders'
				? reminderTimeForDay(uiStore.reminderFilter?.from ?? dayKey(Date.now()))
				: null;
		return { labels, reminder };
	}

	function startNoteInEditor(seed?: NoteSeed, plain = startsPlain()) {
		const { labels, reminder: seededReminder } = viewDefaults(plain);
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
		const text = pastedText(event.clipboardData);
		if (!text.trim()) return;
		event.preventDefault();
		const seed = (text: string, images?: NoteImage[]) => ({
			...(splitPastedHeading(text) ?? { body: text }),
			images
		});
		if (foreignPhotoIds(text, []).length === 0) {
			startNewNote(seed(text));
			return;
		}
		const defaults = viewDefaults(startsPlain());
		const place = viewKey();
		const focused = document.activeElement;
		const writing = composerStore.writing;
		void notesStore.withPastedPhotos(text, [], (pasted) => {
			if (!pasted.text.trim()) return;
			const note = seed(pasted.text, pasted.images);
			// Gone on to something else while the photos were read: the note joins the feed
			// without opening over it, as it was started where the paste was. Nor does it open
			// in a workspace that is being left, which would take it away again.
			if (
				profileCoordinator.switching ||
				editingId !== null ||
				composerStore.writing !== writing ||
				document.activeElement !== focused ||
				viewKey() !== place
			) {
				notesStore.createNote({ ...note, ...defaults });
			} else startNewNote(note);
		});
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

	/** `applied` settles once what the note was closed for, archiving it or so, is done. */
	function closeEditor(applied?: Promise<void>) {
		const closingId = editingId;
		editingId = null;
		autoFocusBody = false;
		editingNewDraft = false;
		dismissEditorLayer = undefined;
		applyEditorOpen(false);
		if (closingId !== null && composerStore.draftId === closingId) {
			composerStore.draftId = null;
		}
		// Its card is still in the list until then, and would take the keyboard along with it.
		if (applied) void applied.then(returnToCard);
		else returnToCard?.();
		returnToCard = undefined;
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
		<!-- A phone and iPhone Duo have their own navigation: the tab bar, and the rail. -->
		{#if uiStore.sidebarOpen && layout.navigation === 'sidebar'}
			<div class={styles.sidebar}>
				<Sidebar />
			</div>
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
