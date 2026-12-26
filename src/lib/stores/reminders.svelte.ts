import { tickAppClock } from '#lib/appClock.svelte.js';
import { addFiredReminderKeys, claimFiredReminderKey, getFiredReminderKeys } from '#lib/db/idb.js';
import { workspaceKey } from '#lib/localMirror.js';
import {
	isReminderTime,
	reminderDueAt,
	reminderTimesBetween,
	relayReminderWakes,
	reminderWakeId,
	type ReminderWake
} from '#lib/model/index.js';
import {
	closeReminderNotifications,
	nextReminderAt,
	notificationPermission,
	reminderPreview,
	removeHiddenText,
	showReminderNotification,
	unfiredDueReminders,
	type ReminderAlert,
	type ReminderNote
} from '#lib/reminderNotify.js';
import {
	fetchReminderWakes,
	publishReminderWakes,
	registerAllReminderDevices,
	registerReminderDevice
} from '#lib/reminderWake.js';
import { readReminderHistory, type ReminderHistoryEntry } from '#lib/reminderHistory.js';
import { reminderHistoryStore, type ReminderHistoryStore } from '#lib/stores/reminderHistory.js';

const MAX_TIMER_MS = 60_000;
const FIRED_REMINDERS_MIRROR_KEY = 'scrapscache-fired-reminders-mirror';
/**
 * A reminder found this long after its time was missed here, so another device
 * may already have shown or dismissed it. It waits for this device to hear from
 * the cloud first.
 */
const ON_TIME_MS = 2 * 60_000;
/** How long a due reminder is left to the push before this window shows it itself. */
const PUSH_GRACE_MS = 15_000;
const SYNC_CHANNEL = 'scrapscache-sync-channel';

/** What reminders need from the app shell. Every workspace on the device takes part. */
export type ReminderHost = {
	/** Every workspace on this device, and whether it syncs. */
	workspaces(): { id: string; name: string; syncKey: string | null }[];
	/** Reminder fields of a workspace that is not open. */
	loadNotes(pid: string): Promise<ReminderNote[]>;
	/** False while the open workspace's notes are not all read: one missing may still be there. */
	notesRead(): boolean;
	/** Exchange a workspace’s reminder receipts once; `receiptsSettled(pid)` follows either way. */
	reconcile(pid: string): void;
	/** Open a note in its own workspace, switching to it first if need be. */
	openNote(pid: string, noteId: string): void;
	/**
	 * Open a workspace without a note, switching to it first, and pull its notes from the
	 * relay. False when it could not be opened.
	 */
	openWorkspace(pid: string): Promise<boolean>;
	/** Pull notes from the relay when `pid` is the open workspace; other workspaces sync once opened. */
	triggerSync(pid: string): void;
};

/** A reminder still to come, as the iPhone app hands it to the system to fire. */
export type UpcomingReminder = {
	workspaceId: string;
	/** Empty for a relay wake whose note has not synced here yet. */
	noteId: string;
	wakeId: string;
	at: number;
	title: string;
};

/** How far ahead `upcoming` looks; the system holds only so many, and the schedule is redone on every change. */
export const UPCOMING_HORIZON_MS = 30 * 86_400_000;
export const UPCOMING_LIMIT = 60;

/** One workspace's reminders, as this window tracks them. */
type WorkspaceReminders = {
	pid: string;
	notes: ReminderNote[];
	/** False while `notes` may lack some that are stored: one missing is not known to be gone. */
	notesRead: boolean;
	/** Shown or handled here or on another device: never shown again. */
	fired: Set<string>;
	/** Already in the synced history, so the service worker's claims need not be recorded. */
	recorded: Set<string>;
	/** Found due by this window; the scan does not look at them twice. */
	seen: Set<string>;
	/** The relay will push these to this device, so the scan gives the push time to come first. */
	armed: Set<string>;
	/** Active wakes known from the relay, including those whose notes are not synced yet. */
	remoteWakes: Map<string, ReminderWake>;
	/** Wakes of notes held here, now or before: only the notes say whether they still stand. */
	known: Set<string>;
	/** The relay has answered, so a wake it did not name is gone. */
	remoteWakesRead: boolean;
	/** When a receipt exchange last finished, whether or not it reached the cloud. */
	reconciledAt: number;
	reconcileRequested: boolean;
};

function firedReminderMirrorKey(pid: string): string {
	return workspaceKey(FIRED_REMINDERS_MIRROR_KEY, pid);
}

export function clearFiredReminderMirror(pid: string): void {
	if (typeof localStorage === 'undefined') return;
	localStorage.removeItem(firedReminderMirrorKey(pid));
}

function readFiredReminderMirror(pid: string): string[] {
	if (typeof localStorage === 'undefined') return [];
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(firedReminderMirrorKey(pid)) ?? '[]');
		return Array.isArray(stored)
			? stored.filter((item): item is string => typeof item === 'string')
			: [];
	} catch {
		return [];
	}
}

function writeFiredReminderMirror(pid: string, keys: Iterable<string>): void {
	if (typeof localStorage === 'undefined') return;
	try {
		localStorage.setItem(firedReminderMirrorKey(pid), JSON.stringify([...keys]));
	} catch {
		/* IndexedDB remains the durable fallback when localStorage is unavailable. */
	}
}

/** The note a relay wake was derived from, in whatever state it is. */
function noteForWake(notes: ReminderNote[], wakeId: string, fireAt: number): ReminderNote | null {
	return (
		notes.find(
			(note) => isReminderTime(note, fireAt) && reminderWakeId(note.id, fireAt) === wakeId
		) ?? null
	);
}

function emptyWorkspace(pid: string): WorkspaceReminders {
	return {
		pid,
		notes: [],
		notesRead: false,
		fired: new Set(),
		recorded: new Set(),
		seen: new Set(),
		armed: new Set(),
		remoteWakes: new Map(),
		known: new Set(),
		remoteWakesRead: false,
		reconciledAt: 0,
		reconcileRequested: false
	};
}

/**
 * Due reminders from every workspace on the device, open or not. Each keeps its
 * own ledger and history, so a reminder shown or dismissed anywhere is not shown
 * again, and opening one switches to its workspace.
 */
export class ReminderStore {
	alerts = $state<ReminderAlert[]>([]);
	host: ReminderHost | null = null;
	private workspaces = new Map<string, WorkspaceReminders>();
	private activePid = '';
	/** The open workspace's notes as last handed over: a load that ends later takes these. */
	private activeNotes: ReminderNote[] = [];
	private activation: Promise<void> = Promise.resolve();
	private timer: ReturnType<typeof setTimeout> | null = null;
	/** When the first reminder the last scan left to its push is due to be shown here. */
	private pushGraceEnds: number | null = null;
	private clock: ReturnType<typeof setInterval> | null = null;
	private channel: BroadcastChannel | null = null;
	private attached = false;
	private readonly history: ReminderHistoryStore;
	private readonly wakeFlights = new Map<string, Promise<void>>();
	private upcomingListener: ((upcoming: UpcomingReminder[]) => void) | null = null;

	constructor(history: ReminderHistoryStore = reminderHistoryStore) {
		this.history = history;
		history.subscribe((entries, pid) => this.learn(entries, pid));
	}

	/** Settles once the open workspace's ledger is loaded. */
	whenReady(): Promise<void> {
		return this.activation;
	}

	/** The window moved to `pid`; every other workspace keeps being watched. */
	activateProfile(pid: string, notes: ReminderNote[]): Promise<void> {
		this.activePid = pid;
		this.activeNotes = notes;
		this.activation = (async () => {
			const loaded = await this.loadWorkspace(pid, notes);
			if (pid !== this.activePid) return;
			loaded.notesRead = !!this.host?.notesRead();
			this.workspaces.set(pid, loaded);
			void removeHiddenText(pid, loaded.notes);
			this.scan();
			this.arm();
			void this.refreshOthers();
			if (this.linked(pid)) {
				void this.syncRemoteWakes(pid);
			}
		})();
		return this.activation;
	}

	/** A receipt exchange finished, whether or not it reached the cloud. */
	receiptsSettled(pid: string): void {
		const workspace = this.workspaces.get(pid);
		if (!workspace) return;
		workspace.reconciledAt = Date.now();
		workspace.reconcileRequested = false;
		this.scan();
		this.arm();
	}

	attach(host: ReminderHost): () => void {
		this.host = host;
		if (this.attached) return () => this.detach();
		this.attached = true;
		tickAppClock();
		void this.syncAllRemoteWakes();
		this.clock = setInterval(() => {
			tickAppClock();
			this.scan();
			this.arm();
		}, 60_000);
		const onWake = () => {
			if (document.visibilityState === 'hidden') return;
			void this.refreshAll().then(() => {
				tickAppClock();
				void this.syncAllRemoteWakes();
				this.scan();
				this.arm();
				void registerAllReminderDevices();
			});
		};
		document.addEventListener('visibilitychange', onWake);
		window.addEventListener('focus', onWake);
		this.listenForNotificationClicks();
		// Another window syncing a workspace changes its notes and history here too.
		this.channel = new BroadcastChannel(SYNC_CHANNEL);
		this.channel.onmessage = (event) => {
			// A hidden window re-reads nothing here: the browser may freeze it in the
			// middle of the read and hold other windows' writes until it thaws. It
			// refreshes every workspace when shown again, and checks a reminder
			// against storage before notifying.
			if (document.visibilityState === 'hidden') return;
			const { type, pid } = (event.data ?? {}) as { type?: string; pid?: unknown };
			// A save there is not on the relay yet: its wakes are as they were.
			if (typeof pid === 'string' && pid !== this.activePid)
				void this.refreshWorkspace(pid, type !== 'saved');
		};
		void this.refreshOthers();
		void registerAllReminderDevices();
		return () => {
			document.removeEventListener('visibilitychange', onWake);
			window.removeEventListener('focus', onWake);
			this.detach();
		};
	}

	/** The notes of `pid` changed; it is the open workspace, or the window is still moving to it. */
	sync(pid: string, notes: ReminderNote[]): void {
		if (pid !== this.activePid) return;
		this.activeNotes = notes;
		const workspace = this.workspaces.get(pid);
		if (!workspace) return;
		workspace.notesRead = !!this.host?.notesRead();
		this.setNotes(workspace, notes);
		void removeHiddenText(pid, notes);
		this.scan();
		this.arm();
	}

	/** Fetch the relay's wakes for one linked workspace; callers during a fetch join it. */
	syncRemoteWakes(pid: string): Promise<void> {
		const inFlight = this.wakeFlights.get(pid);
		if (inFlight) return inFlight;
		const flight = this.fetchRemoteWakes(pid).finally(() => this.wakeFlights.delete(pid));
		this.wakeFlights.set(pid, flight);
		return flight;
	}

	private async fetchRemoteWakes(pid: string): Promise<void> {
		const syncKey = this.host?.workspaces().find((workspace) => workspace.id === pid)?.syncKey;
		if (!syncKey) return;
		const remote = await fetchReminderWakes({ id: pid, syncKey });
		const workspace = this.workspaces.get(pid);
		if (!remote || !workspace) return;
		workspace.remoteWakes = new Map(remote.wakes.map((wake) => [wake.id, wake]));
		workspace.remoteWakesRead = true;
		this.scan();
		this.arm();
	}

	/** Fetch remote wakes for all linked workspaces on this device. */
	async syncAllRemoteWakes(): Promise<void> {
		const linked = this.host?.workspaces().filter((workspace) => workspace.syncKey) ?? [];
		await Promise.all(linked.map((workspace) => this.syncRemoteWakes(workspace.id)));
	}

	/** Hand the relay the wakes of a workspace, from the notes its last sync committed. */
	publish(pid: string, notes: ReminderNote[]): void {
		void Promise.all([publishReminderWakes(pid, notes), registerReminderDevice(pid)])
			.then(([wakes, registered]) => {
				const workspace = this.workspaces.get(pid);
				if (!workspace) return;
				if (wakes && registered) {
					workspace.armed = new Set(wakes.map((wake) => wake.id));
					return;
				}
				this.resetArmed(workspace);
			})
			.catch(() => {
				const workspace = this.workspaces.get(pid);
				if (workspace) this.resetArmed(workspace);
			});
	}

	dismiss(wakeId: string): void {
		const alert = this.alerts.find((item) => item.wakeId === wakeId);
		if (alert) this.acknowledge(alert);
		this.alerts = this.alerts.filter((item) => item.wakeId !== wakeId);
	}

	open(wakeId: string): void {
		const alert = this.alerts.find((item) => item.wakeId === wakeId);
		this.dismiss(wakeId);
		if (alert) this.openTarget(alert.workspaceId, alert.noteId);
	}

	/**
	 * Every workspace's reminders still to come, soonest first: each time a
	 * repeat comes within the horizon, and relay wakes for notes not synced here.
	 * What was shown or handled already is left out.
	 */
	upcoming(now = Date.now(), until = now + UPCOMING_HORIZON_MS): UpcomingReminder[] {
		const list: UpcomingReminder[] = [];
		for (const workspace of this.workspaces.values()) {
			const done = (wakeId: string) => workspace.fired.has(wakeId) || workspace.seen.has(wakeId);
			for (const note of workspace.notes) {
				if (note.archived || note.trashed) continue;
				for (const at of reminderTimesBetween(note, now, until, UPCOMING_LIMIT)) {
					const wakeId = reminderWakeId(note.id, at);
					if (done(wakeId)) continue;
					list.push({
						workspaceId: workspace.pid,
						noteId: note.id,
						wakeId,
						at,
						title: reminderPreview(note)
					});
				}
			}
			for (const wake of workspace.remoteWakes.values()) {
				if (wake.fireAt < now || wake.fireAt > until || done(wake.id)) continue;
				if (workspace.known.has(wake.id)) continue;
				if (noteForWake(workspace.notes, wake.id, wake.fireAt)) continue;
				const name = this.host?.workspaces().find((item) => item.id === workspace.pid)?.name;
				list.push({
					workspaceId: workspace.pid,
					noteId: '',
					wakeId: wake.id,
					at: wake.fireAt,
					title: name ? `Reminder (${name})` : 'Reminder'
				});
			}
		}
		return list.sort((a, b) => a.at - b.at).slice(0, UPCOMING_LIMIT);
	}

	/**
	 * Whether a reminder the system still holds must not come as it is: moved, taken off,
	 * answered, its note or workspace gone, or named by text hidden since. `upcoming` cannot
	 * tell, as it leaves out what is not read yet and what is too far ahead: only what is
	 * known counts here. A name that is merely old still comes.
	 */
	outdated(
		held: Pick<ReminderAlert, 'workspaceId' | 'wakeId' | 'noteId' | 'reminder'>,
		title: string
	): boolean {
		const known = this.host?.workspaces().map((workspace) => workspace.id) ?? [];
		// Without the open workspace in it, the list itself is not read yet.
		if (!known.includes(this.activePid)) return false;
		if (!known.includes(held.workspaceId)) return true;
		const workspace = this.workspaces.get(held.workspaceId);
		if (!workspace) return false;
		if (workspace.fired.has(held.wakeId)) return true;
		if (!held.noteId) {
			// Scheduled before its note synced: it says nothing of the note.
			const note = noteForWake(workspace.notes, held.wakeId, held.reminder);
			if (note) return note.archived || note.trashed;
			return workspace.remoteWakesRead && !workspace.remoteWakes.has(held.wakeId);
		}
		const note = workspace.notes.find((item) => item.id === held.noteId);
		if (!note) return workspace.notesRead;
		if (note.archived || note.trashed || !isReminderTime(note, held.reminder)) return true;
		return !!note.secret && title !== reminderPreview(note);
	}

	/** Hear the upcoming list now and whenever the timer is set again. */
	watchUpcoming(listener: (upcoming: UpcomingReminder[]) => void): () => void {
		this.upcomingListener = listener;
		listener(this.upcoming());
		return () => {
			if (this.upcomingListener === listener) this.upcomingListener = null;
		};
	}

	/** The system showed a reminder and it was tapped. */
	openFromSystem(
		alert: Pick<ReminderAlert, 'workspaceId' | 'wakeId' | 'noteId' | 'reminder'>
	): void {
		if (alert.noteId) this.openFromNotification(alert);
		else void this.host?.openWorkspace(alert.workspaceId);
	}

	/** An alert opens its note, or just its workspace while the note has yet to sync. */
	private openTarget(workspaceId: string, noteId: string): void {
		if (noteId) this.host?.openNote(workspaceId, noteId);
		else void this.host?.openWorkspace(workspaceId);
	}

	/** The push is not coming: the scan no longer waits for it. */
	private resetArmed(workspace: WorkspaceReminders): void {
		workspace.armed = new Set();
		this.scan();
	}

	private setNotes(workspace: WorkspaceReminders, notes: ReminderNote[]): void {
		workspace.notes = notes;
		const current = new Set(relayReminderWakes(notes, Date.now()).map((wake) => wake.id));
		for (const wakeId of current) workspace.known.add(wakeId);
		for (const wakeId of workspace.remoteWakes.keys()) current.add(wakeId);
		workspace.seen = new Set([...workspace.seen].filter((id) => current.has(id)));
		workspace.armed = new Set([...workspace.armed].filter((id) => current.has(id)));
		const kept: ReminderAlert[] = [];
		for (const alert of this.alerts) {
			if (alert.workspaceId !== workspace.pid) {
				kept.push(alert);
			} else if (!alert.noteId) {
				// Shown before its note synced: it waits for the note, and the user dismisses it.
				const note = noteForWake(notes, alert.wakeId, alert.reminder);
				if (!note) kept.push(alert);
				else if (!note.archived && !note.trashed) {
					kept.push({ ...alert, noteId: note.id, title: reminderPreview(note) });
				}
			} else {
				const note = notes.find((item) => item.id === alert.noteId);
				if (note && isReminderTime(note, alert.reminder) && !note.archived && !note.trashed) {
					// Only a hidden preview renames it: a window shown again hands over its older
					// copy first, and that one must not bring the text back.
					const title = note.secret ? reminderPreview(note) : alert.title;
					kept.push(title === alert.title ? alert : { ...alert, title });
				}
			}
		}
		if (kept.length !== this.alerts.length || kept.some((alert, i) => alert !== this.alerts[i])) {
			this.alerts = kept;
		}
	}

	/** Read a workspace's ledger and history before any of its reminders are scanned. */
	private async loadWorkspace(pid: string, notes: ReminderNote[]): Promise<WorkspaceReminders> {
		let claimed: string[] = [];
		let recordedIds: string[] = [];
		try {
			claimed = await getFiredReminderKeys(pid);
			recordedIds =
				this.history.activePid === pid
					? this.history.ids()
					: (await readReminderHistory(pid)).map((entry) => entry.id);
		} catch {
			/* IndexedDB may be unavailable in private browsing or tests. */
		}
		// A new object: a load that loses a race with a switch must not touch the live one.
		// Copied after the reads, so it has what was learned, armed or shown during them.
		const previous = this.workspaces.get(pid) ?? emptyWorkspace(pid);
		const workspace: WorkspaceReminders = {
			...previous,
			seen: new Set(previous.seen),
			armed: new Set(previous.armed),
			remoteWakes: new Map(previous.remoteWakes),
			known: new Set(previous.known),
			fired: new Set([
				...previous.fired,
				...readFiredReminderMirror(pid),
				...claimed,
				...recordedIds
			]),
			recorded: new Set([...previous.recorded, ...recordedIds])
		};
		writeFiredReminderMirror(pid, workspace.fired);
		// The open workspace's notes may have changed during the reads above.
		this.setNotes(workspace, pid === this.activePid ? this.activeNotes : notes);
		this.backfillHistory(workspace);
		return workspace;
	}

	/** Load a workspace that is not open, from its own database. */
	private async refreshWorkspace(pid: string, askRelay = true): Promise<void> {
		const host = this.host;
		if (!host || pid === this.activePid) return;
		if (!host.workspaces().some((workspace) => workspace.id === pid)) return;
		const notes = await host.loadNotes(pid).catch(() => null);
		if (!notes || pid === this.activePid) return;
		const loaded = await this.loadWorkspace(pid, notes);
		if (pid === this.activePid) return;
		loaded.notesRead = true;
		this.workspaces.set(pid, loaded);
		void removeHiddenText(pid, loaded.notes);
		this.scan();
		this.arm();
		if (askRelay && this.linked(pid)) {
			void this.syncRemoteWakes(pid);
		}
	}

	private async refreshOthers(): Promise<void> {
		const known = new Set(this.host?.workspaces().map((workspace) => workspace.id) ?? []);
		for (const pid of this.workspaces.keys()) {
			if (!known.has(pid) && pid !== this.activePid) this.forget(pid);
		}
		await Promise.all(
			[...known].filter((pid) => pid !== this.activePid).map((pid) => this.refreshWorkspace(pid))
		);
	}

	private async refreshAll(): Promise<void> {
		const active = this.workspaces.get(this.activePid);
		// These notes may be older than what another window saved, and its notifications
		// newer: they rename none.
		if (active) this.workspaces.set(active.pid, await this.loadWorkspace(active.pid, active.notes));
		await this.refreshOthers();
	}

	/** A workspace left this device: nothing of it is shown any more. */
	private forget(pid: string): void {
		this.workspaces.delete(pid);
		const kept = this.alerts.filter((alert) => alert.workspaceId !== pid);
		if (kept.length !== this.alerts.length) this.alerts = kept;
	}

	/** The user answered a reminder, so no device needs to show it again. */
	private acknowledge(
		alert: Pick<ReminderAlert, 'workspaceId' | 'wakeId' | 'noteId' | 'reminder'>
	): void {
		void this.claimFired(alert);
		this.history.recordDismissed(
			alert.workspaceId,
			{ id: alert.wakeId, noteId: alert.noteId, firedAt: alert.reminder },
			Date.now()
		);
	}

	/** Reminders recorded for a workspace: none of them is shown again here. */
	private learn(entries: ReminderHistoryEntry[], pid: string): void {
		const workspace = this.workspaces.get(pid);
		if (workspace) {
			for (const entry of entries) {
				workspace.fired.add(entry.id);
				workspace.recorded.add(entry.id);
			}
			writeFiredReminderMirror(pid, workspace.fired);
		}
		// The service worker reads the ledger when a push arrives with the app closed.
		void addFiredReminderKeys(
			pid,
			entries.map((entry) => entry.id)
		).catch(() => undefined);
		const dismissed = new Set(
			entries.filter((entry) => entry.dismissedAt !== undefined).map((entry) => entry.id)
		);
		if (!dismissed.size) return;
		const kept = this.alerts.filter(
			(alert) => alert.workspaceId !== pid || !dismissed.has(alert.wakeId)
		);
		if (kept.length !== this.alerts.length) this.alerts = kept;
		void closeReminderNotifications(dismissed);
	}

	/**
	 * The service worker claims reminders it shows while the app is closed. Once
	 * the app knows which note each belongs to, it records them so they sync.
	 */
	private backfillHistory(workspace: WorkspaceReminders): void {
		const now = Date.now();
		const fired: ReminderHistoryEntry[] = [];
		for (const note of workspace.notes) {
			const at = reminderDueAt(note, now);
			if (at == null) continue;
			const id = reminderWakeId(note.id, at);
			if (!workspace.fired.has(id) || workspace.recorded.has(id)) continue;
			fired.push({ id, noteId: note.id, firedAt: at });
		}
		if (fired.length) this.history.recordFired(workspace.pid, fired);
	}

	private async addFallbackAlert(found: ReminderAlert): Promise<void> {
		const alert = await this.current(found);
		if (!alert || this.handled(alert)) return;
		this.showInApp(alert);
		await this.claimFired(alert);
	}

	/** Shown or dismissed elsewhere while this window was deciding. */
	private handled(alert: Pick<ReminderAlert, 'workspaceId' | 'wakeId'>): boolean {
		return this.workspaces.get(alert.workspaceId)?.fired.has(alert.wakeId) ?? false;
	}

	private showInApp(alert: ReminderAlert): void {
		if (this.alerts.some((item) => item.wakeId === alert.wakeId)) return;
		// A repeat left standing from an earlier time gives way to this one.
		const others = this.alerts.filter(
			(item) =>
				!alert.noteId || item.noteId !== alert.noteId || item.workspaceId !== alert.workspaceId
		);
		this.alerts = [...others, alert];
	}

	private scan(): void {
		const now = Date.now();
		this.pushGraceEnds = null;
		for (const workspace of this.workspaces.values()) this.scanWorkspace(workspace, now);
	}

	private scanWorkspace(workspace: WorkspaceReminders, now: number): void {
		const due = unfiredDueReminders(workspace.notes, [...workspace.fired, ...workspace.seen], now);
		let waiting = false;
		for (const { note, at: reminder, wakeId } of due) {
			if (this.awaitsCloud(workspace, reminder, now)) {
				waiting = true;
				continue;
			}
			if (this.leftToPush(workspace, wakeId, reminder, now)) continue;
			workspace.seen.add(wakeId);
			const alert: ReminderAlert = {
				workspaceId: workspace.pid,
				wakeId,
				noteId: note.id,
				reminder,
				title: reminderPreview(note)
			};
			if (notificationPermission() !== 'granted') {
				void this.addFallbackAlert(alert);
				continue;
			}
			void this.showSystemNotification(alert);
		}
		// Remote wakes for notes that have not synced to this device yet
		for (const wake of workspace.remoteWakes.values()) {
			if (wake.fireAt > now) continue;
			if (workspace.fired.has(wake.id) || workspace.seen.has(wake.id)) continue;
			// A note held here, even archived or trashed, owns its wake: the scan above decides.
			if (workspace.known.has(wake.id)) continue;
			if (noteForWake(workspace.notes, wake.id, wake.fireAt)) continue;
			if (this.leftToPush(workspace, wake.id, wake.fireAt, now)) continue;
			workspace.seen.add(wake.id);
			const name = this.host?.workspaces().find((item) => item.id === workspace.pid)?.name;
			const alert: ReminderAlert = {
				workspaceId: workspace.pid,
				wakeId: wake.id,
				noteId: '',
				reminder: wake.fireAt,
				title: name ? `Reminder (${name})` : 'Reminder'
			};
			if (notificationPermission() !== 'granted') {
				void this.addFallbackAlert(alert);
			} else {
				void this.showSystemNotification(alert);
			}
			this.host?.triggerSync(workspace.pid);
		}
		if (waiting && !workspace.reconcileRequested && this.host) {
			workspace.reconcileRequested = true;
			this.host.reconcile(workspace.pid);
		}
	}

	private linked(pid: string): boolean {
		return !!this.host?.workspaces().some((workspace) => workspace.id === pid && workspace.syncKey);
	}

	/** A push that is late, or cannot come at all, must not leave the reminder unseen. */
	private leftToPush(
		workspace: WorkspaceReminders,
		wakeId: string,
		at: number,
		now: number
	): boolean {
		const ends = at + PUSH_GRACE_MS;
		if (!workspace.armed.has(wakeId) || navigator.onLine === false || now >= ends) return false;
		this.pushGraceEnds = Math.min(this.pushGraceEnds ?? ends, ends);
		return true;
	}

	private awaitsCloud(workspace: WorkspaceReminders, reminder: number, now: number): boolean {
		return (
			reminder < now - ON_TIME_MS && workspace.reconciledAt < reminder && this.linked(workspace.pid)
		);
	}

	/**
	 * The reminder is claimed, for every window and device, only once it is on
	 * screen here: a claim without a display would silence it everywhere.
	 */
	private async showSystemNotification(found: ReminderAlert): Promise<void> {
		const held = () =>
			this.workspaces.get(found.workspaceId)?.notes.find((note) => note.id === found.noteId);
		const wasSecret = held()?.secret;
		// A push or another window may have shown it, which only storage tells.
		const fired = await getFiredReminderKeys(found.workspaceId).catch((): string[] => []);
		if (fired.includes(found.wakeId)) {
			this.workspaces.get(found.workspaceId)?.fired.add(found.wakeId);
			return;
		}
		const alert = await this.current(found);
		if (!alert || this.handled(alert)) return;
		const shown = await showReminderNotification(alert, () => this.openFromNotification(alert));
		// Hidden while the browser was being asked, the note was not up yet to be renamed.
		// One hidden before that is named right already, maybe by newer notes than these.
		const note = held();
		if (shown && note && !wasSecret) void removeHiddenText(alert.workspaceId, [note]);
		if (this.handled(alert)) return;
		if (!shown) this.showInApp(alert);
		await this.claimFired(alert);
	}

	/**
	 * The alert as it may be shown now, or null when it is no longer due. A hidden
	 * window skips re-reading notes another window saved, so the reminder it holds may
	 * since have moved or gone, or its note been hidden. Storage decides before it notifies.
	 */
	private async current(alert: ReminderAlert): Promise<ReminderAlert | null> {
		if (!alert.noteId || document.visibilityState !== 'hidden' || !this.host) return alert;
		const notes = await this.host.loadNotes(alert.workspaceId).catch(() => null);
		const held = this.workspaces
			.get(alert.workspaceId)
			?.notes.find((note) => note.id === alert.noteId);
		// Unread, storage may hold the note as hidden: it is named without its text.
		if (!notes)
			return { ...alert, title: held ? reminderPreview({ ...held, secret: true }) : 'Reminder' };
		const due = unfiredDueReminders(
			notes.filter((note) => note.id === alert.noteId),
			[],
			Date.now()
		).find((item) => item.wakeId === alert.wakeId);
		if (!due) return null;
		// Hidden here a moment ago, the note may not be saved yet.
		const secret = due.note.secret || held?.secret;
		return { ...alert, title: reminderPreview({ ...due.note, secret }) };
	}

	private openFromNotification(
		alert: Pick<ReminderAlert, 'workspaceId' | 'wakeId' | 'noteId' | 'reminder'>
	): void {
		this.acknowledge(alert);
		this.alerts = this.alerts.filter((item) => item.wakeId !== alert.wakeId);
		this.openTarget(alert.workspaceId, alert.noteId);
	}

	private arm(): void {
		if (this.timer != null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		const now = Date.now();
		this.upcomingListener?.(this.upcoming(now));
		let next = this.pushGraceEnds;
		for (const workspace of this.workspaces.values()) {
			const at = nextReminderAt(workspace.notes, now);
			if (at != null && (next == null || at < next)) next = at;
			for (const wake of workspace.remoteWakes.values()) {
				if (wake.fireAt > now && !workspace.fired.has(wake.id)) {
					if (next == null || wake.fireAt < next) next = wake.fireAt;
				}
			}
		}
		if (next == null) return;
		const delay = Math.min(Math.max(next - now, 0), MAX_TIMER_MS);
		this.timer = setTimeout(() => {
			this.timer = null;
			tickAppClock();
			this.scan();
			this.arm();
		}, delay);
	}

	private async claimFired(
		alert: Pick<ReminderAlert, 'workspaceId' | 'wakeId' | 'noteId' | 'reminder'>
	): Promise<boolean> {
		const pid = alert.workspaceId;
		const workspace = this.workspaces.get(pid);
		if (workspace?.fired.has(alert.wakeId)) return false;
		if (workspace) {
			workspace.fired.add(alert.wakeId);
			writeFiredReminderMirror(pid, workspace.fired);
		}
		let claimed = true;
		try {
			claimed = await claimFiredReminderKey(pid, alert.wakeId);
		} catch {
			// Keep once-per-session behavior when IndexedDB is unavailable.
		}
		// If noteId is known, record in history. If the note hasn't synced yet,
		// backfillHistory will record it once the note arrives.
		if (alert.noteId) {
			this.history.recordFired(pid, [
				{ id: alert.wakeId, noteId: alert.noteId, firedAt: alert.reminder }
			]);
		}
		return claimed;
	}

	private onSwMessage = (event: MessageEvent) => {
		const data = event.data as {
			type?: string;
			noteId?: unknown;
			wakeId?: unknown;
			workspaceId?: unknown;
			reminder?: unknown;
		} | null;
		if (!data || typeof data.type !== 'string') return;
		const workspaceId = typeof data.workspaceId === 'string' ? data.workspaceId : this.activePid;
		if (data.type === 'reminder-wake') {
			void this.syncRemoteWakes(workspaceId);
			return;
		}
		if (data.type !== 'open-note') return;
		if (typeof data.noteId === 'string' && data.noteId) {
			if (typeof data.wakeId === 'string' && typeof data.reminder === 'number')
				this.openFromNotification({
					workspaceId,
					wakeId: data.wakeId,
					noteId: data.noteId,
					reminder: data.reminder
				});
			else this.openTarget(workspaceId, data.noteId);
		} else {
			if (typeof data.wakeId === 'string') {
				this.alerts = this.alerts.filter((item) => item.wakeId !== data.wakeId);
			}
			void this.host?.openWorkspace(workspaceId);
		}
	};

	private listenForNotificationClicks(): void {
		if (!('serviceWorker' in navigator)) return;
		navigator.serviceWorker.addEventListener('message', this.onSwMessage);
	}

	private detach(): void {
		this.attached = false;
		this.host = null;
		if ('serviceWorker' in navigator) {
			navigator.serviceWorker.removeEventListener('message', this.onSwMessage);
		}
		this.channel?.close();
		this.channel = null;
		if (this.timer != null) clearTimeout(this.timer);
		if (this.clock != null) clearInterval(this.clock);
		this.timer = null;
		this.clock = null;
	}
}

export const reminderStore = new ReminderStore();
