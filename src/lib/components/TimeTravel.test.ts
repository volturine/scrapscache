import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoteHistoryEntry } from '#lib/historyClient.js';
import { syncStore } from '#lib/stores/sync.svelte.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import type { SyncNote } from '#lib/syncRecords.js';
import type { Note } from '#lib/types.js';
import TimeTravel from './TimeTravel.svelte';

const history = vi.hoisted(() => ({
	loadNoteHistory: vi.fn(),
	hydrateHistoryNote: vi.fn()
}));
vi.mock('#lib/historyClient.js', () => history);

const account = {
	syncKey: 'test-key',
	accountId: 'test-account',
	authPublicKey: 'test-public',
	pairingCode: 'test-code'
};

function note(partial: Partial<Note> = {}): Note {
	return {
		id: 'note-1',
		title: 'Reading list',
		body: 'Antifragile\nSapiens\nDeep Work',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 40,
		reminder: null,
		labels: [],
		...partial
	};
}

function syncNote(partial: Partial<Note> = {}): SyncNote {
	const { images: _images, ...value } = note(partial);
	return value;
}

function entry(historyId: number, body: string): NoteHistoryEntry {
	return { historyId, savedAt: historyId * 1000, note: syncNote({ body, updatedAt: historyId }) };
}

// Newest first; the newest upload matches the live note and the oldest two look the same,
// so only the newer of that pair is listed.
const entries = [
	entry(40, 'Antifragile\nSapiens\nDeep Work'),
	entry(30, 'Antifragile\nSapiens'),
	entry(20, 'Antifragile'),
	entry(10, 'Antifragile')
];

async function openRail(container: HTMLElement): Promise<HTMLButtonElement> {
	return waitFor(() => {
		const button = container.querySelector<HTMLButtonElement>('nav button');
		if (!button) throw new Error('rail not rendered');
		return button;
	});
}

function renderTimeTravel(props: Record<string, unknown> = {}) {
	const callbacks = {
		onPreviewVersion: vi.fn(),
		onCancelPreview: vi.fn(),
		onStartRestore: vi.fn(),
		onCancelRestore: vi.fn(),
		onConfirmRestore: vi.fn()
	};
	const view = render(TimeTravel, {
		props: {
			account,
			note: note(),
			previewEntry: null,
			restoreConfirmOpen: false,
			restoringPreview: false,
			restoreError: '',
			...callbacks,
			...props
		}
	});
	return { ...view, ...callbacks };
}

beforeEach(() => {
	// jsdom has no layout, so scrolling a row into view is a no-op here.
	Element.prototype.scrollIntoView = vi.fn();
	syncStore.account = account;
	history.loadNoteHistory.mockResolvedValue(entries);
	history.hydrateHistoryNote.mockImplementation(async (_account, item: NoteHistoryEntry) => ({
		note: item.note,
		missingAttachments: 0
	}));
});

afterEach(() => {
	vi.clearAllMocks();
	vi.restoreAllMocks();
	syncStore.account = null;
	syncStore.lastSync = 0;
});

const rowTexts = (container: HTMLElement) =>
	[...container.querySelectorAll('[data-history-row]')].map((row) =>
		row.textContent?.replace(/\s+/g, ' ').trim()
	);

/** A sync of this workspace went through. */
async function syncSettles() {
	syncStore.lastSync += 1;
	// The request the sync may cause has been answered by then.
	await new Promise((resolve) => setTimeout(resolve));
	await tick();
}

describe('TimeTravel', () => {
	it('stays hidden until the note has been synced', async () => {
		history.loadNoteHistory.mockResolvedValue([]);
		const { container } = renderTimeTravel();
		await waitFor(() => expect(history.loadNoteHistory).toHaveBeenCalled());
		expect(container.querySelector('nav')).toBeNull();
	});

	it('shows the initial sync as the current version', async () => {
		history.loadNoteHistory.mockResolvedValue([entries[0]]);
		const { container } = renderTimeTravel();
		await fireEvent.click(await openRail(container));
		const rows = [...container.querySelectorAll('[data-history-row]')];
		expect(rows.map((row) => row.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			expect.stringMatching(/Current Antifragile$/)
		]);
		expect(rows[0].getAttribute('aria-current')).toBe('true');
	});

	it('adds a Now row while local edits have not synced yet', async () => {
		const { container } = renderTimeTravel({
			note: note({ body: 'Antifragile\nSapiens\nDeep Work\nMore' })
		});
		await fireEvent.click(await openRail(container));
		const rows = [...container.querySelectorAll('[data-history-row]')];
		expect(rows.map((row) => row.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			'Now Not synced yet',
			expect.stringMatching(/\+1 Deep Work$/),
			expect.stringMatching(/\+1 Sapiens$/),
			expect.stringMatching(/Antifragile$/)
		]);
		expect(rows[0].getAttribute('aria-current')).toBe('true');
	});

	describe('after a sync', () => {
		const live = 'Antifragile\nSapiens\nDeep Work\nMore';
		const newest = entry(50, live);

		it('lists the version it sent, and asks for nothing when there is none', async () => {
			const { container, rerender } = renderTimeTravel();
			await openRail(container);
			syncStore.lastSync += 1;
			await tick();
			expect(history.loadNoteHistory).toHaveBeenCalledTimes(1);

			await rerender({ note: note({ body: live }) });
			expect(rowTexts(container)[0]).toBe('Now Not synced yet');
			history.loadNoteHistory.mockResolvedValue([newest, ...entries]);
			syncStore.lastSync += 1;
			await waitFor(() => expect(rowTexts(container)[0]).toMatch(/Current \+1 More$/));
			expect(history.loadNoteHistory).toHaveBeenCalledTimes(2);
		});

		it('asks again when another window synced the workspace', async () => {
			let synced: Parameters<typeof syncScheduler.whenSynced>[0] = () => undefined;
			vi.spyOn(syncScheduler, 'whenSynced').mockImplementation((listener) => {
				synced = listener;
				return () => undefined;
			});
			const { container, rerender } = renderTimeTravel();
			await openRail(container);
			// The other window's save of this note is here before the sync that sent it is over.
			await rerender({ note: note({ body: live }) });
			synced('another-workspace');
			await tick();
			expect(history.loadNoteHistory).toHaveBeenCalledTimes(1);
			synced(syncStore.activePid);
			await waitFor(() => expect(history.loadNoteHistory).toHaveBeenCalledTimes(2));
		});

		it('waits until the list is put away, so no row changes under the keyboard', async () => {
			const { container } = renderTimeTravel({ note: note({ body: live }) });
			await fireEvent.click(await openRail(container));
			history.loadNoteHistory.mockResolvedValue([newest, ...entries]);
			syncStore.lastSync += 1;
			await tick();
			expect(history.loadNoteHistory).toHaveBeenCalledTimes(1);

			await fireEvent.pointerDown(document.body);
			await waitFor(() => expect(rowTexts(container)[0]).toMatch(/Current/));
		});

		it('keeps the list, and shows no error, when the newer one cannot be had', async () => {
			const { container } = renderTimeTravel({ note: note({ body: live }) });
			await openRail(container);
			const before = rowTexts(container);
			history.loadNoteHistory.mockRejectedValue(new Error('offline'));
			syncStore.lastSync += 1;
			await waitFor(() => expect(history.loadNoteHistory).toHaveBeenCalledTimes(2));
			await tick();
			expect(rowTexts(container)).toEqual(before);
			expect(container.querySelector('[role="alert"]')).toBeNull();
		});

		it('shows the first answer when the sync ends before it and the newer one cannot be had', async () => {
			let answer: (loaded: NoteHistoryEntry[]) => void = () => undefined;
			history.loadNoteHistory.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
			history.loadNoteHistory.mockRejectedValueOnce(new Error('offline'));
			const { container } = renderTimeTravel();
			syncStore.lastSync += 1;
			await waitFor(() => expect(history.loadNoteHistory).toHaveBeenCalledTimes(2));
			await tick();
			answer(entries);
			expect((await openRail(container)).getAttribute('aria-label')).toBe(
				'Version history, 3 saved versions'
			);
		});
	});

	it('marks one tick per saved version with the current save active', async () => {
		const { container } = renderTimeTravel();
		const trigger = await openRail(container);
		expect(trigger.getAttribute('aria-label')).toBe('Version history, 3 saved versions');
		const ticks = [...trigger.querySelectorAll('span')];
		expect(ticks).toHaveLength(3);
		expect(ticks.map((tick) => tick.hasAttribute('data-active'))).toEqual([true, false, false]);
	});

	it('expands into described versions and previews the chosen one', async () => {
		const { container, getByText, onPreviewVersion } = renderTimeTravel();
		const trigger = await openRail(container);
		await fireEvent.click(trigger);

		expect(container.querySelector('nav')?.hasAttribute('data-expanded')).toBe(true);
		const rows = [...container.querySelectorAll<HTMLButtonElement>('[data-history-row]')];
		expect(rows.map((row) => row.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			expect.stringMatching(/Current \+1 Deep Work$/),
			expect.stringMatching(/\+1 Sapiens$/),
			expect.stringMatching(/Antifragile$/)
		]);

		await fireEvent.click(getByText('Sapiens'));
		await waitFor(() =>
			expect(onPreviewVersion).toHaveBeenCalledWith(entries[1].note, entries[1], 0)
		);
	});

	it('steps older, and newer from the newest version returns to the live note', async () => {
		const { getByRole, onPreviewVersion, onCancelPreview } = renderTimeTravel({
			previewEntry: entries[1]
		});
		await waitFor(() => expect(history.loadNoteHistory).toHaveBeenCalled());

		await fireEvent.click(getByRole('button', { name: 'Older version' }));
		await waitFor(() =>
			expect(onPreviewVersion).toHaveBeenCalledWith(entries[2].note, entries[2], 0)
		);

		await fireEvent.click(getByRole('button', { name: 'Back to current note' }));
		expect(onCancelPreview).toHaveBeenCalled();
	});

	it('only previews the most recently chosen version', async () => {
		let releaseFirst!: (value: { note: SyncNote; missingAttachments: number }) => void;
		history.hydrateHistoryNote.mockImplementationOnce(
			() =>
				new Promise<{ note: SyncNote; missingAttachments: number }>(
					(resolve) => (releaseFirst = resolve)
				)
		);
		const { container, getByText, onPreviewVersion } = renderTimeTravel();
		const trigger = await openRail(container);
		await fireEvent.click(trigger);

		await fireEvent.click(getByText('Sapiens'));
		await fireEvent.click(getByText('Antifragile'));
		await waitFor(() => expect(onPreviewVersion).toHaveBeenCalledTimes(1));
		releaseFirst({ note: entries[1].note, missingAttachments: 0 });
		await Promise.resolve();

		expect(onPreviewVersion).toHaveBeenCalledTimes(1);
		expect(onPreviewVersion).toHaveBeenCalledWith(entries[2].note, entries[2], 0);
	});

	it('previews the tick under the mouse and opens it on click, like T3 Code', async () => {
		// jsdom has no layout: give each tick a 7px row so the pointer can find the nearest.
		vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
			this: Element
		) {
			const row = Number((this as HTMLElement).dataset?.tick ?? 0);
			return new DOMRect(0, row * 7, 10, 2);
		});
		const pointer = (target: Element, type: string, clientY: number) => {
			const event = new MouseEvent(type, { bubbles: true, clientY });
			Object.defineProperty(event, 'pointerType', { value: 'mouse' });
			target.dispatchEvent(event);
		};
		const { container, onPreviewVersion } = renderTimeTravel();
		const trigger = await openRail(container);

		pointer(trigger, 'pointermove', 7);
		await tick();
		const card = container.querySelector('nav + [aria-hidden="true"]');
		expect(card?.textContent).toContain('Sapiens');
		expect(trigger.querySelector('[data-tick="1"]')?.hasAttribute('data-hovered')).toBe(true);

		pointer(trigger, 'pointerdown', 7);
		// A real mouse click counts one press; detail 0 is keyboard activation.
		await fireEvent.click(trigger, { detail: 1 });
		await waitFor(() =>
			expect(onPreviewVersion).toHaveBeenCalledWith(entries[1].note, entries[1], 0)
		);
		expect(container.querySelector('nav')?.hasAttribute('data-expanded')).toBe(false);

		pointer(trigger, 'pointerleave', 7);
		await tick();
		expect(container.querySelector('nav + [aria-hidden="true"]')).toBeNull();
	});

	describe('on touch', () => {
		function touch(target: Element, type: string, clientY: number) {
			const event = new MouseEvent(type, { bubbles: true, clientY });
			Object.defineProperties(event, {
				pointerType: { value: 'touch' },
				pointerId: { value: 3 }
			});
			target.dispatchEvent(event);
		}

		beforeEach(() => {
			vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
				this: Element
			) {
				const row = Number((this as HTMLElement).dataset?.tick ?? 0);
				return new DOMRect(0, row * 12, 10, 2);
			});
			Element.prototype.setPointerCapture = vi.fn();
		});

		it('scrubs versions with a drag and opens the one under the finger on lift', async () => {
			const { container, onPreviewVersion } = renderTimeTravel();
			const trigger = await openRail(container);

			touch(trigger, 'pointerdown', 0);
			await tick();
			expect(trigger.querySelector('[data-tick="0"]')?.hasAttribute('data-hovered')).toBe(true);
			touch(trigger, 'pointermove', 24);
			await tick();
			expect(container.querySelector('nav + [aria-hidden="true"]')?.textContent).toContain(
				'Antifragile'
			);
			touch(trigger, 'pointerup', 24);
			// The click a lift produces is already handled.
			await fireEvent.click(trigger, { detail: 1 });

			await waitFor(() =>
				expect(onPreviewVersion).toHaveBeenCalledWith(entries[2].note, entries[2], 0)
			);
			expect(container.querySelector('nav')?.hasAttribute('data-expanded')).toBe(false);
			expect(container.querySelector('nav + [aria-hidden="true"]')).toBeNull();
		});

		it('opens the version under a tap, like a click, without opening the list', async () => {
			const { container, onPreviewVersion } = renderTimeTravel();
			const trigger = await openRail(container);
			const outside = document.createElement('div');
			outside.tabIndex = 0;
			document.body.append(outside);
			outside.focus();

			touch(trigger, 'pointerdown', 12);
			touch(trigger, 'pointerup', 12);
			await fireEvent.click(trigger, { detail: 1 });

			await waitFor(() =>
				expect(onPreviewVersion).toHaveBeenCalledWith(entries[1].note, entries[1], 0)
			);
			expect(container.querySelector('nav')?.hasAttribute('data-expanded')).toBe(false);
			expect(document.activeElement).toBe(outside);
			outside.remove();
		});
	});

	it('moves focus into the list only when opened from the keyboard', async () => {
		const { container } = renderTimeTravel();
		const trigger = await openRail(container);
		trigger.focus();
		// Enter or Space activates a button with a click whose detail is 0.
		await fireEvent.click(trigger, { detail: 0 });
		await waitFor(() =>
			expect(document.activeElement?.hasAttribute('data-history-row')).toBe(true)
		);
	});

	it('lists the version a sync has just sent, and asks for nothing when a sync changed nothing', async () => {
		const edited = note({ body: 'Antifragile\nSapiens\nDeep Work\nMore', updatedAt: 50 });
		const { container } = renderTimeTravel({ note: edited });
		await fireEvent.click(await openRail(container));
		expect(rowTexts(container)[0]).toBe('Now Not synced yet');
		await fireEvent.pointerDown(document.body);

		history.loadNoteHistory.mockResolvedValue([entry(50, edited.body), ...entries]);
		await syncSettles();
		expect(rowTexts(container)[0]).toMatch(/Current \+1 More$/);
		expect(rowTexts(container)).toHaveLength(4);

		const asked = history.loadNoteHistory.mock.calls.length;
		await syncSettles();
		expect(history.loadNoteHistory).toHaveBeenCalledTimes(asked);
	});

	it('lists the version a restore replaced once the restored note is sent', async () => {
		const { container, rerender } = renderTimeTravel();
		await fireEvent.click(await openRail(container));
		await fireEvent.pointerDown(document.body);
		await rerender({ note: note({ body: 'Antifragile', updatedAt: 50 }) });
		history.loadNoteHistory.mockResolvedValue([entry(50, 'Antifragile'), ...entries]);
		await syncSettles();
		expect(rowTexts(container)).toEqual([
			expect.stringMatching(/Current/),
			expect.stringMatching(/\+1 Deep Work$/),
			expect.stringMatching(/\+1 Sapiens$/),
			expect.stringMatching(/Antifragile$/)
		]);
	});

	it('drops the answer to an older request that arrives late', async () => {
		const edited = note({ body: 'Antifragile\nSapiens\nDeep Work\nMore', updatedAt: 50 });
		let answerFirst!: (value: NoteHistoryEntry[]) => void;
		history.loadNoteHistory.mockImplementationOnce(
			() => new Promise<NoteHistoryEntry[]>((resolve) => (answerFirst = resolve))
		);
		const { container } = renderTimeTravel({ note: edited });
		await tick();
		history.loadNoteHistory.mockResolvedValue([entry(50, edited.body), ...entries]);
		syncStore.lastSync += 1;
		await fireEvent.click(await openRail(container));
		answerFirst(entries);
		await new Promise((resolve) => setTimeout(resolve));
		expect(rowTexts(container)[0]).toMatch(/Current \+1 More$/);
	});

	it('shows nothing offline and fills in with the next sync', async () => {
		// Safari's words for a request that got no answer.
		history.loadNoteHistory.mockRejectedValue(new TypeError('Load failed'));
		const { container } = renderTimeTravel();
		await waitFor(() => expect(history.loadNoteHistory).toHaveBeenCalled());
		await new Promise((resolve) => setTimeout(resolve));
		expect(container.querySelector('nav')).toBeNull();

		history.loadNoteHistory.mockResolvedValue(entries);
		await syncSettles();
		await fireEvent.click(await openRail(container));
		expect(rowTexts(container)[0]).toMatch(/Current \+1 Deep Work$/);
	});

	it('does not call a note unsynced when its history could not be loaded', async () => {
		history.loadNoteHistory.mockRejectedValue(new Error('Could not load sync history.'));
		const { container, getByRole } = renderTimeTravel();
		await fireEvent.click(await openRail(container));
		expect(rowTexts(container)).toEqual(['Now']);
		expect(getByRole('alert').textContent).toBe('Could not load sync history.');
	});

	it('keeps its place when the version being looked at was replaced by a later save', async () => {
		const { container, getByRole, onPreviewVersion } = renderTimeTravel({
			previewEntry: { ...entries[1], historyId: 29, savedAt: 29_000 }
		});
		const trigger = await openRail(container);
		expect(trigger.querySelector('[data-active]')?.getAttribute('data-tick')).toBe('1');
		await fireEvent.click(getByRole('button', { name: 'Older version' }));
		await waitFor(() =>
			expect(onPreviewVersion).toHaveBeenCalledWith(entries[2].note, entries[2], 0)
		);
	});
});
