// The "Take a note…" bar at the top of a feed. The views it is on leave the note
// it is writing out of the feed until it is put away, so what is typed does not
// also grow as a card underneath.
import type { NoteImage } from '#lib/types.js';

export type ComposerSeed = {
	title?: string;
	body?: string;
	/** Start as a checklist. */
	checklist?: boolean;
	/** Open straight into attaching a photo or drawing. */
	attach?: 'photo' | 'drawing';
	/** Files to attach, from a paste or a drop. */
	files?: File[];
	/** Embedded photos carried over from a copied note paste. */
	images?: NoteImage[];
};

export type HandOffCaret =
	| { field: 'title'; start: number; end: number }
	| { field: 'body'; line: number; offset: number }
	| { field: 'body'; line: null; offset: null };

/** The draft's id outlives the window: a killed app finds it here at the next load. */
const DRAFT_KEY = 'scrapscache-composer-draft';
const DRAFT_LOCK_PREFIX = 'scrapscache-composer-draft:';

class ComposerStore {
	#draftId = $state<string | null>(null);
	private host: ((seed?: ComposerSeed) => void) | null = null;
	private finisher: (() => Promise<void>) | null = null;
	private releaseDraftLock: (() => void) | null = null;
	private handOffCaret: HandOffCaret | null = null;
	private seededReminders = new Map<string, number>();

	/**
	 * The bar is open. Where a feed shows no bar while it is closed (beside iPhone
	 * Duo's column), an open one stays until it is put away: taking it down would
	 * drop the files it is still bringing in.
	 */
	writing = $state(false);

	/** The note the bar is writing, while it is open. */
	get draftId(): string | null {
		return this.#draftId;
	}

	set draftId(id: string | null) {
		const previous = this.#draftId;
		if (previous === id) return;
		this.#draftId = id;
		this.releaseLock();
		if (previous) this.seededReminders.delete(previous);
		if (id) this.acquireLock(id);
		try {
			if (id) localStorage.setItem(DRAFT_KEY, id);
			else if (localStorage.getItem(DRAFT_KEY) === previous) {
				localStorage.removeItem(DRAFT_KEY);
			}
		} catch {
			// No storage: the draft is only as safe as the window.
		}
	}

	private acquireLock(id: string): void {
		const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
		if (!locks?.request) return;
		let release: (() => void) | null = null;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		this.releaseDraftLock = () => {
			release?.();
			release = null;
		};
		void locks.request(`${DRAFT_LOCK_PREFIX}${id}`, () => held).catch(() => undefined);
	}

	private releaseLock(): void {
		const release = this.releaseDraftLock;
		this.releaseDraftLock = null;
		release?.();
	}

	/**
	 * True while this window or another live window on the same origin still holds
	 * the Web Lock for `id`, preventing a second window from deleting an active blank draft.
	 */
	async isDraftLive(id: string): Promise<boolean> {
		if (id === this.#draftId) return true;
		const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
		if (!locks?.request) return false;
		try {
			return await locks.request(
				`${DRAFT_LOCK_PREFIX}${id}`,
				{ ifAvailable: true },
				(lock) => !lock
			);
		} catch {
			return false;
		}
	}

	/** Record a view-default reminder timestamp so an untouched draft is still discarded. */
	markSeededReminder(id: string, at: number): void {
		this.seededReminders.set(id, at);
	}

	seededReminderFor(id: string): number | null {
		return this.seededReminders.get(id) ?? null;
	}

	clearSeededReminder(id: string): void {
		this.seededReminders.delete(id);
	}

	setHandOffCaret(caret: HandOffCaret | null): void {
		this.handOffCaret = caret;
	}

	takeHandOffCaret(): HandOffCaret | null {
		const next = this.handOffCaret;
		this.handOffCaret = null;
		return next;
	}

	/**
	 * The draft a window was writing when it went away without putting the bar
	 * away (the app killed, the tab closed): a note the label picker or a colour
	 * made before anything was typed. The notes store drops it at load if it is
	 * still empty, and keeps it if something was written after all.
	 */
	abandonedDraft(): string | null {
		try {
			const id = localStorage.getItem(DRAFT_KEY);
			return id && id !== this.#draftId ? id : null;
		} catch {
			return null;
		}
	}

	/** The abandoned draft has been dealt with; another workspace's load need not look. */
	forgetAbandonedDraft(id: string): void {
		try {
			if (localStorage.getItem(DRAFT_KEY) === id) localStorage.removeItem(DRAFT_KEY);
		} catch {
			// Nothing stored, nothing to forget.
		}
	}

	/** A mounted bar offers itself; the handle given back takes the offer away. */
	attach(host: (seed?: ComposerSeed) => void, finisher?: () => Promise<void>): () => void {
		this.host = host;
		this.finisher = finisher ?? null;
		return () => {
			if (this.host === host) {
				this.host = null;
				this.finisher = null;
			}
		};
	}

	/** Open the bar with what was given; false when no view has one. */
	open(seed?: ComposerSeed): boolean {
		if (!this.host) return false;
		this.host(seed);
		return true;
	}

	/** Finish and close the open bar, waiting for any pending attachment imports. */
	finish(): Promise<void> {
		return this.finisher ? this.finisher() : Promise.resolve();
	}
}

export const composerStore = new ComposerStore();
