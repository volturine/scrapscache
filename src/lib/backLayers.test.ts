import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackLayers, type LayerHistory, type LayerName } from './backLayers.svelte.js';

type Entry = { address: string; layers: readonly LayerName[] };

/** A tab's history: entries, a position in them, and a Back that lands a moment later. */
class FakeTab implements LayerHistory {
	entries: Entry[] = [{ address: '/', layers: [] }];
	at = 0;
	left = false;
	note: string | null = null;
	idleUntil: Promise<void> = Promise.resolve();

	constructor(private layers: BackLayers) {}

	get entry() {
		return this.entries[this.at];
	}
	here = () => this.entry.layers;
	address = () => this.entry.address;
	addressWith = (layers: readonly LayerName[]) => {
		const path = this.entry.address.split('#')[0];
		return layers.includes('note') && this.note ? `${path}#note=${this.note}` : path;
	};
	write = async (how: 'push' | 'replace', address: string, layers: readonly LayerName[]) => {
		await Promise.resolve();
		if (how === 'push') this.entries.length = ++this.at;
		this.entries[this.at] = { address, layers };
	};
	back = (entries: number) => {
		setTimeout(() => this.travel(-entries), 5);
	};
	idle = () => this.idleUntil;

	/** Browser Back or Forward. */
	travel(delta: number) {
		if (this.at + delta < 0) {
			this.left = true;
			return;
		}
		this.at = Math.min(this.entries.length - 1, this.at + delta);
		this.layers.popped();
	}
}

const addresses = (tab: FakeTab) => tab.entries.map((entry) => entry.address);
const settle = () => vi.advanceTimersByTimeAsync(50);
const finish = async <T>(work: Promise<T>) => {
	await settle();
	return work;
};

describe('back layers', () => {
	let layers: BackLayers;
	let tab: FakeTab;
	let detach: () => void;
	let closed: string[];

	/** A layer that goes when it is told to close, as a menu does. */
	function open(name: LayerName, id: string = name) {
		const remove = layers.open({
			name,
			close: () => {
				closed.push(id);
				remove();
			}
		});
		return remove;
	}

	beforeEach(() => {
		vi.useFakeTimers();
		layers = new BackLayers();
		tab = new FakeTab(layers);
		closed = [];
		detach = layers.attach(tab);
	});
	afterEach(() => {
		detach();
		vi.useRealTimers();
	});

	it('gives each layer an entry, and Back closes them one at a time, never the page', async () => {
		open('labels');
		await settle();
		open('palette');
		await settle();
		expect(tab.entries.map((entry) => entry.layers)).toEqual([
			[],
			['labels'],
			['labels', 'palette']
		]);

		tab.travel(-1);
		await settle();
		expect(closed).toEqual(['palette']);
		tab.travel(-1);
		await settle();
		expect(closed).toEqual(['palette', 'labels']);
		expect(tab.left).toBe(false);
		tab.travel(-1);
		expect(tab.left).toBe(true);
	});

	it('takes the entry away when the layer closes by other means', async () => {
		const remove = open('menu');
		await settle();
		remove();
		await settle();
		expect(tab.at).toBe(0);
		expect(closed).toEqual([]);
	});

	it('hands the entry over when one layer makes way for another', async () => {
		const palette = open('palette');
		await settle();
		const back = vi.spyOn(tab, 'back');
		palette();
		tab.note = 'n1';
		open('note');
		await settle();
		expect(back).not.toHaveBeenCalled();
		expect(addresses(tab)).toEqual(['/', '/#note=n1']);
	});

	it('gives a layer that would not close its entry back', async () => {
		const ask = vi.fn();
		layers.open({ name: 'dialog', close: ask });
		await settle();
		tab.travel(-1);
		await settle();
		expect(ask).toHaveBeenCalledTimes(1);
		expect(tab.at).toBe(1);
		tab.travel(-1);
		await settle();
		expect(ask).toHaveBeenCalledTimes(2);
		expect(tab.left).toBe(false);
	});

	it('closes both layers of two quick Backs', async () => {
		open('note');
		open('dialog');
		await settle();
		tab.travel(-1);
		tab.travel(-1);
		await settle();
		expect(closed).toEqual(['dialog', 'note']);
		expect(tab.at).toBe(0);
	});

	it('puts the page under a note whose address was opened directly', async () => {
		tab.entries = [{ address: '/#note=n1', layers: [] }];
		tab.note = 'n1';
		open('note');
		await settle();
		expect(addresses(tab)).toEqual(['/', '/#note=n1']);
	});

	it('keeps the entry a reloaded note was opened in, however often it is reloaded', async () => {
		detach();
		tab.entries = [
			{ address: '/', layers: [] },
			{ address: '/#note=n1', layers: ['note'] }
		];
		tab.at = 1;
		const release = layers.hold();
		detach = layers.attach(tab);
		await settle();
		expect(tab.at).toBe(1);
		tab.note = 'n1';
		open('note');
		release();
		await settle();
		expect(addresses(tab)).toEqual(['/', '/#note=n1']);
		expect(tab.at).toBe(1);
	});

	it('leaves an entry whose layer did not come back, on a reload or on Forward', async () => {
		detach();
		tab.entries = [
			{ address: '/', layers: [] },
			{ address: '/', layers: ['palette'] }
		];
		tab.at = 1;
		detach = layers.attach(tab);
		await settle();
		expect(tab.at).toBe(0);
		tab.travel(1);
		await settle();
		expect(tab.at).toBe(0);
	});

	it('follows the open note, replacing its address and its entry', async () => {
		tab.note = 'n1';
		open('note');
		await settle();
		tab.note = 'n2';
		layers.changed();
		await settle();
		expect(addresses(tab)).toEqual(['/', '/#note=n2']);
	});

	it('settles once the entry is gone, so a page can be gone to from there', async () => {
		const remove = open('labels');
		await settle();
		expect(layers.covering).toBe(true);
		remove();
		let at = -1;
		void layers.settled().then(() => (at = tab.at));
		await settle();
		expect(at).toBe(0);
		expect(layers.covering).toBe(false);
	});

	it('waits for a navigation under way before it writes', async () => {
		let arrive = () => {};
		tab.idleUntil = new Promise((resolve) => (arrive = resolve));
		open('dialog');
		await settle();
		expect(tab.entries).toHaveLength(1);
		tab.entries = [{ address: '/kanban', layers: [] }];
		arrive();
		await settle();
		expect(addresses(tab)).toEqual(['/kanban', '/kanban']);
	});

	it('goes on when a Back of its own never lands', async () => {
		tab.back = () => {};
		const remove = open('menu');
		await settle();
		remove();
		let done = false;
		void layers.settled().then(() => (done = true));
		tab.entries[1] = { address: '/', layers: [] };
		await vi.advanceTimersByTimeAsync(1100);
		expect(done).toBe(true);
	});

	it('never sends a second Back after one that changed nothing', async () => {
		const remove = open('palette');
		await settle();
		const back = vi.spyOn(tab, 'back').mockImplementation(() => void layers.popped());
		remove();
		await settle();
		await vi.advanceTimersByTimeAsync(3000);
		expect(back).toHaveBeenCalledOnce();
	});

	it('closes only the layer in front when Back comes before its entry was made', async () => {
		open('note');
		await settle();
		open('dialog');
		tab.travel(-1);
		await settle();
		expect(closed).toEqual(['dialog']);
		expect(tab.entry.layers).toEqual(['note']);
	});

	it('leaves alone a layer opened while Back closes the ones that were there', async () => {
		open('labels');
		open('palette');
		await settle();
		tab.travel(-2);
		await vi.advanceTimersByTimeAsync(0);
		open('menu');
		await settle();
		expect(closed).toEqual(['palette', 'labels']);
		expect(tab.entry.layers).toEqual(['menu']);
	});

	it('closes what would cover a note, and says why something would not go', async () => {
		open('note');
		open('menu');
		expect(await finish(layers.clearForNote())).toBe('clear');
		expect(closed).toEqual(['menu']);

		// A drawing not saved yet asks first, and may stay.
		const canvas = layers.open({ name: 'dialog', close: () => 'kept' });
		expect(await finish(layers.clearForNote())).toBe('kept');
		canvas();

		// A dialog at work does not close at all.
		layers.open({ name: 'dialog', close: () => {} });
		open('menu');
		expect(await finish(layers.clearForNote())).toBe('blocked');
		expect(closed).toEqual(['menu', 'menu']);
	});

	it('sends no Back while the page unloads, which would stop the load, until one is gone back', async () => {
		const remove = open('composer');
		await settle();
		const back = vi.spyOn(tab, 'back');
		layers.unloading();
		remove();
		await settle();
		expect(back).not.toHaveBeenCalled();
		// What opens meanwhile still has an entry, so Back closes it and not the page.
		open('note');
		open('menu');
		await settle();
		expect(tab.entry.layers).toEqual(['note', 'menu']);
		tab.travel(-1);
		await settle();
		expect(closed).toEqual(['menu']);
		tab.travel(-1);
		await settle();
		expect(closed).toEqual(['menu', 'note']);
		expect(tab.at).toBe(0);
	});

	it('takes the entry away after all when the page it was left for never came', async () => {
		const remove = open('menu');
		await settle();
		layers.unloading();
		remove();
		await vi.advanceTimersByTimeAsync(31_000);
		expect(tab.at).toBe(0);
	});

	it('leaves no entry of a closed layer under a page gone to after the page stayed', async () => {
		const remove = open('menu');
		await settle();
		layers.unloading();
		remove();
		await finish(layers.toPage(() => tab.write('push', '/archive', [])));
		expect(tab.entries).toEqual([
			{ address: '/', layers: [] },
			{ address: '/archive', layers: [] }
		]);
	});

	it('goes to a page from a closed layer once its entry is gone', async () => {
		const remove = open('menu');
		await settle();
		remove();
		const go = vi.fn(async () => {
			expect(tab.at).toBe(0);
			await tab.write('push', '/archive', []);
		});
		await finish(layers.toPage(go));
		expect(go).toHaveBeenCalledOnce();
		expect(addresses(tab)).toEqual(['/', '/archive']);
	});

	it('gives a layer that stays open over the next page an entry there, and none before', async () => {
		tab.entries = [{ address: '/label/x', layers: [] }];
		open('labels');
		const dialog = open('dialog');
		await settle();
		dialog();
		await finish(
			layers.toPage(async () => {
				expect(layers.covering).toBe(false);
				await tab.write('push', '/', []);
			})
		);
		expect(tab.entries).toEqual([
			{ address: '/label/x', layers: [] },
			{ address: '/', layers: [] },
			{ address: '/', layers: ['labels'] }
		]);
		tab.travel(-1);
		await settle();
		expect(closed).toEqual(['labels']);
		expect(tab.entry.address).toBe('/');
	});
});
