// Rune-based notes & labels store. Persists to IndexedDB from explicit write paths.
import type { Note, Label, NoteColor, NoteImage } from '#lib/types.js';
import {
	activeFilterCount,
	foldText,
	matchesFilters,
	NO_FILTERS,
	type SearchFilters
} from '#lib/search.js';
import {
	getAllNotesMetadata,
	getStoredAttachmentVersions,
	hydrateNoteAttachments,
	mergeNote,
	notesAwaitingAttachments,
	readStoredAttachmentVersions,
	deleteNote,
	getAllLabels,
	bulkPutNotes,
	pruneOrphanImageBlobs,
	isProfileReleased
} from '#lib/db/idb.js';
import {
	applyDraftEdit,
	applyNoteEdit,
	fieldTime,
	isTombstoned,
	mergeLabelLists,
	mergeNoteLists,
	noteContentTime,
	reminderShownAt,
	stampNewNote,
	uid,
	withoutTombstoned,
	type NotePatch,
	type ReminderRepeat
} from '#lib/model/index.js';
import { editContext, syncClock } from '#lib/editContext.js';
import { mergeHydratedImages } from '#lib/noteAttachmentHydration.js';
import {
	attachmentDecisionKey,
	withAttachmentDecisions,
	type AttachmentDecisions
} from '#lib/attachmentSettling.js';
import { AttachmentHydrationQueue } from '#lib/attachmentHydrationQueue.js';
import { syncStore } from '#lib/stores/sync.svelte.js';
import { relay } from '#lib/relayClient.js';
import { clearBoardsMirror, kanbanStore } from '#lib/stores/kanban.svelte.js';
import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
import { composerStore } from '#lib/stores/composer.svelte.js';
import { canvasLibraryStore } from '#lib/stores/canvasLibrary.js';
import { reminderHistoryStore } from '#lib/stores/reminderHistory.js';
import type { SyncSnapshot } from '#lib/syncRecords.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import { trashPurgeAt, cloneNote } from '#lib/utils.js';
import { appClock } from '#lib/appClock.svelte.js';
import { noteAttachments, toggleLineAt } from '#lib/checklistBody.js';
import { isImageAttachment } from '#lib/noteImages.js';
import { plainLine } from '#lib/noteLine.js';
import {
	bodyHasPhotoMarker,
	foreignPhotoIds,
	parsePhotoMarker,
	photoMarker,
	photoMarkersAsNames,
	renamePhotoMarkers,
	stripPhotoMarkers
} from '#lib/photoMarker.js';
import { joinWrappedHttpUrls } from '#lib/linkPreview.js';
import {
	noteNeedsDurableWrite,
	readLabelsMirror,
	pendingLabels,
	pendingNoteDeletes,
	readNotesMirror,
	readPendingNotes,
	settlePendingNotes
} from '#lib/noteStorage.js';
import {
	addTombstones,
	changedTombstones,
	newestTombstones,
	readStoredTombstones
} from '#lib/syncTombstones.js';
import {
	ensureAttachmentPreview,
	prepareAttachmentForMemory,
	stripFullPreviewBytes
} from '#lib/noteImages.js';
import { isCanvasAttachment } from '#lib/canvasAttachment.js';
import { formatStorageError } from '#lib/imageBlob.js';
import {
	abandonedAttachments,
	attachmentIdOf,
	dropUnfinished,
	finishAttachment,
	hasUnfinished,
	inOneWindow,
	isAwaitingAttachment,
	type UnfinishedAttachment
} from '#lib/unfinishedAttachments.js';
import { type ScrapsCacheBackup } from '#lib/backup.js';
import { countMissing, readUnfinished, withRelayBytes } from '#lib/backupAttachments.js';
import { noteRecordKeys } from '#lib/syncEngine.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import { NoteSaving } from '#lib/stores/noteSaving.js';
import { clearPendingJournals } from '#lib/pendingJournal.js';
import { localWritesLanded, trackLocalWrites } from '#lib/localWrites.js';
import { withWorkspaceLock } from '#lib/webLock.js';
import { readWorkspace } from '#lib/workspaceSync.js';

/** What deleting a label with its notes changes on each note. */
type NoteTrashState = Pick<Note, 'id' | 'trashed' | 'trashedAt' | 'pinned' | 'archived'>;

/** The undo bar's words for a move: the message for one note, and what follows "2 notes". */
const MOVED = {
	archived: ['Note archived', 'archived'],
	trashed: ['Moved to trash', 'moved to trash'],
	restored: ['Note restored', 'restored']
} as const;
type Move = keyof typeof MOVED;

/** How long a load waits for photos another window is saving before it goes on without. */
const BYTES_LANDING_MS = 250;

/** Pasted text, with copies of the photos its marker lines stand for. */
type PastedText = { text: string; images: NoteImage[] };

export { noteContentTime, noteNeedsDurableWrite };

function byContentTime(a: Note, b: Note): number {
	return noteContentTime(b) - noteContentTime(a);
}

/** True when closing the editor should throw the note away. */
export function noteIsBlank(
	note: Note,
	seededReminderAt: number | null = composerStore.seededReminderFor(note.id)
): boolean {
	const hasReminder =
		note.reminder != null && (seededReminderAt == null || note.reminder !== seededReminderAt);
	return (
		!note.title.trim() &&
		!(note.body ?? '').split('\n').some((line) => plainLine(line) !== '') &&
		!hasReminder &&
		!noteAttachments(note).some(
			(attachment) =>
				attachment.dataUrl.length > 0 || !!attachment.thumbUrl || !!attachment.contentHash
		)
	);
}

export class NotesStore {
	/** The namespace this window currently reads and writes. */
	private get pid(): string {
		return syncStore.activePid;
	}

	notes = $state<Note[]>([]);
	labels = $state<Label[]>([]);
	loaded = $state(false);
	loading = $state(false);
	lastPersistError = $state<string | null>(null);
	failedNoteSaves = $state<Record<string, boolean>>({});
	/** The database could not be read: what is shown is not all there is. */
	deviceReadFailed = $state(false);
	deletedNoteIds = $state<Record<string, number>>({});
	deletedLabelIds = $state<Record<string, number>>({});
	/** How what this window changes reaches the database: see `noteSaving.ts`. */
	readonly saving = new NoteSaving({
		pid: () => this.pid,
		notes: () => this.notes,
		labels: () => this.labels,
		mayMirror: () => this.mayMirror(),
		failed: (context, err, pid) => this.recordPersistenceError(context, err, pid),
		saved: () => (this.lastPersistError = null),
		noteSaved: (id, ok) => {
			if (ok) {
				// A drawing left while its note could not be saved is let go of now that it is.
				if (this.failedNoteSaves[id]) void this.finishAbandonedAttachments();
				delete this.failedNoteSaves[id];
			}
			// One deleted elsewhere while it was being saved has nothing left to save.
			else if (this.notes.some((note) => note.id === id)) this.failedNoteSaves[id] = true;
		}
	});
	private attachmentLoads = new Map<string, Promise<void>>();
	private attachmentWork = new Set<Promise<void>>();
	private finishing: Promise<void> = Promise.resolve();
	/** Settles once every load under way has ended. A sync's result waits for it. */
	private boot: Promise<void> = Promise.resolve();
	private activeLoads = 0;
	/** How often this window has started over in a workspace: a load from before that is out of date. */
	private reloads = 0;
	private visibleAttachmentQueue = new AttachmentHydrationQueue((noteId) =>
		this.ensureNoteAttachments(noteId)
	);
	/** Called once this window shows what a sync or another window saved. */
	onAfterSync: (() => void) | null = null;
	/** Refreshes profile-dependent services after local state changes namespace. */
	onProfileReload: ((pid: string, notes: Note[]) => void | Promise<void>) | null = null;

	constructor() {
		this.notes = readNotesMirror(this.pid).sort(byContentTime);
		this.labels = readLabelsMirror(this.pid);
		syncScheduler.whenSynced((pid, saved) => this.show(pid, saved));
		syncScheduler.whenSaved((pid) => this.show(pid));
		syncScheduler.whenRewritten((pid) => this.showRewritten(pid));
		if (this.notes.length > 0) this.loaded = true;
		if (typeof window !== 'undefined') {
			window.addEventListener('visibilitychange', () => {
				if (document.visibilityState === 'hidden') this.saveBeforeLeaving();
				else if (this.rewrittenWhileHidden === this.pid) void this.showRewritten(this.pid);
				else if (this.staleWhileHidden === this.pid) void this.show(this.pid);
			});
			window.addEventListener('pagehide', () => this.saveBeforeLeaving());
		}
	}

	// Derived collections -------------------------------------------------
	labelsById = $derived(new Map(this.labels.map((label) => [label.id, label])));
	/** Out of the archive and trash, and not the note the composer is still writing. */
	activeNotes = $derived(
		this.notes.filter((n) => !n.archived && !n.trashed && n.id !== composerStore.draftId)
	);
	archivedNotes = $derived(this.notes.filter((n) => n.archived && !n.trashed));
	trashedNotes = $derived(this.notes.filter((n) => n.trashed));
	/** Soonest first; a repeating reminder by its next time, so the order moves on as times come. */
	notesWithReminders = $derived.by(() => {
		const now = appClock.now;
		return this.activeNotes
			.filter((n) => n.reminder != null)
			.map((n) => ({ note: n, at: reminderShownAt(n, now) ?? 0 }))
			.sort((a, b) => a.at - b.at)
			.map(({ note }) => note);
	});

	// --- Lifecycle -------------------------------------------------------
	async init() {
		let booted: () => void = () => undefined;
		const ended = new Promise<void>((resolve) => (booted = resolve));
		// An earlier load can outlast this one, and `loading` stays true until it has ended too.
		this.boot = Promise.all([this.boot, ended]).then(() => undefined);
		this.activeLoads += 1;
		this.loading = true;
		try {
			await this.load();
		} finally {
			this.activeLoads = Math.max(0, this.activeLoads - 1);
			if (this.activeLoads === 0) this.loading = false;
			booted();
		}
	}

	private async load() {
		this.staleWhileHidden = null;
		this.rewrittenWhileHidden = null;
		await syncStore.ensureProfilesLoaded();
		// After a read that failed, this window may hold the only copy of a photo added
		// since: everything it holds is kept, not only what changes during this load.
		const before = new Set(this.deviceReadFailed ? [] : this.notes);
		const labelsBefore = new Set(this.labels);
		const labelDeletesBefore = this.deletedLabelIds;

		// One read of the journal: these are the entries this boot replays, so only
		// these may be settled. Another window may journal more while this awaits.
		const pending = readPendingNotes(this.pid);
		const loadedFor = this.pid;
		const reloads = this.reloads;
		const superseded = () => loadedFor !== this.pid || reloads !== this.reloads;
		const unsavedLabels = pendingLabels.read(loadedFor);
		const unsavedNoteDeletes = pendingNoteDeletes.read(loadedFor);
		const mirrorNotes = readNotesMirror(this.pid, pending);
		const mirrorLabels = readLabelsMirror(this.pid);
		let dbNotes: Note[] = [];
		let dbLabels: Label[] = [];
		let deviceReadFailed = false;
		try {
			[dbNotes, dbLabels] = await Promise.all([
				getAllNotesMetadata(this.pid),
				getAllLabels(this.pid)
			]);
		} catch (err) {
			deviceReadFailed = true;
			this.recordPersistenceError('Could not read IndexedDB', err, loadedFor);
		}

		const read = mergeNoteLists(mirrorNotes, dbNotes);
		// A label change whose save never landed is laid over what is stored: the label
		// as it was changed, or the time it was deleted.
		const labels = mergeLabelLists(
			mergeLabelLists(mirrorLabels, dbLabels),
			Object.values(unsavedLabels).flatMap((change) =>
				change.kind === 'put' ? [change.value] : []
			)
		).sort((a, b) => a.name.localeCompare(b.name));
		const unsavedLabelDeletes = Object.fromEntries(
			Object.entries(unsavedLabels).flatMap(([id, change]) =>
				change.kind === 'delete' ? [[id, change.at]] : []
			)
		);
		const seededFlag =
			typeof localStorage !== 'undefined' ? localStorage.getItem('scrapscache-seeded') : null;

		const tombstones = await readStoredTombstones(this.pid).catch(() => ({
			notes: this.deletedNoteIds,
			labels: this.deletedLabelIds,
			boards: {}
		}));
		// A delete for good that never landed stands for a note still in the trash as
		// it was then: one restored or changed since is kept.
		const owedNoteDeletes = Object.fromEntries(
			Object.entries(unsavedNoteDeletes).filter(([id, deletedAt]) => {
				const note = read.find((candidate) => candidate.id === id);
				return note?.trashed === true && note.updatedAt <= deletedAt;
			})
		);
		if (superseded()) return;
		this.deletedNoteIds = newestTombstones(this.deletedNoteIds, tombstones.notes);
		this.deletedLabelIds = newestTombstones(
			newestTombstones(tombstones.labels, unsavedLabelDeletes),
			changedTombstones(labelDeletesBefore, this.deletedLabelIds)
		);
		// The boards hydrate from their mirror even when the device store cannot be
		// read; the rest of the boot must still run, or reminders, the first sync
		// and note links never start.
		try {
			await kanbanStore.hydrateFromDevice(loadedFor, tombstones.boards, () => !superseded());
		} catch (err) {
			this.recordPersistenceError('Could not read the boards from IndexedDB', err, loadedFor);
		}
		if (superseded()) return;
		// Loaded before any sync reads them: a sync treats what is missing here as gone.
		await Promise.all([
			canvasLibraryStore.hydrate(loadedFor),
			reminderHistoryStore.hydrate(loadedFor)
		]).catch((err) =>
			this.recordPersistenceError(
				'Could not read the canvas library or reminder history',
				err,
				loadedFor
			)
		);

		// New and edited notes and labels replace their objects. Include only changes made
		// during this load, never the old workspace or its stale initial mirror.
		if (superseded()) return;
		this.deviceReadFailed = deviceReadFailed;
		const changed = this.notes.filter((n) => !before.has(n));
		const notes = mergeNoteLists(read, changed).sort(byContentTime);
		const changedLabels = this.labels.filter((label) => !labelsBefore.has(label));
		if (
			notes.length === 0 &&
			labels.length === 0 &&
			// Starter notes greet a device once, in its first workspace.
			!seededFlag &&
			!syncStore.isLoggedIn
		) {
			localStorage?.setItem('scrapscache-seeded', '1');
			this.notes = this.seedNotes();
			this.labels = changedLabels;
			this.saving.mirrorToLS();
			try {
				await bulkPutNotes(loadedFor, this.notes);
			} catch (err) {
				this.recordPersistenceError('Could not save starter notes', err, loadedFor);
			}
		} else {
			this.notes = withoutTombstoned(notes, this.deletedNoteIds);
			this.labels = withoutTombstoned(
				mergeLabelLists(labels, changedLabels).sort((a, b) => a.name.localeCompare(b.name)),
				this.deletedLabelIds
			);
			this.saving.mirrorToLS();
			if (!deviceReadFailed) {
				try {
					// The labels the journal names are saved by its replay below, once.
					await this.saving.recoverMirrorIntoIndexedDB(
						loadedFor,
						dbNotes,
						dbLabels,
						new Set(Object.keys(unsavedLabels)),
						() => !superseded()
					);
					// The window has moved on: the journal waits for this workspace's next load.
					if (superseded()) return;
					// Every edit journaled before this boot read the journal is in IndexedDB now.
					settlePendingNotes(pending, loadedFor);
					// Each label change left unsaved is saved as it would have been.
					for (const [id, change] of Object.entries(unsavedLabels)) {
						// Deleted since the change was journaled: the delete stands.
						if (change.kind === 'put' && this.deletedLabelIds[id])
							pendingLabels.settle(loadedFor, { [id]: change });
						else this.saving.writeLabel(loadedFor, id, change, true);
					}
					if (Object.keys(owedNoteDeletes).length) {
						const stored = await addTombstones(loadedFor, owedNoteDeletes, {
							expected: new Map(read.map((n) => [n.id, n]))
						});
						await this.finishDeletes(loadedFor, Object.keys(owedNoteDeletes), stored);
					}
					// What the journal held when this load read it is deleted now, or was
					// a delete of something restored since.
					pendingNoteDeletes.settle(loadedFor, unsavedNoteDeletes);
				} catch (err) {
					this.recordPersistenceError('Could not restore IndexedDB from mirror', err, loadedFor);
				}
			}
			if (superseded()) return;
			// A synced workspace settles its attachments against the relay, at each sync.
			if (!deviceReadFailed && !syncStore.isLoggedIn) {
				await this.settleAttachmentsWithoutRelay().catch((err) =>
					this.recordPersistenceError('Could not settle attachments', err, loadedFor)
				);
			}
			if (superseded()) return;
			// A stop right after a delete for good leaves its rows, text and all, under
			// tombstones that only hide them; their photos count as used until they go.
			const leftovers = dbNotes.filter((note) => isTombstoned(note.id, this.deletedNoteIds));
			void Promise.all(leftovers.map((note) => deleteNote(loadedFor, note.id)))
				.then(() => pruneOrphanImageBlobs(loadedFor))
				.catch((err) =>
					this.recordPersistenceError(
						'Could not reclaim the storage of deleted notes',
						err,
						loadedFor
					)
				);
		}
		if (superseded()) return;
		// A draft can be empty only because its photo or drawing never got in, so that goes first.
		await this.finishAbandonedAttachments(() => this.dropAbandonedDraft());
		if (superseded()) return;
		this.purgeOldTrash();
		this.loaded = true;
		// Every workspace catches up, not only this one: one left behind may still owe
		// the relay something, and other devices may have changed any of them.
		void syncScheduler.catchUpAll();
	}

	/** Fill a note's attachment placeholders without blocking the initial note render. */
	async ensureNoteAttachments(noteId: string): Promise<void> {
		const existing = this.notes.find((note) => note.id === noteId);
		if (!existing || !(existing.images ?? []).some((image) => !image.dataUrl)) return;
		const pending = this.attachmentLoads.get(noteId);
		if (pending) return pending;

		const source = cloneNote(existing);
		const pid = this.pid;
		const load = hydrateNoteAttachments(pid, source)
			.then(async (hydrated) => {
				const listed = this.notes.find((note) => note.id === noteId)?.images;
				if (!listed) return;
				const loaded = await Promise.all(
					mergeHydratedImages(listed, hydrated.images ?? []).map(ensureAttachmentPreview)
				);
				// A big photo's preview takes a while. A note added meanwhile moves this one
				// down the list, and a sync or an edit can replace its images: find it again,
				// and fill the images it lists now that are still the same bytes.
				const index = this.notes.findIndex((note) => note.id === noteId);
				if (index === -1) return;
				const current = this.notes[index];
				const madeFrom = new Map(loaded.map((image) => [image.id, image]));
				const images = mergeHydratedImages(current.images ?? [], loaded).map((image) => {
					// A thumb goes only on the bytes it was made from.
					const made = madeFrom.get(image.id);
					return image.dataUrl &&
						!image.thumbUrl &&
						made?.thumbUrl &&
						made.dataUrl === image.dataUrl
						? { ...image, thumbUrl: made.thumbUrl }
						: image;
				});
				if (images.some((image, imageIndex) => image !== current.images?.[imageIndex])) {
					this.notes[index] = { ...current, images };
				}
			})
			.catch((err) => {
				this.recordPersistenceError(`Could not load attachments for note ${noteId}`, err, pid);
			});
		this.attachmentLoads.set(noteId, load);
		return load.finally(() => {
			if (this.attachmentLoads.get(noteId) === load) this.attachmentLoads.delete(noteId);
		});
	}

	/**
	 * Text pasted into a note with the photos its marker lines stand for: a copy, under an
	 * id of its own, of each one another note holds here. A line for any other is left out.
	 * A switch of workspace waits for `land` to have put it in a note, so it stays in the
	 * workspace it was pasted in.
	 */
	withPastedPhotos(
		text: string,
		own: readonly NoteImage[],
		land: (pasted: PastedText) => void
	): Promise<void> {
		const pid = this.pid;
		const work = this.copyPastedPhotos(pid, text, own).then((pasted) => {
			// Another only when this one was deleted from the device, which nothing holds up.
			if (pid === this.pid) land(pasted);
		});
		this.trackAttachmentWork(work);
		return work;
	}

	private async copyPastedPhotos(
		pid: string,
		text: string,
		own: readonly NoteImage[]
	): Promise<PastedText> {
		const ids = new Map<string, string>();
		const missing: string[] = [];
		const images: NoteImage[] = [];
		for (const id of foreignPhotoIds(text, own)) {
			const holder = this.notes.find((note) => note.images?.some((image) => image.id === id));
			// A photo that cannot be read must not take the text with it.
			const held =
				holder &&
				(await hydrateNoteAttachments(pid, cloneNote(holder)).catch((err) =>
					this.recordPersistenceError('Could not read a pasted photo', err, pid)
				));
			const photo = held?.images?.find((image) => image.id === id);
			if (!photo?.dataUrl) {
				missing.push(id);
				continue;
			}
			const { editedAt: _edit, ...copy } = photo;
			ids.set(id, uid());
			images.push({ ...copy, id: ids.get(id)!, createdAt: Date.now() + images.length });
		}
		return { text: renamePhotoMarkers(stripPhotoMarkers(text, missing), ids), images };
	}

	/**
	 * Put a paste at the end of the note it was meant for, whose editor closed or could not
	 * take it while the photos were read. A note that is gone by then leaves it one of its own.
	 */
	appendPasted(noteId: string, { text, images }: PastedText): void {
		if (!text.trim() && images.length === 0) return;
		const current = this.notes.find((note) => note.id === noteId);
		if (!current) {
			this.createNote({ body: text, images });
			return;
		}
		const above = current.body && !current.body.endsWith('\n') ? `${current.body}\n` : current.body;
		this.updateNote(noteId, {
			body: `${above}${text}`,
			...(images.length ? { images: [...noteAttachments(current), ...images] } : {})
		});
	}

	/**
	 * A workspace that does not sync has no relay to ask: the bytes this device holds
	 * are all there is of an attachment. A note listing another version lists the
	 * one held, and a note listing bytes that were never saved stops listing them,
	 * unless they are still to be put in. Another window that keeps failing to save a
	 * photo holds the answer up: this is then left for the next load.
	 */
	private async settleAttachmentsWithoutRelay(): Promise<void> {
		const pid = this.pid;
		const awaiting = await notesAwaitingAttachments(pid);
		const limit = AbortSignal.timeout(BYTES_LANDING_MS);
		const stored = await getStoredAttachmentVersions(pid, limit).catch((err) => {
			if (limit.aborted) return null;
			throw err;
		});
		if (!stored) return;
		const decisions: AttachmentDecisions = new Map();
		for (const note of this.notes) {
			for (const listed of note.images ?? []) {
				if (listed.dataUrl) continue;
				const held = stored.get(`${note.id}::${listed.id}`);
				if (held !== undefined && held === listed.contentHash) continue;
				if (held === undefined && awaiting.has(note.id)) continue;
				const { editedAt: _edit, thumbUrl: _preview, ...kept } = listed;
				decisions.set(
					attachmentDecisionKey(note.id, listed),
					held === undefined ? null : { ...kept, contentHash: held }
				);
			}
		}
		if (decisions.size === 0 || pid !== this.pid) return;
		for (const { id } of this.notes.slice()) {
			// Each save below gives way to other work, which can add notes, move this one
			// or open another workspace: the note is found again each time.
			if (pid !== this.pid) return;
			const index = this.notes.findIndex((note) => note.id === id);
			if (index === -1) continue;
			const note = this.notes[index];
			const settled = withAttachmentDecisions(note, decisions);
			if (settled === note) continue;
			this.notes[index] = settled;
			// Decided for the copy stored by then, which another window may have saved since.
			await mergeNote(
				pid,
				settled,
				(stored) => (stored ? withAttachmentDecisions(stored, decisions) : null),
				noteRecordKeys(settled)
			);
		}
		this.saving.scheduleMirror();
	}

	/** Queue attachment bytes only when a note card enters the viewport. */
	requestVisibleNoteAttachments(noteId: string): void {
		const note = this.notes.find((item) => item.id === noteId);
		if (!note) return;
		// Prefer thumbs on cards. Only hydrate full blobs when a photo has no thumb at all
		// or a non-image file still lacks bytes.
		const needs = (note.images ?? []).some((image) => {
			const mime = (image.mime || '').toLowerCase();
			if (
				(mime.startsWith('image/') && !mime.includes('dng') && mime !== 'image/tiff') ||
				isCanvasAttachment(image)
			) {
				return !image.thumbUrl && !image.dataUrl;
			}
			return !image.dataUrl;
		});
		if (!needs) return;
		this.visibleAttachmentQueue.enqueue(noteId);
	}

	/** Apply an edit and wait until it is durable on this device. */
	async flushNote(id: string, patch: NotePatch = {}): Promise<void> {
		const idx = this.notes.findIndex((x) => x.id === id);
		if (idx === -1) return;
		this.notes[idx] = applyNoteEdit(this.notes[idx], patch, editContext);
		await this.saving.saveNow(this.notes[idx]);
	}

	async discardIfEmpty(
		id: string,
		seededReminder: number | null = composerStore.seededReminderFor(id)
	): Promise<void> {
		const n = this.notes.find((x) => x.id === id);
		composerStore.clearSeededReminder(id);
		if (!n || !noteIsBlank(n, seededReminder) || isAwaitingAttachment(id)) return;
		const pid = this.pid;
		// Called as a bar or sheet closes, with nothing waiting on it: a workspace
		// that went away meanwhile is recorded, not thrown past every handler.
		try {
			await this.deleteNoteForever(id);
		} catch (err) {
			this.recordPersistenceError('Could not drop an empty note', err, pid);
		}
	}

	/** Clearing an established note is a recoverable deletion, including after an autosave. */
	trashIfCleared(id: string, original: Pick<Note, 'title' | 'body'>): void {
		const current = this.notes.find((n) => n.id === id);
		if (!current || current.trashed || !noteIsBlank(current)) return;
		this.updateNote(id, { title: original.title, body: original.body });
		this.trashNote(id);
	}

	/**
	 * The bar's draft from a window that went away mid-write (see
	 * `composerStore.abandonedDraft`): dropped if nothing was written into it,
	 * kept otherwise. A draft of another workspace is left for that one's load.
	 */
	private async dropAbandonedDraft(): Promise<void> {
		const id = composerStore.abandonedDraft();
		if (!id || !this.notes.some((n) => n.id === id)) return;
		if (await composerStore.isDraftLive(id)) return;
		// Another window may be putting its photo or drawing in.
		if (await hasUnfinished(this.pid, id).catch(() => true)) return;
		composerStore.forgetAbandonedDraft(id);
		await this.discardIfEmpty(id);
	}

	/** Delete trashed notes whose purge time has come (trashPurgeAt, which the countdown shows). */
	purgeOldTrash() {
		const now = Date.now();
		const ids = this.notes
			.filter((n) => n.trashed && trashPurgeAt(n.trashedAt) <= now)
			.map((n) => n.id);
		if (ids.length === 0) return;
		const pid = this.pid;
		void this.persistDeletedNotes(ids).catch((err) =>
			this.recordPersistenceError('Could not purge expired trash', err, pid)
		);
	}

	// --- CRUD ------------------------------------------------------------
	createNote(partial: Partial<Note> = {}): Note {
		const now = syncClock.now();
		const created: Note = {
			id: uid(),
			title: partial.title ?? '',
			body: partial.body ?? '',
			color: partial.color ?? 'default',
			pinned: partial.pinned ?? false,
			archived: false,
			trashed: false,
			trashedAt: null,
			...(partial.secret ? { secret: true } : {}),
			createdAt: now,
			updatedAt: now,
			reminder: partial.reminder ?? null,
			labels: [...(partial.labels ?? [])],
			images: (partial.images ?? []).map((image) => ({ ...image })),
			...(partial.linkPreviews?.length
				? { linkPreviews: partial.linkPreviews.map((preview) => ({ ...preview })) }
				: {})
		};
		const note = stampNewNote(created, editContext.writer);
		this.notes = [note, ...this.notes];
		this.saving.persist(note.id);
		return note;
	}

	/** The window is hidden or closed, and may not run again. */
	private saveBeforeLeaving(): void {
		this.saving.writeTyped();
		this.saving.mirrorToLS();
	}

	/**
	 * Persist the merge and give the editing surface the document it actually authored.
	 * `typing` is a step of an edit still going on (see `NoteSaving.persistTyping`).
	 */
	updateNote(id: string, patch: NotePatch, bodyBase?: Note, typing = false): Note | void {
		const idx = this.notes.findIndex((n) => n.id === id);
		if (idx === -1) return;
		const current = this.notes[idx];
		const { authored, merged } = applyDraftEdit(current, patch, editContext, bodyBase);
		if (merged === current) return;
		this.notes[idx] = merged;
		if (typing) this.saving.persistTyping(id);
		else this.saving.persist(id);
		return authored;
	}

	/**
	 * Put the notes in the order of their content time. An edit leaves its note where it
	 * is, so nothing moves under the person; the order follows when a note is put away.
	 */
	sortByContentTime(): void {
		if (this.notes.every((note, i, all) => i === 0 || byContentTime(all[i - 1], note) <= 0)) return;
		this.notes = [...this.notes].sort(byContentTime);
	}

	togglePin(id: string): void {
		const n = this.notes.find((x) => x.id === id);
		if (!n) return;
		this.updateNote(id, { pinned: !n.pinned });
	}

	toggleArchive(id: string): void {
		const n = this.notes.find((x) => x.id === id);
		if (!n) return;
		if (n.archived) this.restoreNotes([id]);
		else this.archiveNotes([id]);
	}

	toggleSecret(id: string): void {
		const n = this.notes.find((x) => x.id === id);
		if (!n) return;
		this.updateNote(id, { secret: !n.secret });
	}

	setColor(id: string, color: NoteColor): void {
		this.updateNote(id, { color });
	}

	setReminder(id: string, reminder: number | null, repeat: ReminderRepeat | null = null): void {
		this.updateNote(id, { reminder, repeat: repeat ?? undefined });
		this.reminderChanged();
	}

	/**
	 * A reminder was set, moved or cleared. Another device has to know before it is
	 * due, so it is sent now, not after the pause that typing gets.
	 */
	reminderChanged(): void {
		void syncScheduler.request(this.pid);
	}

	/** Toggle `[ ]` / `[x]` line in unified body text. */
	toggleBodyChecklistLine(noteId: string, lineIndex: number): void {
		const n = this.notes.find((x) => x.id === noteId);
		if (!n) return;
		const body = toggleLineAt(n.body ?? '', lineIndex);
		this.updateNote(noteId, { body });
	}

	toggleLabel(noteId: string, labelId: string): void {
		const n = this.notes.find((x) => x.id === noteId);
		if (!n) return;
		const labels = n.labels.includes(labelId)
			? n.labels.filter((l) => l !== labelId)
			: [...n.labels, labelId];
		this.updateNote(noteId, { labels });
	}

	// Many at once ---------------------------------------------------------
	/** "Note archived" for one note, "2 notes archived" for a selection. */
	private static moved(count: number, kind: Move): string {
		return count === 1 ? MOVED[kind][0] : `${count} notes ${MOVED[kind][1]}`;
	}

	private present(ids: readonly string[]): Note[] {
		const wanted = new Set(ids);
		return this.notes.filter((note) => wanted.has(note.id));
	}

	/**
	 * The one recorder for moves between Notes, Archive and Trash: apply `after` to
	 * every note and remember each one's `before` under one undo step, whose message
	 * counts the notes that changed.
	 */
	private changeMany(
		ids: readonly string[],
		kind: Move,
		fields: (note: Note) => { before: NotePatch; after: NotePatch } | null
	): void {
		const changes = this.present(ids).flatMap((note) => {
			const change = fields(note);
			return change ? [{ id: note.id, ...change }] : [];
		});
		if (changes.length === 0) return;
		for (const change of changes) this.updateNote(change.id, change.after);
		actionUndo.push({
			message: NotesStore.moved(changes.length, kind),
			noteIds: changes.map((change) => change.id),
			undo: () => {
				for (const change of changes) this.updateNote(change.id, change.before);
			},
			redo: () => {
				for (const change of changes) this.updateNote(change.id, change.after);
			}
		});
	}

	archiveNotes(ids: readonly string[]): void {
		this.changeMany(ids, 'archived', (note) =>
			note.archived
				? null
				: {
						before: { archived: false, pinned: note.pinned },
						after: { archived: true, pinned: false }
					}
		);
	}

	trashNotes(ids: readonly string[]): void {
		this.changeMany(ids, 'trashed', (note) =>
			note.trashed
				? null
				: {
						before: { trashed: false, trashedAt: note.trashedAt, pinned: note.pinned },
						after: { trashed: true, trashedAt: Date.now(), pinned: false }
					}
		);
	}

	/** Back to Notes from the archive or the trash. */
	restoreNotes(ids: readonly string[]): void {
		this.changeMany(ids, 'restored', (note) =>
			!note.archived && !note.trashed
				? null
				: {
						before: { archived: note.archived, trashed: note.trashed, trashedAt: note.trashedAt },
						after: { archived: false, trashed: false, trashedAt: null }
					}
		);
	}

	pinNotes(ids: readonly string[], pinned: boolean): void {
		for (const note of this.present(ids)) {
			if (note.pinned !== pinned) this.updateNote(note.id, { pinned });
		}
	}

	setColorMany(ids: readonly string[], color: NoteColor): void {
		for (const note of this.present(ids)) {
			if (note.color !== color) this.updateNote(note.id, { color });
		}
	}

	setReminderMany(
		ids: readonly string[],
		reminder: number | null,
		repeat: ReminderRepeat | null = null
	): void {
		for (const note of this.present(ids)) {
			this.updateNote(note.id, { reminder, repeat: repeat ?? undefined });
		}
		this.reminderChanged();
	}

	/** Put the label on every note, or take it off every note. */
	setLabelMany(ids: readonly string[], labelId: string, on: boolean): void {
		for (const note of this.present(ids)) {
			const has = note.labels.includes(labelId);
			if (on && !has) this.updateNote(note.id, { labels: [...note.labels, labelId] });
			if (!on && has)
				this.updateNote(note.id, { labels: note.labels.filter((id) => id !== labelId) });
		}
	}

	/** Only notes still in the trash: one restored since it was picked is kept. */
	async deleteNotesForever(ids: readonly string[]): Promise<void> {
		const present = this.present(ids)
			.filter((note) => note.trashed)
			.map((note) => note.id);
		if (present.length === 0) return;
		const pid = this.pid;
		await this.persistDeletedNotes(present).catch((err) =>
			this.recordPersistenceError('Could not delete notes', err, pid)
		);
	}

	// Trash ----------------------------------------------------------------
	trashNote(id: string): void {
		this.trashNotes([id]);
	}

	restoreNote(id: string): void {
		this.restoreNotes([id]);
	}

	restoreToArchive(id: string): void {
		this.changeMany([id], 'archived', (note) =>
			note.trashed
				? {
						before: {
							trashed: true,
							trashedAt: note.trashedAt,
							archived: note.archived,
							pinned: note.pinned
						},
						after: { trashed: false, trashedAt: null, archived: true, pinned: false }
					}
				: null
		);
	}

	async deleteNoteForever(id: string): Promise<void> {
		await this.persistDeletedNotes([id]);
	}

	async emptyTrash(): Promise<void> {
		const ids = this.trashedNotes.map((n) => n.id);
		if (ids.length === 0) return;
		const pid = this.pid;
		await this.persistDeletedNotes(ids).catch((err) =>
			this.recordPersistenceError('Could not empty trash', err, pid)
		);
	}

	// Labels ---------------------------------------------------------------
	createLabel(name: string): Label | null {
		const trimmed = name.trim();
		if (!trimmed) return null;
		if (this.labels.some((l) => l.name.toLowerCase() === trimmed.toLowerCase())) return null;
		const now = syncClock.now();
		const label: Label = {
			id: uid(),
			name: trimmed,
			createdAt: now,
			updatedAt: now,
			writer: editContext.writer
		};
		this.labels = [...this.labels, label].sort((a, b) => a.name.localeCompare(b.name));
		this.saving.mirrorLabels();
		this.persistLabel(label.id);
		return label;
	}

	/** False when another label has the name: two that read the same cannot be told apart. */
	renameLabel(id: string, name: string): boolean {
		const trimmed = name.trim();
		if (!trimmed) return true;
		const idx = this.labels.findIndex((l) => l.id === id);
		if (idx === -1) return true;
		if (this.labels.some((l) => l.id !== id && l.name.toLowerCase() === trimmed.toLowerCase()))
			return false;
		const renamed = {
			...this.labels[idx],
			name: trimmed,
			// Same-millisecond renames and backward clock jumps must still win.
			updatedAt: Math.max(syncClock.now(), this.labels[idx].updatedAt + 1),
			writer: editContext.writer
		};
		this.labels[idx] = renamed;
		this.labels.sort((a, b) => a.name.localeCompare(b.name));
		this.saving.mirrorLabels();
		this.persistLabel(renamed.id);
		return true;
	}

	removeLabel(id: string, options: { deleteNotes?: boolean } = {}): void {
		const label = this.labels.find((item) => item.id === id);
		if (!label) return;
		const snapshots: NoteTrashState[] = this.notes
			.filter((note) => note.labels.includes(id))
			.map((note) => ({
				id: note.id,
				trashed: note.trashed,
				trashedAt: note.trashedAt,
				pinned: note.pinned,
				archived: note.archived
			}));
		const deletedAt = Date.now();
		const affected = this.notes.filter((note) => note.labels.includes(id));

		if (options.deleteNotes) {
			// Trash notes that carry this label (recoverable from Trash).
			this.notes = this.notes.map((note) => {
				if (!note.labels.includes(id)) return note;
				const labels = note.labels.filter((labelId) => labelId !== id);
				if (note.trashed) return applyNoteEdit(note, { labels }, editContext);
				return applyNoteEdit(
					note,
					{ labels, trashed: true, trashedAt: deletedAt, pinned: false },
					editContext
				);
			});
			this.labels = this.labels.filter((item) => item.id !== id);
			this.saving.mirrorLabels();
			this.saving.persistNotes(affected.map((note) => note.id));
			this.markLabelsDeleted([id], deletedAt);
		} else {
			this.labels = this.labels.filter((item) => item.id !== id);
			const affectedNoteIds: string[] = [];
			this.notes = this.notes.map((note) => {
				if (!note.labels.includes(id)) return note;
				affectedNoteIds.push(note.id);
				return applyNoteEdit(
					note,
					{ labels: note.labels.filter((labelId) => labelId !== id) },
					editContext
				);
			});
			this.saving.mirrorLabels();
			this.saving.persistNotes(affectedNoteIds);
			this.markLabelsDeleted([id], deletedAt);
		}
		this.rememberRemovedLabel(label, snapshots, options);
	}

	// Search ---------------------------------------------------------------
	search(query: string, pool?: Note[], filters: SearchFilters = NO_FILTERS): Note[] {
		const q = foldText(query.trim());
		const base = pool ?? this.activeNotes;
		const narrowed =
			activeFilterCount(filters) === 0 ? base : base.filter((n) => matchesFilters(n, filters));
		if (!q) return narrowed;
		const labelsById = this.labelsById;
		return narrowed.filter((n) => {
			if (foldText(n.title).includes(q)) return true;
			const body = photoMarkersAsNames(joinWrappedHttpUrls(n.body ?? ''));
			if (foldText(body).includes(q)) return true;
			return n.labels.some((lid) => foldText(labelsById.get(lid)?.name ?? '').includes(q));
		});
	}

	// Backup ---------------------------------------------------------------
	/**
	 * Snapshot of the open workspace only: its notes (with full-resolution
	 * attachments), labels, boards, tombstones, canvas library, reminder
	 * history, and UI prefs. Never carries sync identity. `missing` is how many
	 * attachments it goes without, their bytes being nowhere to be had just now, or
	 * null when the database could not be read in full to tell.
	 */
	async exportBackup(): Promise<{ backup: ScrapsCacheBackup; missing: number | null }> {
		const pid = this.pid;
		const account = syncStore.account;
		// Everything but the attachment bytes is taken at once: loading those takes a
		// while, and the window may be on another workspace before it is done.
		const notes = this.notes.map(cloneNote);
		const rest = this.backupWithoutNotes();
		let readFailed = this.deviceReadFailed;
		// Read before anything else: what gets into its note from here on is not in these.
		const unfinished = await readUnfinished(pid).catch((err) => {
			console.error('[notes] could not read which attachments are unfinished', err);
			return null;
		});
		const fullNotes: Note[] = [];
		for (const note of notes) {
			const needsFull = (note.images ?? []).some((image) => !image.dataUrl);
			fullNotes.push(
				needsFull
					? await hydrateNoteAttachments(pid, note).catch((err) => {
							console.error('[notes] could not read the attachments of a note', err);
							readFailed = true;
							return note;
						})
					: note
			);
		}
		const backedUp = account ? await withRelayBytes(fullNotes, account) : fullNotes;
		return {
			backup: { ...rest, notes: backedUp },
			missing: readFailed || !unfinished ? null : countMissing(backedUp, unfinished)
		};
	}

	private backupWithoutNotes(): Omit<ScrapsCacheBackup, 'notes'> {
		return {
			version: 5,
			exportedAt: Date.now(),
			labels: this.labels.map((label) => ({ ...label })),
			boards: kanbanStore.boardsForSync(),
			activeBoardId: kanbanStore.activeBoardId,
			tombstones: { ...this.deletedNoteIds },
			labelTombstones: { ...this.deletedLabelIds },
			boardTombstones: kanbanStore.boardTombstonesForSync(),
			canvasLibrary: canvasLibraryStore.items(),
			reminderHistory: reminderHistoryStore.entriesForBackup(this.pid),
			ui: {
				sidebarOpen: uiStore.sidebarOpen,
				dark: uiStore.dark,
				layout: uiStore.layout,
				rawMarkdown: uiStore.rawMarkdown
			}
		};
	}

	// Reload all three layers. Mirror is only a fast-boot cache; IDB always participates so
	// image blobs are rehydrated even when a mirror exists.
	/**
	 * Point the in-memory state at another profile's namespace. Datasets live
	 * in separate IDB namespaces, so this only drops pending writes belonging
	 * to the previous profile and reloads from storage.
	 */
	async reloadForProfile(): Promise<void> {
		this.reloads += 1;
		actionUndo.clear();
		this.saving.cancelScheduledMirror();
		this.saving.forgetNotes();
		this.failedNoteSaves = {};
		this.deviceReadFailed = false;
		this.attachmentLoads.clear();
		this.visibleAttachmentQueue.clear();
		this.lastPersistError = null;
		this.loaded = false;
		this.notes = [];
		this.labels = [];
		this.deletedNoteIds = {};
		this.deletedLabelIds = {};
		await this.init();
		await this.refreshProfileEffects();
	}

	/** Load again after the database could not be read. */
	async readDeviceAgain(): Promise<void> {
		await this.init();
		await this.refreshProfileEffects();
	}

	async refreshProfileEffects(): Promise<void> {
		await this.onProfileReload?.(this.pid, this.notes);
	}

	/** An accepted photo import must finish before its workspace is handed over. */
	trackAttachmentWork(work: Promise<void>): void {
		this.attachmentWork.add(work);
		void work.then(
			() => this.attachmentWork.delete(work),
			() => this.attachmentWork.delete(work)
		);
	}

	/**
	 * Append converted attachments (and photo markers for images) to a note whose
	 * editor has already closed, so accepted imports finish instead of dropping. False
	 * when the note is in the trash or not here, and cannot take them now. `lacking` are
	 * the attachments it lists in a version this device does not hold.
	 */
	async appendAttachments(
		pid: string,
		noteId: string,
		added: NoteImage[],
		lacking: readonly NoteImage[] = []
	): Promise<boolean> {
		if (pid !== this.pid) return false;
		const current = this.notes.find((n) => n.id === noteId);
		if (!current || current.trashed) return false;
		const existing = noteAttachments(current);
		const seenIds = new Set(existing.map((image) => image.id));
		const without = new Set(lacking.map((image) => image.id));
		const seenHashes = new Set(
			existing
				.filter((image) => !without.has(image.id))
				.map((image) => image.contentHash)
				.filter(Boolean)
		);
		let addedAt = existing.reduce((time, image) => Math.max(time, image.createdAt + 1), Date.now());
		const fresh: NoteImage[] = [];
		for (const image of added) {
			if (seenIds.has(image.id)) continue;
			if (image.contentHash && seenHashes.has(image.contentHash)) continue;
			seenIds.add(image.id);
			if (image.contentHash) seenHashes.add(image.contentHash);
			fresh.push({ ...image, createdAt: addedAt++ });
		}
		if (fresh.length === 0) return true;
		const markers = fresh.filter(isImageAttachment).map(photoMarker);
		const patch: NotePatch = { images: [...existing, ...fresh] };
		if (markers.length > 0) {
			const baseBody = current.body ?? '';
			const above = baseBody && !baseBody.endsWith('\n') ? `${baseBody}\n` : baseBody;
			// An empty line below, as an open editor leaves: a place to go on writing.
			patch.body = `${above}${markers.join('\n')}\n`;
		}
		await this.flushNote(noteId, patch);
		return true;
	}

	/** Settles once no load is under way, so a note missing from the list is really gone. */
	async whenLoaded(): Promise<void> {
		while (this.loading) await this.boot;
	}

	/**
	 * Put in their notes the photos and drawings that were left half-way, by a window that
	 * is gone or a canvas taken down. Nothing waits for that but `afterwards`.
	 */
	async finishAbandonedAttachments(afterwards = async (): Promise<void> => {}): Promise<void> {
		const pid = this.pid;
		const abandoned = await abandonedAttachments(pid).catch((err) => {
			this.recordPersistenceError('Could not read unfinished attachments', err, pid);
			return [];
		});
		if (abandoned.length === 0) return afterwards();
		// After what this window is still finishing: a canvas can be taken down meanwhile.
		this.finishing = this.finishing
			.then(() => inOneWindow(pid, () => this.finishAttachments(pid)))
			.catch((err) => this.recordPersistenceError('Could not finish adding attachments', err, pid));
		this.trackAttachmentWork(this.finishing.then(afterwards));
	}

	private async finishAttachments(pid: string): Promise<void> {
		const abandoned = await abandonedAttachments(pid);
		// One at a time: together, a few large photos can take more memory than a phone has.
		for (const { key, item } of abandoned) {
			if (pid !== this.pid) return;
			const note = this.notes.find((candidate) => candidate.id === item.noteId);
			// It waits for a note in the trash, and goes with one deleted for good.
			if (note?.trashed) continue;
			try {
				// Not in memory is not deleted: the list is empty during a load, and lacks
				// what the database could not hand over. Reading it again picks this up.
				if (!note && (await getAllNotesMetadata(pid)).some(({ id }) => id === item.noteId))
					continue;
				if (note && !(await this.putInNote(pid, note, key, item))) continue;
				await dropUnfinished(pid, key);
				// A note blank but for this was kept for it, past the window that made it.
				if (note && item.owner && !(await notesAwaitingAttachments(pid)).has(note.id))
					await this.discardIfEmpty(note.id);
			} catch (err) {
				this.recordPersistenceError('Could not finish adding an attachment', err, pid);
			}
		}
	}

	/**
	 * Put an unfinished attachment in its note, once, wherever the app was stopped on the
	 * way: before the note listed it, with the note listing it and its bytes not stored, or
	 * with all of it stored. True when there is nothing more to do with it.
	 */
	private async putInNote(
		pid: string,
		note: Note,
		key: string,
		item: UnfinishedAttachment
	): Promise<boolean> {
		const id = attachmentIdOf(key);
		// Taken out of the note again, after a save that had failed.
		if (note.imageTombstones?.[id]) return true;
		const versions = await readStoredAttachmentVersions(pid);
		const held = (image: NoteImage) => versions.get(`${note.id}::${image.id}`);
		// A photo is known by the id it was kept under, whatever it was cropped to since. A
		// drawing may go over the canvas it was made on, and is known by what it was saved as.
		const savedAs = item.kind === 'canvas' ? item.savedAs : undefined;
		const isIt = (image: NoteImage) =>
			image.id === id || (savedAs !== undefined && image.contentHash === savedAs);
		const listed = note.images ?? [];
		if (listed.some((image) => held(image) && (image.id === id || held(image) === savedAs)))
			return true;
		// This window has it, and is still trying to save it.
		if (listed.some((image) => image.dataUrl && isIt(image))) return false;

		const added = await finishAttachment(pid, key, item);
		if (!added) return true;
		const index = this.notes.findIndex((candidate) => candidate.id === note.id);
		const current = this.notes[index];
		const lacking = (current?.images ?? []).filter(
			(image) => !image.dataUrl && held(image) !== image.contentHash
		);
		const empty = lacking.find(
			(image) => !held(image) && (isIt(image) || image.contentHash === added.contentHash)
		);
		// Moved to the trash while it was converted, the note is waited for as before. An
		// edited drawing goes in beside its canvas, which goes back to the version held.
		if (!empty || current.trashed) return this.appendAttachments(pid, note.id, [added], lacking);
		// The note has it already, in its place in the text: only the bytes are missing.
		const { name, createdAt } = empty;
		const images = (current.images ?? []).map((image) =>
			image.id === empty.id ? { ...added, id: empty.id, name, createdAt } : image
		);
		const edited = applyNoteEdit(current, { images }, editContext);
		// The same bytes again are no edit, and still have to be stored.
		this.notes[index] = edited === current ? { ...current, images } : edited;
		await this.saving.saveNow(this.notes[index]);
		return true;
	}

	/** Drain side effects that must remain owned by the outgoing profile. */
	async waitForPendingProfileWrites(): Promise<void> {
		while (this.attachmentWork.size > 0) {
			await Promise.allSettled([...this.attachmentWork]);
		}
		while (this.attachmentLoads.size > 0) {
			await Promise.allSettled([...this.attachmentLoads.values()]);
		}
		await localWritesLanded(this.pid);
	}

	// Persistence helpers --------------------------------------------------

	/**
	 * Remove one attachment. Its bytes are dropped from the device with it, so the
	 * undo step keeps the copy the caller has on screen.
	 */
	async removeAttachment(id: string, attachment: NoteImage): Promise<void> {
		let note = this.notes.find((item) => item.id === id);
		let currentAttachment = note?.images?.find((image) => image.id === attachment.id);
		if (!note || !currentAttachment) return;

		// The undo step must keep full bytes; an editor can still show a thumbnail
		// while the attachment itself is being loaded from IndexedDB.
		if (!attachment.dataUrl && !currentAttachment.dataUrl) {
			await this.ensureNoteAttachments(id);
			note = this.notes.find((item) => item.id === id);
			currentAttachment = note?.images?.find((image) => image.id === attachment.id);
			if (!note || !currentAttachment) return;
		}
		const kept = {
			...currentAttachment,
			...(attachment.dataUrl && !currentAttachment.dataUrl ? { dataUrl: attachment.dataUrl } : {})
		};
		if (!kept.dataUrl) throw new Error('Could not load the attachment bytes; it was not removed.');

		const without = (images: NoteImage[] = []) =>
			images.filter((image) => image.id !== attachment.id);
		const bodyBefore = note.body ?? '';
		const bodyAfterRemoval = stripPhotoMarkers(bodyBefore, [attachment.id]);
		const removedMarkers = bodyBefore
			.split('\n')
			.filter((line) => parsePhotoMarker(line)?.id === attachment.id);
		const saved = this.flushNote(id, {
			images: without(note.images),
			...(bodyAfterRemoval !== bodyBefore ? { body: bodyAfterRemoval } : {})
		});
		actionUndo.push({
			message: 'Attachment removed',
			noteIds: [id],
			undo: () => {
				const current = this.notes.find((item) => item.id === id);
				if (!current) return;
				const bodyNow = current.body ?? '';
				let restoredBody = bodyNow;
				if (removedMarkers.length > 0 && !bodyHasPhotoMarker(bodyNow, attachment.id)) {
					if (bodyNow === bodyAfterRemoval) {
						restoredBody = bodyBefore;
					} else {
						const separator = bodyNow === '' || bodyNow.endsWith('\n') ? '' : '\n';
						restoredBody = `${bodyNow}${separator}${removedMarkers.join('\n')}`;
					}
				}
				// Changed on another device meanwhile, it is back already, and newer than this one.
				const back = current.images?.some((image) => image.id === attachment.id);
				this.updateNote(id, {
					images: back ? current.images : [...without(current.images), kept],
					...(restoredBody !== bodyNow ? { body: restoredBody } : {})
				});
			},
			redo: () => {
				const current = this.notes.find((item) => item.id === id);
				if (!current) return;
				const bodyNow = current.body ?? '';
				const bodyAfterRedo = stripPhotoMarkers(bodyNow, [attachment.id]);
				this.updateNote(id, {
					images: without(current.images),
					...(bodyAfterRedo !== bodyNow ? { body: bodyAfterRedo } : {})
				});
			}
		});
		await saved;
	}

	private ensureLabel(name: string): Label | null {
		return (
			this.labels.find((label) => label.name.toLowerCase() === name.toLowerCase()) ??
			this.createLabel(name)
		);
	}

	/**
	 * Undo brings the label back by name and tags its notes again; notes it trashed come
	 * back. A label's delete is permanent on every device, so it comes back under a new
	 * id, and the boards that had a column or filter for it move to that one.
	 */
	private rememberRemovedLabel(
		label: Label,
		snapshots: NoteTrashState[],
		options: { deleteNotes?: boolean }
	): void {
		// The id the boards name now: each undo makes another one.
		let labelId = label.id;
		actionUndo.push({
			message: 'Label deleted',
			noteIds: snapshots.map((snap) => snap.id),
			undo: () => {
				const revived = this.ensureLabel(label.name);
				if (!revived) return;
				kanbanStore.replaceLabel(labelId, revived.id);
				labelId = revived.id;
				for (const { id, ...trashState } of snapshots) {
					const current = this.notes.find((note) => note.id === id);
					if (!current) continue;
					this.updateNote(id, {
						labels: [...new Set([...current.labels, revived.id])],
						...(options.deleteNotes ? trashState : {})
					});
				}
			},
			redo: () => {
				const id = labelId;
				// Only the notes in the original step can be trashed by its redo.
				if (options.deleteNotes) {
					const tagged = new Set(this.notes.filter((n) => n.labels.includes(id)).map((n) => n.id));
					this.trashNotes(snapshots.filter((n) => tagged.has(n.id) && !n.trashed).map((n) => n.id));
				}
				this.removeLabel(id);
			}
		});
	}

	private async persistDeletedNotes(ids: string[]): Promise<void> {
		if (ids.length === 0) return;
		const pid = this.pid;
		const deletedAt = Date.now();
		const stored = await this.saving.saveNoteDeletes(
			pid,
			Object.fromEntries(ids.map((id) => [id, deletedAt]))
		);
		await this.finishDeletes(pid, ids, stored);
		syncScheduler.changed(pid);
	}

	private async finishDeletes(pid: string, ids: string[], stored: Record<string, number>) {
		const gone = ids.filter((id) => stored[id] > 0);
		reminderHistoryStore.forgetNotes(pid, stored);
		if (pid === this.pid) {
			actionUndo.dropNotes(gone);
			for (const id of gone) delete this.failedNoteSaves[id];
			this.deletedNoteIds = newestTombstones(this.deletedNoteIds, stored);
			this.notes = withoutTombstoned(this.notes, stored);
			this.saving.scheduleMirror();
			if (gone.length !== ids.length) {
				void this.show(pid).catch((err) =>
					this.recordPersistenceError('Could not refresh notes after deleting', err, pid)
				);
			}
		}
		await Promise.all(gone.map((id) => deleteNote(pid, id))).catch((err) =>
			this.recordPersistenceError('Could not delete notes', err, pid)
		);
		syncScheduler.landed(pid);
	}

	/**
	 * A workspace was replaced whole: nothing from before that waits to be saved, or
	 * to be saved again, comes back into it.
	 */
	forgetUnsaved(pid: string): void {
		clearBoardsMirror(pid);
		canvasLibraryStore.forgetUnsaved(pid);
		this.saving.forgetUnsavedLabels(pid);
		if (pid === this.pid) this.saving.forgetNotes();
		clearPendingJournals(pid);
	}

	private markLabelsDeleted(ids: string[], deletedAt = Date.now()): void {
		if (ids.length === 0) return;
		const next = { ...this.deletedLabelIds };
		for (const id of ids) next[id] = deletedAt;
		this.deletedLabelIds = next;
		for (const id of ids) this.persistLabel(id);
	}

	/** Save a label as this window holds it now, or its delete. */
	private persistLabel(id: string): void {
		const label = this.labels.find((item) => item.id === id);
		const deletedAt = this.deletedLabelIds[id];
		if (label) this.saving.writeLabel(this.pid, id, { kind: 'put', value: { ...label } });
		else if (deletedAt) this.saving.writeLabel(this.pid, id, { kind: 'delete', at: deletedAt });
	}

	private mayMirror(): boolean {
		// A workspace removed in another window keeps no mirror either: writing
		// one back would leave note text behind for a workspace that is gone.
		if (isProfileReleased(this.pid)) return false;
		// Another window has written newer notes than this one holds, or rewrote the
		// workspace: what this window holds is not to be written anywhere until it has read.
		return this.staleWhileHidden !== this.pid && this.rewrittenWhileHidden !== this.pid;
	}

	/**
	 * A save or a load went wrong. That of the open workspace is said where the person
	 * sees it; one left meanwhile is no trouble of the workspace on show.
	 */
	recordPersistenceError(context: string, err: unknown, pid: string): void {
		if (pid === this.pid) this.lastPersistError = `${context}: ${formatStorageError(err)}`;
		console.error(`[notes] ${context}`, err);
	}

	/** The workspace another window synced while this one was hidden and skipped re-reading. */
	private staleWhileHidden: string | null = null;
	/** The workspace another window rewrote while this one was hidden. */
	private rewrittenWhileHidden: string | null = null;

	private async notesForMemory(notes: Note[]): Promise<Note[]> {
		return Promise.all(
			notes.map(async (note) => ({
				...note,
				images: await Promise.all((note.images ?? []).map(prepareAttachmentForMemory))
			}))
		);
	}

	/**
	 * Another window rewrote the workspace this one shows: an import, or replacing
	 * the cloud copy. A rewrite takes things away as well as adding them, so nothing
	 * this window holds is merged with it: the workspace is loaded again from what
	 * landed, once this window's own saves are in. A hidden window waits until it is
	 * shown, and mirrors nothing meanwhile.
	 */
	private async showRewritten(pid: string): Promise<void> {
		if (pid !== this.pid) return;
		if (document.visibilityState === 'hidden') {
			this.rewrittenWhileHidden = pid;
			this.staleWhileHidden = pid;
			return;
		}
		this.rewrittenWhileHidden = null;
		await withWorkspaceLock(async () => {
			if (pid !== this.pid || isProfileReleased(pid)) return;
			await this.waitForPendingProfileWrites();
			await this.reloadForProfile();
		}).catch((err) =>
			this.recordPersistenceError('Could not show what another window landed', err, pid)
		);
	}

	/**
	 * Something else saved into the database of the workspace this window shows:
	 * memory takes what it brought. A sync that ran here hands over what it saved;
	 * after a save in another window the database is read. Nothing is written here.
	 * Every save merges with what is stored, so an edit made meanwhile is in the
	 * database with what was saved, whichever of the two landed first.
	 *
	 * The browser may freeze a hidden window in the middle of a read, and its open
	 * transactions then hold every other window's writes to this workspace until it
	 * thaws. A hidden window has nothing to show, so it reads once it is shown again,
	 * or when a sync of its own lands.
	 */
	private async show(
		pid: string,
		synced?: { snapshot: SyncSnapshot; decisions: AttachmentDecisions }
	): Promise<void> {
		// Noted at once, before anything is waited for: until it has read, this window
		// holds older notes than the database and must not mirror them.
		if (!synced && pid === this.pid && document.visibilityState === 'hidden') {
			this.staleWhileHidden = pid;
			return;
		}
		// Another window rewrote this workspace and this one has not loaded it again
		// yet: what it holds is from before, and nothing is merged into that. The load
		// that follows, once the window is shown, reads what this sync saved too.
		if (pid === this.pid && this.rewrittenWhileHidden === pid) return;
		// A load under way read the database before or after this was saved: either
		// way what was saved is merged into what it loaded.
		await this.boot;
		if (pid !== this.pid || !this.loaded) return;
		let saved = synced?.snapshot;
		if (!saved || this.staleWhileHidden === pid) {
			this.staleWhileHidden = null;
			try {
				// What a sync here saved is part of what the database holds.
				saved = await readWorkspace(pid);
				if (pid !== this.pid) return;
				await reminderHistoryStore.hydrate(pid);
			} catch (err) {
				this.recordPersistenceError('Could not read what another window saved', err, pid);
				if (!saved) return;
			}
		}
		const decisions: AttachmentDecisions = synced?.decisions ?? new Map();
		const lean = await this.notesForMemory(saved.notes);
		if (pid !== this.pid || !this.loaded) return;
		// Nothing is awaited from here until memory holds the result: an edit made in
		// between would be merged with neither.
		const tombstones = newestTombstones(this.deletedNoteIds, saved.tombstones);
		const labelTombstones = newestTombstones(this.deletedLabelIds, saved.labelTombstones);
		const savedById = new Map(lean.map((note) => [note.id, note]));
		// Full bytes the database holds are let go of, as after any save. Bytes of a
		// photo it does not hold yet, or holds in another version, stay in memory:
		// their own save is still under way, and may have to be tried again. One that
		// settling put in another version takes the preview made of that version.
		const withoutSavedBytes = (note: Note): Note => {
			const held = new Map(
				(savedById.get(note.id)?.images ?? []).map((image) => [image.id, image])
			);
			const images = (note.images ?? []).map((image) => {
				const kept = held.get(image.id);
				if (!kept || kept.contentHash !== image.contentHash) return image;
				return stripFullPreviewBytes(
					image.thumbUrl || !kept.thumbUrl ? image : { ...image, thumbUrl: kept.thumbUrl }
				);
			});
			return images.some((image, index) => image !== note.images?.[index])
				? { ...note, images }
				: note;
		};
		const readFailedBefore = this.deviceReadFailed;
		this.deviceReadFailed = false;
		this.notes = withoutTombstoned(mergeNoteLists(this.notes, lean), tombstones)
			.map((note) => withoutSavedBytes(withAttachmentDecisions(note, decisions)))
			.sort(byContentTime);
		const shown = new Set(this.notes.map((note) => note.id));
		for (const id of Object.keys(this.failedNoteSaves))
			if (!shown.has(id)) delete this.failedNoteSaves[id];
		this.labels = withoutTombstoned(
			mergeLabelLists(this.labels, saved.labels),
			labelTombstones
		).sort((a, b) => a.name.localeCompare(b.name));
		this.deletedNoteIds = tombstones;
		this.deletedLabelIds = labelTombstones;
		kanbanStore.applySync(saved.boards, saved.boardTombstones);
		canvasLibraryStore.applySync(saved.libraryItems, saved.libraryTombstones);
		this.saving.scheduleMirror();
		if (synced) this.lastPersistError = null;
		this.onAfterSync?.();
		// The start could not see the notes these wait for.
		if (readFailedBefore) void this.finishAbandonedAttachments();
	}

	// Seed -----------------------------------------------------------------
	private seedNotes(): Note[] {
		const now = Date.now();
		return [
			{
				id: uid(),
				title: 'Welcome to Scraps Cache 👋',
				body: 'Small note fragments, offline-first. Notes live on this device. Tap the cloud icon (Sync settings) to sync them. Try pins, archive, colours, checklists, and reminders.',
				color: 'yellow',
				pinned: true,
				archived: false,
				trashed: false,
				trashedAt: null,
				createdAt: now,
				updatedAt: now,
				reminder: null,
				labels: []
			},
			{
				id: uid(),
				title: 'Groceries',
				body: '[x] Oat milk\n[ ] Sourdough bread\n[ ] Avocados\n[ ] Dark chocolate',
				color: 'green',
				pinned: false,
				archived: false,
				trashed: false,
				trashedAt: null,
				createdAt: now - 1000,
				updatedAt: now - 1000,
				reminder: null,
				labels: []
			},
			{
				id: uid(),
				title: 'Reading list',
				body: 'Antifragile — Taleb\nThe Beginning of Infinity — Deutsch',
				color: 'blue',
				pinned: false,
				archived: false,
				trashed: false,
				trashedAt: null,
				createdAt: now - 2000,
				updatedAt: now - 2000,
				reminder: null,
				labels: []
			}
		];
	}
}

export const notesStore = new NotesStore();

// A sync or a rewrite needs the database to hold what was typed up to now.
trackLocalWrites(async () => notesStore.saving.writeTyped());
