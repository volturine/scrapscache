/**
 * What covers the page (an open note, the search palette, the Labels screen, a menu,
 * a dialog, a canvas) and how that sits in the browser history. Each open layer has
 * one entry of its own over the page's, so Back closes the topmost layer and never
 * the page under it. A layer closed any other way has its entry taken away, so no
 * Back is left that does nothing.
 */
import { onDestroy, tick, untrack } from 'svelte';

export type LayerName = 'note' | 'labels' | 'palette' | 'composer' | 'menu' | 'dialog';

export interface BackLayer {
	name: LayerName;
	/**
	 * Close as Back would. A layer still open afterwards keeps its entry; 'kept' says that
	 * the person was asked and chose so.
	 */
	close: () => void | 'kept';
}

/** The browser's side of it; the app layout provides it (see `attach`). */
export interface LayerHistory {
	/** The layers the current entry was made for, lowest first; none on the page itself. */
	here(): readonly LayerName[];
	/** The address as it stands, and as it should be with `layers` open. */
	address(): string;
	addressWith(layers: readonly LayerName[]): string;
	/** Push an entry for `layers`, or make the current one theirs. */
	write(how: 'push' | 'replace', address: string, layers: readonly LayerName[]): Promise<void>;
	back(entries: number): void;
	/** Settles once no navigation is under way, and `here` tells the entry we are on. */
	idle(): Promise<void>;
}

const UNDER_NOTE: ReadonlySet<LayerName> = new Set(['labels', 'composer', 'note']);

export const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** How long a Back of ours may take to land; what waits on it goes on without it then. */
const LAND_MS = 1000;

/** How long a page may take to be replaced by the one it left for; past that, it stayed. */
const UNLOAD_MS = 30_000;

export class BackLayers {
	#layers: BackLayer[] = [];
	#history: LayerHistory | null = null;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#running: Promise<void> | null = null;
	#landed: (() => void) | null = null;
	#popped = false;
	/** How many layers the entry we were last on was made for. */
	#entries = 0;
	#holds = 0;
	#leaving = false;
	/** Pages being gone to: on the way there no layer has an entry, open or not. */
	#bare = 0;
	#going = 0;
	#unloading: ReturnType<typeof setTimeout> | undefined;

	/** The layer in front of everything else. */
	get top(): BackLayer | undefined {
		return this.#layers.at(-1);
	}

	isOpen(name: LayerName): boolean {
		return this.#layers.some((layer) => layer.name === name);
	}

	/** Whether the entry we are on belongs to a layer, so a page gone to now would leave it behind. */
	get covering(): boolean {
		return this.#holds === 0 && this.#going === 0 && (this.#history?.here().length ?? 0) > 0;
	}

	/**
	 * On while the entry of a closed layer is taken away. The page it lands on is the one
	 * already on screen, or one on its way out: the next view may be showing by then.
	 */
	get leaving(): boolean {
		return this.#leaving;
	}

	open(layer: BackLayer): () => void {
		this.#layers.push(layer);
		this.changed();
		return () => {
			this.#layers = this.#layers.filter((open) => open !== layer);
			this.changed();
		};
	}

	attach(history: LayerHistory): () => void {
		this.#history = history;
		// A reload keeps the entry of a layer that did not come back with it.
		this.changed();
		return () => {
			clearTimeout(this.#timer);
			this.#timer = undefined;
			this.#stays();
			this.#history = null;
		};
	}

	/**
	 * Bring the history in line, once the change at hand is complete: a menu that opens
	 * a dialog, or a palette that opens a note, hands its entry over that way.
	 */
	changed(): void {
		if (!this.#history) return;
		this.#timer ??= setTimeout(() => void this.#sync(), 0);
	}

	/**
	 * A reload or another address is on its way. A Back of ours would stop it, in
	 * Chromium at least, so the entries of closed layers are left where they are.
	 */
	unloading(): void {
		clearTimeout(this.#unloading);
		// Nothing tells a load that was given up, or was a download, from a slow one.
		this.#unloading = setTimeout(() => this.stayed(), UNLOAD_MS);
	}

	/** The page was not replaced after all, or came back just as it was left. */
	stayed(): void {
		this.#stays();
		this.changed();
	}

	#stays(): void {
		clearTimeout(this.#unloading);
		this.#unloading = undefined;
	}

	/** The browser moved to another entry. True when that was an entry being taken away. */
	popped(): boolean {
		this.#stays();
		if (this.#landed) {
			this.#landed();
			return true;
		}
		this.#popped = true;
		this.changed();
		return false;
	}

	/** Leave the history alone until released: the address is being read or rewritten. */
	hold(): () => void {
		this.#holds += 1;
		return () => {
			this.#holds -= 1;
			this.changed();
		};
	}

	/**
	 * Close, as Back would, what would cover a note opened now: all but the Labels screen,
	 * which a note opens over, and an open note or composer, which its owner saves and
	 * closes. When something stays open: 'kept' if the person chose so, 'blocked' if not.
	 */
	async clearForNote(): Promise<'clear' | 'kept' | 'blocked'> {
		const covering = this.#layers.findIndex((layer) => !UNDER_NOTE.has(layer.name));
		if (covering === -1) return 'clear';
		const kept = await this.#dismissAbove(covering);
		if (this.#layers.length <= covering) return 'clear';
		return kept ? 'kept' : 'blocked';
	}

	/** Settles when the entries of closed layers are gone, so a page can be gone to. */
	async settled(): Promise<void> {
		await tick();
		await this.#sync();
	}

	/**
	 * Go to a page from the page itself: Back would stop at the entry of a layer on the
	 * way. A layer that stays open, as the Labels screen may, gets an entry over the new page.
	 */
	async toPage(go: () => Promise<void>): Promise<void> {
		this.#bare += 1;
		try {
			if (this.covering) {
				// Another page picked here ends the wait for the load that was under way.
				this.#stays();
				await this.settled();
			}
			this.#going += 1;
			await go().finally(() => (this.#going -= 1));
		} finally {
			this.#bare -= 1;
			this.changed();
		}
	}

	#sync(): Promise<void> {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		this.#running ??= this.#run().finally(() => (this.#running = null));
		return this.#running;
	}

	async #run(): Promise<void> {
		let written = '';
		for (;;) {
			const history = this.#history;
			if (!history || this.#holds > 0) return;
			await history.idle();
			const here = history.here();
			if (this.#popped) {
				this.#popped = false;
				// Each entry gone back past closes one layer, also when the top one has just
				// opened and has no entry yet. From the page itself, nothing stays open.
				const passed = this.#entries - here.length;
				this.#entries = here.length;
				await this.#dismissAbove(passed > 0 ? this.#layers.length - passed : here.length);
				continue;
			}
			this.#entries = here.length;
			const open = this.#bare > 0 ? [] : this.#layers.map((layer) => layer.name);
			if (here.length > open.length) {
				if (this.#unloading) return;
				this.#leaving = true;
				await this.#back(history, here.length - open.length);
				await history.idle();
				this.#leaving = false;
				// One Back too many would leave the app, so none follows one that changed nothing.
				if (history.here() === here) return;
				continue;
			}
			const covered = open.slice(0, here.length);
			const address = history.addressWith(covered);
			if (history.address() !== address || here.join() !== covered.join()) {
				// Written once: an address the browser spells its own way is left at that.
				const entry = `${address} ${covered.join()}`;
				if (written !== entry) {
					written = entry;
					await history.write('replace', address, covered);
					continue;
				}
			}
			if (open.length === here.length) return;
			const next = open.slice(0, here.length + 1);
			await history.write('push', history.addressWith(next), next);
			if (history.here().length !== next.length) return;
		}
	}

	/** Close the layers above the lowest `count`, topmost first. True when the person kept one. */
	async #dismissAbove(count: number): Promise<boolean> {
		// Only what was open by then: a layer opened while these close was not gone back from.
		for (const layer of this.#layers.slice(Math.max(0, count)).reverse()) {
			if (!this.#layers.includes(layer)) continue;
			const answer = layer.close();
			await tick();
			// Ark's menus and dialogs close in their own step.
			await nextTask();
			if (this.#layers.includes(layer)) return answer === 'kept';
		}
		return false;
	}

	async #back(history: LayerHistory, entries: number): Promise<void> {
		await new Promise<void>((resolve) => {
			const done = () => {
				clearTimeout(timer);
				this.#landed = null;
				resolve();
			};
			// A page that was busy all that time still has the landing waiting in line.
			const timer = setTimeout(() => void nextTask().then(done), LAND_MS);
			this.#landed = done;
			history.back(entries);
		});
	}
}

export const backLayers = new BackLayers();

/** Make a component a layer for as long as `open` holds. */
export function layerWhile(open: () => boolean, name: LayerName, close: BackLayer['close']): void {
	let remove: (() => void) | undefined;
	const put = () => {
		remove?.();
		remove = undefined;
	};
	$effect(() => {
		const shown = open();
		untrack(() => {
			if (!shown) put();
			else remove ??= backLayers.open({ name, close });
		});
	});
	onDestroy(put);
}
