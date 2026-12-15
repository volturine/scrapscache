import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { composerStore } from './composer.svelte';
import { noteIsBlank } from './notes.svelte';

function blankNote(partial: Partial<Note> = {}): Note {
	return {
		id: 'n1',
		title: '',
		body: '',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 1,
		reminder: null,
		labels: [],
		...partial
	};
}

afterEach(() => {
	composerStore.draftId = null;
	composerStore.clearSeededReminder('n1');
	vi.restoreAllMocks();
});

describe('composerStore L5 and C15 contracts', () => {
	it('treats empty checklist seeds and view-prefilled reminders as blank (C15)', () => {
		expect(noteIsBlank(blankNote({ body: '- [ ] ' }))).toBe(true);
		expect(noteIsBlank(blankNote({ body: '- [ ] \n- [ ] ' }))).toBe(true);
		expect(noteIsBlank(blankNote({ body: '- [ ] Milk' }))).toBe(false);

		const seededAt = 1_900_000_000_000;
		expect(noteIsBlank(blankNote({ reminder: seededAt }), seededAt)).toBe(true);
		// User-edited reminder differs from the seeded timestamp and is kept.
		expect(noteIsBlank(blankNote({ reminder: seededAt + 3600_000 }), seededAt)).toBe(false);
		expect(noteIsBlank(blankNote({ reminder: seededAt }), null)).toBe(false);
	});

	it('reports a draft held by another window via Web Locks as live (L5)', async () => {
		const heldLocks = new Set<string>(['scrapscache-composer-draft:other-window']);
		const request = vi.fn(
			async (
				name: string,
				optionsOrCb: unknown,
				maybeCb?: (lock: { name: string } | null) => unknown
			) => {
				const cb = (typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb) as (
					lock: { name: string } | null
				) => unknown;
				const ifAvailable =
					typeof optionsOrCb === 'object' &&
					optionsOrCb !== null &&
					(optionsOrCb as { ifAvailable?: boolean }).ifAvailable;
				if (ifAvailable) {
					return cb(heldLocks.has(name) ? null : { name });
				}
				heldLocks.add(name);
				try {
					return await cb({ name });
				} finally {
					heldLocks.delete(name);
				}
			}
		);
		const originalLocks = navigator.locks;
		Object.defineProperty(navigator, 'locks', {
			configurable: true,
			value: { request }
		});
		try {
			expect(await composerStore.isDraftLive('other-window')).toBe(true);
			expect(await composerStore.isDraftLive('dead-window')).toBe(false);

			composerStore.draftId = 'mine';
			expect(heldLocks.has('scrapscache-composer-draft:mine')).toBe(true);
			composerStore.draftId = null;
			await Promise.resolve();
			expect(heldLocks.has('scrapscache-composer-draft:mine')).toBe(false);
		} finally {
			Object.defineProperty(navigator, 'locks', {
				configurable: true,
				value: originalLocks
			});
		}
	});

	it('does not erase another window’s draft key when clearing an already-null draftId, and prunes seededReminders on finish (F10)', () => {
		localStorage.setItem('scrapscache-composer-draft', 'other-window-draft');
		expect(composerStore.draftId).toBeNull();

		// Setting draftId = null when already null must be a no-op on shared storage.
		composerStore.draftId = null;
		expect(localStorage.getItem('scrapscache-composer-draft')).toBe('other-window-draft');

		// Seeded reminder for a finished draft is pruned when draftId clears.
		composerStore.draftId = 'n1';
		composerStore.markSeededReminder('n1', 1_900_000_000_000);
		expect(composerStore.seededReminderFor('n1')).toBe(1_900_000_000_000);
		composerStore.draftId = null;
		expect(composerStore.seededReminderFor('n1')).toBeNull();
	});
});
