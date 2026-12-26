import { describe, expect, it, beforeEach, vi } from 'vitest';
import { McpSession, parseChecklistItems } from '../src/engine.js';
import { BodyAuthor, reminderWakeId } from '../../../src/lib/model/index.js';
import { ScrapscacheSyncClient, type SyncEnvelope } from '../src/syncClient.js';
import {
	bytesToBase64Url,
	computeSlot,
	decryptSyncPayload,
	encryptSyncPayload,
	randomBytes
} from '../src/crypto.js';

describe('MCP session and note engine', () => {
	const syncKey = bytesToBase64Url(randomBytes(32));
	let uploadedEnvelopes: SyncEnvelope[] = [];

	const mockSyncClient = {
		getAccountId: () => 'test_account_id',
		getSyncKey: () => syncKey,
		syncDelta: async (cursor: number, uploads: SyncEnvelope[] = [], _deletions: string[] = []) => {
			uploadedEnvelopes.push(...uploads);
			return {
				cursor: cursor + uploads.length,
				envelopes: [],
				conflicts: [],
				hasMore: false,
				reset: false,
				writesAccepted: true
			};
		},
		putReminderWakes: async () => true
	} as unknown as ScrapscacheSyncClient;

	beforeEach(() => {
		uploadedEnvelopes = [];
	});

	it('correctly parses checklist items from markdown body', () => {
		const body = `Here is my list:
- [ ] First task
- [x] Completed task
* [ ] Bullet check
plain text line`;
		const items = parseChecklistItems(body);
		expect(items).toEqual([
			{ text: 'First task', checked: false },
			{ text: 'Completed task', checked: true },
			{ text: 'Bullet check', checked: false }
		]);
	});

	it('creates a note and encrypts sync envelope', async () => {
		const session = new McpSession(mockSyncClient);
		const result = await session.createNote({
			title: 'Shopping List',
			body: 'Remember to get vegetables',
			checklist: ['Carrots', 'Broccoli'],
			labels: ['Groceries'],
			pinned: true
		});

		expect(result.success).toBe(true);
		expect(result.note.title).toBe('Shopping List');
		expect(result.note.pinned).toBe(true);
		expect(result.note.labels).toEqual(['Groceries']);
		// The new label is written with the note, so other devices can resolve it.
		const kinds = uploadedEnvelopes.map(
			(envelope) =>
				decryptSyncPayload<{ kind: string }>(syncKey, envelope.ciphertext, envelope.slot).kind
		);
		expect(kinds).toEqual(['label', 'note']);

		// Read note back
		const note = await session.readNote({ id: result.note.id });
		expect(note.title).toBe('Shopping List');
		expect(note.checklist).toEqual([
			{ text: 'Carrots', checked: false },
			{ text: 'Broccoli', checked: false }
		]);
		expect(note.pinned).toBe(true);
	});

	it('searches notes by query, label, and pinned status', async () => {
		const session = new McpSession(mockSyncClient);

		await session.createNote({
			title: 'Recipe for Soup',
			body: 'Delicious pumpkin soup',
			labels: ['Cooking']
		});

		await session.createNote({
			title: 'Workout plan',
			body: 'Push day routine',
			labels: ['Fitness'],
			pinned: true
		});

		// Search query
		const soupSearch = await session.searchNotes({ query: 'pumpkin' });
		expect(soupSearch.total).toBe(1);
		expect(soupSearch.notes[0].title).toBe('Recipe for Soup');

		// Search label
		const fitnessSearch = await session.searchNotes({ label: 'Fitness' });
		expect(fitnessSearch.total).toBe(1);
		expect(fitnessSearch.notes[0].title).toBe('Workout plan');

		// Filter pinned
		const pinnedOnly = await session.searchNotes({ pinnedOnly: true });
		expect(pinnedOnly.total).toBe(1);
		expect(pinnedOnly.notes[0].title).toBe('Workout plan');
	});

	it('shows matching text in previews and reports when the result limit hides matches', async () => {
		const session = new McpSession(mockSyncClient);
		await session.createNote({
			title: 'First',
			body: `${'before '.repeat(40)}NEEDED FOR V1 later`
		});
		await session.createNote({ title: 'Second', body: 'NEEDED FOR V1 now' });

		const result = await session.searchNotes({ query: 'needed for v1', limit: 1 });
		expect(result.total).toBe(2);
		expect(result.hasMore).toBe(true);
		expect(result.notes).toHaveLength(1);
		expect(result.notes[0].preview.toLowerCase()).toContain('needed for v1');
		expect(result.notes[0].id).toBeTruthy();

		const all = await session.searchNotes({ query: 'needed for v1', limit: 2 });
		expect(all.hasMore).toBe(false);
		expect(all.notes[1].preview.toLowerCase()).toContain('needed for v1');
	});

	it('uploads a new note as created, not edited', async () => {
		const session = new McpSession(mockSyncClient);
		await session.createNote({ title: 'Fresh', body: 'From an assistant' });

		const [upload] = uploadedEnvelopes;
		const { value } = decryptSyncPayload<{ kind: 'note'; value: Record<string, any> }>(
			syncKey,
			upload.ciphertext,
			upload.slot
		);
		// The app shows "Edited" once updatedAt passes createdAt.
		expect(value.updatedAt).toBe(value.createdAt);
		expect(new Set(Object.values(value.fieldTimes))).toEqual(new Set([value.createdAt]));
	});

	it('updates note body, appends tasks, and toggles checklist items', async () => {
		const session = new McpSession(mockSyncClient);

		const created = await session.createNote({
			title: 'Todo List',
			checklist: ['Wash dishes', 'Vacuum floor']
		});

		// Append an item
		await session.updateNote({
			id: created.note.id,
			appendChecklistItems: ['Mow lawn']
		});

		let note = await session.readNote({ id: created.note.id });
		expect(note.checklist.map((c) => c.text)).toEqual(['Wash dishes', 'Vacuum floor', 'Mow lawn']);
		expect(note.checklist.every((c) => !c.checked)).toBe(true);

		// Toggle item to done
		await session.updateNote({
			id: created.note.id,
			toggleChecklistItems: ['Wash dishes']
		});

		note = await session.readNote({ id: created.note.id });
		expect(note.checklist.find((c) => c.text === 'Wash dishes')?.checked).toBe(true);
		expect(note.checklist.find((c) => c.text === 'Vacuum floor')?.checked).toBe(false);

		// Replace entire body, change labels and color
		await session.updateNote({
			id: created.note.id,
			title: 'Updated Todo List',
			body: 'All tasks completed!\n- [x] All done',
			labels: ['Chores'],
			color: 'teal'
		});

		note = await session.readNote({ id: created.note.id });
		expect(note.title).toBe('Updated Todo List');
		expect(note.body).toBe('All tasks completed!\n- [x] All done');
		expect(note.labels).toEqual(['Chores']);
		expect(note.color).toBe('teal');
		expect(note.checklist).toEqual([{ text: 'All done', checked: true }]);
	});

	it('refuses a color the app cannot show, naming the ones it can', async () => {
		const session = new McpSession(mockSyncClient);
		const { note } = await session.createNote({ title: 'Plain' });
		uploadedEnvelopes = [];

		await expect(session.createNote({ title: 'Tinted', color: 'sage' })).rejects.toThrow(
			/darkblue/
		);
		await expect(session.updateNote({ id: note.id, color: 'sage' })).rejects.toThrow(/darkblue/);
		expect(uploadedEnvelopes).toEqual([]);
	});

	it('stamps only the fields an update changes, past the app times they replace', async () => {
		const appTime = Date.now() - 60_000;
		const appNote = {
			id: 'app-note',
			title: 'Groceries',
			body: 'zzz milk',
			labels: [],
			color: 'default',
			pinned: true,
			archived: false,
			trashed: false,
			trashedAt: null,
			reminder: null,
			createdAt: appTime,
			updatedAt: appTime,
			fieldTimes: { title: appTime, body: appTime, pinned: appTime, color: appTime }
		};
		const slot = computeSlot(syncKey, 'note:app-note');
		const seeded: SyncEnvelope = {
			id: 'seed',
			slot,
			ciphertext: encryptSyncPayload(syncKey, { kind: 'note', value: appNote }, slot),
			expectedId: null
		};
		let delivered = false;
		const client = {
			...mockSyncClient,
			syncDelta: async (cursor: number, uploads: SyncEnvelope[] = []) => {
				uploadedEnvelopes.push(...uploads);
				const envelopes = delivered ? [] : [seeded];
				delivered = true;
				return {
					cursor: cursor + 1,
					envelopes,
					conflicts: [],
					hasMore: false,
					reset: false,
					writesAccepted: true
				};
			}
		} as unknown as ScrapscacheSyncClient;
		const session = new McpSession(client);

		// A rewrite that sorts before the old text and an unpin both lost the
		// app's equal-time tie-break before MCP stamped the fields it changed.
		await session.updateNote({
			id: 'app-note',
			body: 'aaa eggs',
			pinned: false,
			title: 'Groceries'
		});

		const [upload] = uploadedEnvelopes;
		const payload = decryptSyncPayload<{ kind: 'note'; value: Record<string, any> }>(
			syncKey,
			upload.ciphertext,
			upload.slot
		);
		const { fieldTimes, updatedAt } = payload.value;
		expect(payload.value.body).toBe('aaa eggs');
		expect(fieldTimes.body).toBeGreaterThan(appTime);
		expect(fieldTimes.pinned).toBeGreaterThan(appTime);
		expect(fieldTimes.title).toBe(appTime);
		expect(fieldTimes.color).toBe(appTime);
		expect(updatedAt).toBe(fieldTimes.body);
	});

	function appNote(partial: Record<string, unknown> = {}) {
		const at = Date.now() - 60_000;
		return {
			id: 'app-note',
			title: 'Groceries',
			body: 'milk',
			labels: [],
			color: 'default',
			pinned: false,
			archived: false,
			trashed: false,
			trashedAt: null,
			reminder: null,
			createdAt: at,
			updatedAt: at,
			fieldTimes: { title: at, body: at },
			...partial
		};
	}

	function envelopeFor(id: string, value: Record<string, unknown>): SyncEnvelope {
		const slot = computeSlot(syncKey, 'note:app-note');
		return {
			id,
			slot,
			ciphertext: encryptSyncPayload(syncKey, { kind: 'note', value }, slot),
			expectedId: null
		};
	}

	function lastUploadedNote() {
		const upload = uploadedEnvelopes.at(-1)!;
		return decryptSyncPayload<{ kind: 'note'; value: Record<string, any> }>(
			syncKey,
			upload.ciphertext,
			upload.slot
		).value;
	}

	it('ignores an encrypted note whose readable body document disagrees with its text', async () => {
		const readable = new BodyAuthor().edit('app-note', { body: '' }, 'trusted body');
		const valid = envelopeFor('valid-note', appNote({ title: 'Valid note', body: 'good body' }));
		const invalid = envelopeFor(
			'invalid-note',
			appNote({ title: 'Corrupted note', body: 'corrupted body', bodyDoc: readable.bodyDoc })
		);
		const results = [[valid, invalid], [], []];
		let resultIndex = 0;
		const client = {
			...mockSyncClient,
			syncDelta: async (cursor: number, uploads: SyncEnvelope[] = []) => {
				uploadedEnvelopes.push(...uploads);
				return {
					cursor: cursor + 1,
					envelopes: results[resultIndex++] ?? [],
					conflicts: [],
					hasMore: false,
					reset: false,
					writesAccepted: true
				};
			}
		} as unknown as ScrapscacheSyncClient;
		const session = new McpSession(client);

		const downloaded = await session.readNote({ id: 'app-note' });
		expect(downloaded.title).toBe('Valid note');
		expect(downloaded.body).toBe('good body');

		await session.updateNote({ id: 'app-note', title: 'Updated note' });
		expect(uploadedEnvelopes).toHaveLength(1);
		expect(uploadedEnvelopes[0].expectedId).toBe('valid-note');
		expect(lastUploadedNote().title).toBe('Updated note');
	});

	it('merges with a note another writer changed first instead of overwriting it', async () => {
		const original = appNote();
		// The app renamed the note after MCP read it.
		const renamed = appNote({
			title: 'Weekly groceries',
			updatedAt: Date.now(),
			fieldTimes: { ...original.fieldTimes, title: Date.now() }
		});
		const responses = [
			{ envelopes: [envelopeFor('v1', original)], conflicts: [], writesAccepted: true },
			{ envelopes: [], conflicts: [envelopeFor('v2', renamed)], writesAccepted: false },
			{ envelopes: [], conflicts: [], writesAccepted: true }
		];
		const client = {
			...mockSyncClient,
			syncDelta: async (cursor: number, uploads: SyncEnvelope[] = []) => {
				uploadedEnvelopes.push(...uploads);
				const next = responses.shift() ??
					responses[responses.length - 1] ?? {
						envelopes: [],
						conflicts: [],
						writesAccepted: true
					};
				return { cursor: cursor + 1, hasMore: false, reset: false, ...next };
			}
		} as unknown as ScrapscacheSyncClient;
		const session = new McpSession(client);

		await session.updateNote({ id: 'app-note', appendBody: 'eggs' });

		expect(uploadedEnvelopes).toHaveLength(2);
		expect(uploadedEnvelopes[1].expectedId).toBe('v2');
		const written = lastUploadedNote();
		expect(written.title).toBe('Weekly groceries');
		expect(written.body).toBe('milk\neggs');
	});

	it('writes nothing when an update changes nothing', async () => {
		const client = {
			...mockSyncClient,
			syncDelta: async (cursor: number, uploads: SyncEnvelope[] = []) => {
				uploadedEnvelopes.push(...uploads);
				return {
					cursor: cursor + 1,
					envelopes: cursor === 0 ? [envelopeFor('v1', appNote())] : [],
					conflicts: [],
					hasMore: false,
					reset: false,
					writesAccepted: true
				};
			}
		} as unknown as ScrapscacheSyncClient;
		const session = new McpSession(client);

		await session.updateNote({ id: 'app-note', title: 'Groceries' });
		expect(uploadedEnvelopes).toHaveLength(0);
	});

	it('gives created notes a time for every field', async () => {
		const session = new McpSession(mockSyncClient);
		await session.createNote({ title: 'New' });
		const upload = uploadedEnvelopes.at(-1)!;
		const payload = decryptSyncPayload<{ kind: 'note'; value: Record<string, any> }>(
			syncKey,
			upload.ciphertext,
			upload.slot
		);
		expect(Object.keys(payload.value.fieldTimes).sort()).toEqual([
			'archived',
			'body',
			'color',
			'images',
			'labels',
			'linkPreviews',
			'pinned',
			'reminder',
			'secret',
			'title',
			'trashed'
		]);
	});

	it('lists tags/labels in the note vault', async () => {
		const session = new McpSession(mockSyncClient);
		await session.createNote({
			title: 'Tagged note',
			labels: ['Work', 'Ideas']
		});

		const labels = await session.listLabels();
		const names = labels.labels.map((l) => l.name).sort();
		expect(names).toEqual(['Ideas', 'Work']);
	});

	it('does not dispatch obsolete alias tool names', async () => {
		const session = new McpSession(mockSyncClient);
		await expect(session.callTool('read_note', { id: 'note' })).rejects.toThrow(
			'Unknown tool: read_note'
		);
		await expect(session.callTool('list_recent_notes', {})).rejects.toThrow(
			'Unknown tool: list_recent_notes'
		);
	});

	describe('reminder wakes', () => {
		const due = Date.parse('2030-01-01T09:00:00Z');

		function wakeClient(put = vi.fn(async (_revision: number, _wakes: unknown[]) => true)) {
			const client = {
				...mockSyncClient,
				putReminderWakes: put
			} as unknown as ScrapscacheSyncClient;
			return { client, put };
		}

		it('publishes a new reminder so devices without the note are woken', async () => {
			const { client, put } = wakeClient();
			const session = new McpSession(client);
			const { note } = await session.createNote({
				title: 'Call back',
				reminder: '2030-01-01T09:00:00Z'
			});

			// The relay cursor after the write, so the snapshot supersedes older ones.
			expect(put).toHaveBeenCalledTimes(1);
			expect(put).toHaveBeenCalledWith(1, [{ id: reminderWakeId(note.id, due), fireAt: due }]);
		});

		it('republishes only when the wakes change', async () => {
			const { client, put } = wakeClient();
			const session = new McpSession(client);
			const { note } = await session.createNote({
				title: 'Call back',
				reminder: '2030-01-01T09:00:00Z'
			});
			await session.updateNote({ id: note.id, title: 'Call Ana back' });
			expect(put).toHaveBeenCalledTimes(1);

			await session.updateNote({ id: note.id, reminder: '2030-01-02T09:00:00Z' });
			const moved = Date.parse('2030-01-02T09:00:00Z');
			expect(put).toHaveBeenLastCalledWith(expect.any(Number), [
				{ id: reminderWakeId(note.id, moved), fireAt: moved }
			]);

			await session.updateNote({ id: note.id, archived: true });
			expect(put).toHaveBeenLastCalledWith(expect.any(Number), []);
			expect(put).toHaveBeenCalledTimes(3);
		});

		it('keeps the note when the relay cannot take the wakes, and retries on the next write', async () => {
			const put = vi.fn(async () => true);
			put.mockRejectedValueOnce(new Error('relay down'));
			const { client } = wakeClient(put);
			const session = new McpSession(client);
			const { note } = await session.createNote({
				title: 'Call back',
				reminder: '2030-01-01T09:00:00Z'
			});
			expect((await session.readNote({ id: note.id })).title).toBe('Call back');

			await session.updateNote({ id: note.id, title: 'Call Ana back' });
			expect(put).toHaveBeenCalledTimes(2);
		});

		it('makes a reminder repeat, says how, and wakes devices for its next times', async () => {
			const { client, put } = wakeClient();
			const session = new McpSession(client);
			const { note } = await session.createNote({
				title: 'Bins out',
				reminder: '2030-01-07T19:00:00Z',
				repeat: { unit: 'week', weekdays: [1], timeZone: 'UTC' }
			});
			expect(note.repeat).toBe('every week on Monday');
			expect((await session.readNote({ id: note.id })).repeat).toBe('every week on Monday');
			const wakes = put.mock.calls.at(-1)![1] as { fireAt: number }[];
			expect(wakes.slice(0, 2).map((wake) => new Date(wake.fireAt).toISOString())).toEqual([
				'2030-01-07T19:00:00.000Z',
				'2030-01-14T19:00:00.000Z'
			]);

			const stopped = await session.updateNote({ id: note.id, repeat: null });
			expect(stopped.note.repeat).toBeNull();
			expect(put).toHaveBeenLastCalledWith(expect.any(Number), [
				{
					id: reminderWakeId(note.id, Date.parse('2030-01-07T19:00:00Z')),
					fireAt: Date.parse('2030-01-07T19:00:00Z')
				}
			]);
		});

		it('keeps the 31st when the first time falls in a shorter month', async () => {
			vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-10-31T11:00:00Z') });
			try {
				const session = new McpSession(wakeClient().client);
				const reminder = '2026-10-31T09:00:00Z';
				const repeat = { unit: 'month', timeZone: 'UTC' };
				const kept = {
					reminder: '2026-11-30T09:00:00.000Z',
					repeat: 'every month on the 31st'
				};
				const { note } = await session.createNote({ title: 'Rent', reminder, repeat });
				expect(note).toMatchObject(kept);

				const plain = await session.createNote({ title: 'Rent' });
				const { note: updated } = await session.updateNote({ id: plain.note.id, reminder, repeat });
				expect(updated).toMatchObject(kept);

				const rarer = await session.updateNote({ id: note.id, repeat: { ...repeat, every: 2 } });
				expect(rarer.note).toMatchObject({ ...kept, repeat: 'every 2 months on the 31st' });

				const later = await session.updateNote({
					id: note.id,
					reminder: '2026-11-30T10:00:00Z',
					repeat
				});
				expect(later.note).toMatchObject({ ...kept, reminder: '2026-11-30T10:00:00.000Z' });

				const earlier = await session.updateNote({
					id: note.id,
					reminder: '2026-11-30T08:00:00Z'
				});
				expect(earlier.note).toMatchObject({ ...kept, reminder: '2026-11-30T08:00:00.000Z' });

				const february = '2027-02-28T09:00:00Z';
				for (const move of [
					{ id: note.id, reminder: february, repeat },
					{ id: plain.note.id, reminder: february }
				]) {
					const moved = await session.updateNote(move);
					expect(moved.note.repeat).toBe('every month on the 28th');
				}
			} finally {
				vi.useRealTimers();
			}
		});

		it('turns down a repeat it cannot keep', async () => {
			const session = new McpSession(wakeClient().client);
			await expect(
				session.createNote({
					title: 'Bins out',
					reminder: '2030-01-07T19:00:00Z',
					repeat: { unit: 'fortnight' }
				})
			).rejects.toThrow('Repeat must name a unit');
			await expect(
				session.createNote({ title: 'No time', repeat: { unit: 'day' } })
			).rejects.toThrow('A repeat needs a reminder');
			const { note } = await session.createNote({ title: 'No time' });
			await expect(session.updateNote({ id: note.id, repeat: { unit: 'day' } })).rejects.toThrow(
				'A repeat needs a reminder'
			);
		});

		it('retries after the relay held a newer snapshot', async () => {
			const put = vi.fn(async () => true);
			put.mockResolvedValueOnce(false);
			const { client } = wakeClient(put);
			const session = new McpSession(client);
			const { note } = await session.createNote({
				title: 'Call back',
				reminder: '2030-01-01T09:00:00Z'
			});
			await session.updateNote({ id: note.id, title: 'Call Ana back' });
			expect(put).toHaveBeenCalledTimes(2);
		});
	});

	describe('notes with a hidden preview', () => {
		const hiddenAt = Date.now() - 60_000;

		function hiddenNote(partial: Record<string, unknown> = {}) {
			return appNote({
				secret: true,
				title: 'Bank things',
				body: 'the vault code is HUNTER2-9931\n- [ ] rotate',
				fieldTimes: { title: hiddenAt, body: hiddenAt, secret: hiddenAt },
				...partial
			});
		}

		/** A session whose relay hands out one batch of app notes per download. */
		function sessionWith(...deliveries: Record<string, unknown>[]) {
			let version = 0;
			const client = {
				...mockSyncClient,
				syncDelta: async (cursor: number, uploads: SyncEnvelope[] = []) => {
					uploadedEnvelopes.push(...uploads);
					const next = uploads.length ? undefined : deliveries.shift();
					return {
						cursor: cursor + 1,
						envelopes: next ? [envelopeFor(`v${++version}`, next)] : [],
						conflicts: [],
						hasMore: false,
						reset: false,
						writesAccepted: true
					};
				}
			} as unknown as ScrapscacheSyncClient;
			return new McpSession(client);
		}

		it('lists a hidden note by title with no preview', async () => {
			const session = sessionWith(hiddenNote());

			const hiddenOnly = await session.listNotes({});
			expect(hiddenOnly.notes).toHaveLength(1);
			expect(hiddenOnly.notes[0]).toMatchObject({
				id: 'app-note',
				title: 'Bank things',
				preview: '',
				secret: true
			});
			expect(JSON.stringify(hiddenOnly)).not.toMatch(/hunter2|vault code|rotate/i);

			await session.createNote({ title: 'Plain', body: 'hunter2 in the open' });
			const plain = (await session.listNotes({})).notes.find((note) => note.title === 'Plain')!;
			expect(plain.preview).toBe('hunter2 in the open');
			expect('secret' in plain).toBe(false);
		});

		it('does not search a hidden body, so match counts say nothing about it', async () => {
			const session = sessionWith(hiddenNote());

			for (const query of ['hunter2-9931', 'vault code', 'rotate', 'e v']) {
				expect(await session.searchNotes({ query })).toEqual({
					notes: [],
					total: 0,
					hasMore: false
				});
			}

			await session.createNote({ title: 'Plain', body: 'hunter2 in the open' });
			const byBody = await session.searchNotes({ query: 'hunter2' });
			expect(byBody.total).toBe(1);
			expect(byBody.notes.map((note) => note.title)).toEqual(['Plain']);
			expect((await session.searchNotes({ query: 'hunter2', limit: 1 })).hasMore).toBe(false);

			const byTitle = await session.searchNotes({ query: 'bank' });
			expect(byTitle.total).toBe(1);
			expect(byTitle.notes[0]).toMatchObject({ title: 'Bank things', preview: '', secret: true });
		});

		it('refuses a hidden note through open_note without naming or quoting it', async () => {
			const session = sessionWith(hiddenNote());

			const refusal = await session.callTool('open_note', { id: 'app-note' }).then(
				() => null,
				(err: Error) => err.message
			);
			expect(refusal).toMatch(/open_secret_note/);
			expect(refusal).not.toMatch(/not found/i);
			expect(refusal).not.toMatch(/hunter2|bank things/i);
		});

		it('opens a hidden note through open_secret_note only with its listed title', async () => {
			const session = sessionWith(hiddenNote());

			const opened = await session.callTool('open_secret_note', {
				id: 'app-note',
				title: 'Bank things'
			});
			expect(opened).toMatchObject({
				id: 'app-note',
				title: 'Bank things',
				body: 'the vault code is HUNTER2-9931\n- [ ] rotate',
				checklist: [{ text: 'rotate', checked: false }],
				secret: true
			});
			expect(
				await session.callTool('open_secret_note', { id: 'app-note', title: ' Bank things ' })
			).toMatchObject({ body: 'the vault code is HUNTER2-9931\n- [ ] rotate' });

			for (const args of [
				{ id: 'app-note', title: 'Shopping' },
				{ id: 'app-note', title: 'bank things' },
				{ id: 'app-note', title: '' },
				{ id: 'app-note', title: '   ' },
				{ id: 'app-note', title: 7 },
				{ id: 'app-note' }
			]) {
				const mismatch = await session.callTool('open_secret_note', args).then(
					() => null,
					(err: Error) => err.message
				);
				expect(mismatch).toMatch(/title does not match/);
				expect(mismatch).not.toMatch(/not found/i);
				expect(mismatch).not.toMatch(/hunter2|bank things/i);
			}
			await expect(
				session.callTool('open_secret_note', { id: 'missing', title: 'Bank things' })
			).rejects.toThrow('Note not found with id: missing');
		});

		it('opens an untitled hidden note by the title it is listed under', async () => {
			const session = sessionWith(hiddenNote({ title: '' }));

			expect((await session.listNotes({})).notes[0]).toMatchObject({
				title: 'Untitled',
				preview: '',
				secret: true
			});
			expect(await session.readSecretNote({ id: 'app-note', title: 'Untitled' })).toMatchObject({
				body: 'the vault code is HUNTER2-9931\n- [ ] rotate',
				secret: true
			});
			await expect(session.readSecretNote({ id: 'app-note', title: '' })).rejects.toThrow(
				/title does not match/
			);
		});

		it('lists a hidden note whose title is only spaces as untitled, and opens it by that', async () => {
			const session = sessionWith(hiddenNote({ title: '  ' }));

			const [row] = (await session.listNotes({})).notes;
			expect(row.title).toBe('Untitled');
			expect(
				await session.callTool('open_secret_note', { id: 'app-note', title: row.title })
			).toMatchObject({ body: 'the vault code is HUNTER2-9931\n- [ ] rotate', secret: true });
			for (const args of [
				{ id: 'app-note' },
				{ id: 'app-note', title: '' },
				{ id: 'app-note', title: '  ' }
			]) {
				await expect(session.callTool('open_secret_note', args)).rejects.toThrow(
					/title does not match/
				);
			}
		});

		it.each([true, 1, 'yes', null, 0, '', {}])(
			'keeps a note hidden when its flag is %j',
			async (secret) => {
				const session = sessionWith(hiddenNote({ secret }));

				await expect(session.readNote({ id: 'app-note' })).rejects.toThrow(/open_secret_note/);
				expect((await session.listNotes({})).notes[0]).toMatchObject({
					preview: '',
					secret: true
				});
				expect((await session.searchNotes({ query: 'hunter2' })).total).toBe(0);
				expect((await session.listResources()).resources).toEqual([]);
			}
		);

		it.each([undefined, false])('reads a note whose flag is %j', async (secret) => {
			const session = sessionWith(hiddenNote({ secret }));

			const note = await session.readNote({ id: 'app-note' });
			expect(note.body).toBe('the vault code is HUNTER2-9931\n- [ ] rotate');
			expect('secret' in note).toBe(false);
			const [row] = (await session.listNotes({})).notes;
			expect(row.preview).toContain('HUNTER2-9931');
			expect('secret' in row).toBe(false);
		});

		it('opens a plain note through open_secret_note without the marker', async () => {
			const session = sessionWith(appNote());

			const note = await session.readSecretNote({ id: 'app-note', title: 'Groceries' });
			expect(note.body).toBe('milk');
			expect('secret' in note).toBe(false);
		});

		it('gates an archived hidden note that is opened by id', async () => {
			const session = sessionWith(hiddenNote({ archived: true }));

			expect((await session.listNotes({})).notes).toEqual([]);
			await expect(session.callTool('open_note', { id: 'app-note' })).rejects.toThrow(
				/open_secret_note/
			);
			expect(
				await session.callTool('open_secret_note', { id: 'app-note', title: 'Bank things' })
			).toMatchObject({ archived: true, secret: true });
		});

		it('hides a note from the next call after the app hid it', async () => {
			const session = sessionWith(
				hiddenNote({ secret: undefined, fieldTimes: { title: hiddenAt, body: hiddenAt } }),
				hiddenNote({
					updatedAt: hiddenAt + 1000,
					fieldTimes: { title: hiddenAt, body: hiddenAt, secret: hiddenAt + 1000 }
				})
			);

			expect((await session.readNote({ id: 'app-note' })).body).toContain('HUNTER2-9931');
			await expect(session.readNote({ id: 'app-note' })).rejects.toThrow(/open_secret_note/);
		});

		it('keeps a hidden note out of resources', async () => {
			const session = sessionWith(hiddenNote());

			expect((await session.listResources()).resources).toEqual([]);
			const refusal = await session.readResource('scrapscache://notes/app-note').then(
				() => null,
				(err: Error) => err.message
			);
			expect(refusal).toMatch(/open_secret_note/);
			expect(refusal).not.toMatch(/hunter2|bank things/i);

			await session.createNote({ title: 'Plain', body: 'in the open' });
			expect((await session.listResources()).resources.map((item) => item.name)).toEqual(['Plain']);
		});

		it('keeps the flag and its time when an update edits a hidden note', async () => {
			const session = sessionWith(hiddenNote());

			await session.callTool('update_note', { id: 'app-note', secret: false });
			expect(uploadedEnvelopes).toHaveLength(0);

			const result = await session.updateNote({ id: 'app-note', appendBody: 'x' });
			const written = lastUploadedNote();
			expect(written.secret).toBe(true);
			expect(written.fieldTimes.secret).toBe(hiddenAt);
			expect(written.body).toBe('the vault code is HUNTER2-9931\n- [ ] rotate\nx');
			expect(JSON.stringify(result)).not.toMatch(/hunter2/i);
			await expect(session.readNote({ id: 'app-note' })).rejects.toThrow(/open_secret_note/);
		});

		it('does not rename a hidden note, so the title shown at approval is not the assistant’s', async () => {
			const session = sessionWith(hiddenNote());
			const [listed] = (await session.listNotes({})).notes;

			for (const title of ['Groceries', 'bank things', '']) {
				const refusal = await session
					.callTool('update_note', { id: 'app-note', title, appendBody: 'x', labels: ['New'] })
					.then(
						() => null,
						(err: Error) => err.message
					);
				expect(refusal).toMatch(/title cannot be changed/);
				expect(refusal).not.toMatch(/not found|invalid resource/i);
				expect(refusal).not.toMatch(/hunter2|bank things/i);
			}
			expect(uploadedEnvelopes).toHaveLength(0);
			expect((await session.listLabels()).labels).toEqual([]);
			expect((await session.listNotes({})).notes).toEqual([listed]);
			await expect(
				session.callTool('open_secret_note', { id: 'app-note', title: 'Groceries' })
			).rejects.toThrow(/title does not match/);

			// A client that sends the title back with every update still edits the rest.
			await session.callTool('update_note', {
				id: 'app-note',
				title: 'Bank things',
				appendBody: 'x',
				pinned: true
			});
			const written = lastUploadedNote();
			expect(written).toMatchObject({
				title: 'Bank things',
				body: 'the vault code is HUNTER2-9931\n- [ ] rotate\nx',
				pinned: true,
				secret: true
			});
			expect(written.fieldTimes.title).toBe(hiddenAt);

			// Spaces around a stored title are not listed, so they are neither asked for nor shown.
			const spaced = sessionWith(hiddenNote({ title: ' Bank things  ' }));
			expect((await spaced.listNotes({})).notes[0].title).toBe('Bank things');
			await expect(
				spaced.callTool('update_note', { id: 'app-note', title: ' Bank things  ' })
			).resolves.toMatchObject({ note: { title: 'Bank things' } });
			expect(
				await spaced.callTool('update_note', {
					id: 'app-note',
					title: 'Bank things',
					appendBody: 'x'
				})
			).toMatchObject({ note: { title: 'Bank things' } });
			expect(lastUploadedNote().title).toBe(' Bank things  ');
			const untitled = sessionWith(hiddenNote({ title: '' }));
			await untitled.callTool('update_note', { id: 'app-note', title: 'Untitled', pinned: true });
			expect(lastUploadedNote()).toMatchObject({ title: '', pinned: true });

			const plain = sessionWith(appNote());
			await plain.callTool('update_note', { id: 'app-note', title: 'Shopping' });
			expect(lastUploadedNote().title).toBe('Shopping');
		});

		it('does not tick a hidden checklist by text, whether or not the guess is a line of it', async () => {
			const session = sessionWith(hiddenNote());
			const [listed] = (await session.listNotes({})).notes;

			const refusals: (string | null)[] = [];
			for (const args of [
				{ toggleChecklistItems: ['rotate'] },
				{ toggleChecklistItems: ['no such line'] },
				{ toggleChecklistItems: ['rotate'], appendBody: 'x' }
			]) {
				refusals.push(
					await session.callTool('update_note', { id: 'app-note', ...args }).then(
						() => null,
						(err: Error) => err.message
					)
				);
				expect(uploadedEnvelopes).toHaveLength(0);
				expect((await session.listNotes({})).notes).toEqual([listed]);
			}
			expect(refusals[0]).toMatch(/cannot be ticked by text/);
			expect(refusals[0]).toMatch(/tick it in the app/);
			expect(refusals[0]).not.toMatch(/not found|invalid resource/i);
			expect(refusals[0]).not.toMatch(/hunter2|rotate|bank things/i);
			expect(refusals).toEqual([refusals[0], refusals[0], refusals[0]]);

			// Items can still be added; the app ticks them.
			await session.callTool('update_note', { id: 'app-note', appendChecklistItems: ['file it'] });
			expect(lastUploadedNote()).toMatchObject({
				body: 'the vault code is HUNTER2-9931\n- [ ] rotate\n- [ ] file it',
				secret: true
			});

			const plain = sessionWith(appNote({ body: '- [ ] rotate' }));
			await plain.callTool('update_note', { id: 'app-note', toggleChecklistItems: ['rotate'] });
			expect(lastUploadedNote().body).toBe('- [x] rotate');
		});

		it('does not replace the text of a hidden note, whether or not the guess is its text', async () => {
			const session = sessionWith(hiddenNote());
			const [listed] = (await session.listNotes({})).notes;
			// Not even once it was opened: what was shown then may not be what it holds now.
			await session.readSecretNote({ id: 'app-note', title: 'Bank things' });

			const refusals: (string | null)[] = [];
			for (const body of ['the vault code is HUNTER2-9931\n- [ ] rotate', 'a wrong guess']) {
				refusals.push(
					await session.callTool('update_note', { id: 'app-note', body, pinned: true }).then(
						() => null,
						(err: Error) => err.message
					)
				);
			}
			expect(refusals[0]).toMatch(/text cannot be replaced/);
			expect(refusals[0]).not.toMatch(/not found|invalid resource/i);
			expect(refusals[0]).not.toMatch(/hunter2|rotate|bank things/i);
			expect(refusals[1]).toBe(refusals[0]);
			expect(uploadedEnvelopes).toHaveLength(0);
			expect((await session.listNotes({})).notes).toEqual([listed]);

			await session.callTool('update_note', { id: 'app-note', appendBody: 'more' });
			expect(lastUploadedNote()).toMatchObject({
				body: 'the vault code is HUNTER2-9931\n- [ ] rotate\nmore',
				secret: true
			});

			const plain = sessionWith(appNote());
			await plain.callTool('update_note', { id: 'app-note', body: 'oat milk' });
			expect(lastUploadedNote().body).toBe('oat milk');
		});

		it('refuses text that is not text the same way, whatever a hidden note holds', async () => {
			const refusals: (string | null)[] = [];
			for (const body of ['', 'the vault code is HUNTER2-9931']) {
				for (const args of [{ body: 5 }, { body: ['d'] }, { body: null }, { appendBody: 5 }]) {
					const session = sessionWith(hiddenNote({ body }));
					refusals.push(
						await session.callTool('update_note', { id: 'app-note', ...args }).then(
							() => null,
							(err: Error) => err.message
						)
					);
					expect(uploadedEnvelopes).toHaveLength(0);
				}
			}
			expect(refusals.slice(0, 4)).toEqual([
				'body must be text.',
				'body must be text.',
				'body must be text.',
				'appendBody must be text.'
			]);
			expect(refusals.slice(4)).toEqual(refusals.slice(0, 4));
		});

		it('does not let create_note hide a note', async () => {
			const session = sessionWith();

			await session.callTool('create_note', { title: 'n', secret: true });
			expect(lastUploadedNote().secret).toBeUndefined();
		});
	});
});
