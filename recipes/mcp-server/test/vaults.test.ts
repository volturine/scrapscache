import { describe, expect, it, vi } from 'vitest';
import { computeSlot, encryptSyncPayload, randomBytes } from '../src/crypto.js';
import { bytesToBase64url } from '../../../src/lib/model/base64url.js';
import { McpSession } from '../src/engine.js';
import { ScrapscacheSyncClient, type SyncEnvelope } from '../src/syncClient.js';
import { VaultSession } from '../src/vaults.js';

function workspace(name: string) {
	const syncKey = bytesToBase64url(randomBytes(32));
	return {
		name,
		syncKey,
		accountId: 'account-' + name.toLowerCase()
	};
}

/** Note `x` as the relay delivers it to the workspace that owns `syncKey`. */
function noteEnvelope(syncKey: string, fields: Record<string, unknown>): SyncEnvelope {
	const at = Date.now() - 60_000;
	const slot = computeSlot(syncKey, 'note:x');
	const value = {
		id: 'x',
		title: '',
		body: '',
		labels: [],
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		reminder: null,
		createdAt: at,
		updatedAt: at,
		fieldTimes: { title: at, body: at, secret: at },
		...fields
	};
	return {
		id: 'v1',
		slot,
		ciphertext: encryptSyncPayload(syncKey, { kind: 'note', value }, slot),
		expectedId: null
	};
}

describe('multi-workspace MCP sessions', () => {
	it('lists the names in a multi-workspace grant without contacting the relay', async () => {
		const session = new VaultSession('https://scrapscache.example', [
			workspace('Personal'),
			workspace('Work')
		]);

		expect(await session.callTool('list_workspaces', {})).toEqual({
			workspaces: [{ workspace: 'Personal' }, { workspace: 'Work' }]
		});
	});

	it('fails instead of returning an empty result when every workspace is unavailable', async () => {
		const session = new VaultSession('https://scrapscache.example', [
			workspace('Personal'),
			workspace('Work')
		]);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('account not found', { status: 404 }))
		);

		await expect(session.callTool('list_notes', {})).rejects.toThrow(
			'No granted workspaces are available'
		);
	});

	it('reports the total across workspaces while limiting the combined results', async () => {
		const session = new VaultSession('https://scrapscache.example', [
			workspace('Personal'),
			workspace('Work')
		]);
		let calls = 0;
		const mock = vi.spyOn(McpSession.prototype, 'callTool').mockImplementation(async () => {
			calls++;
			return {
				notes: [{ id: `note-${calls}`, title: `Note ${calls}`, updatedAt: '2026-09-22' }],
				total: 3,
				hasMore: true
			};
		});
		try {
			const result = (await session.callTool('list_notes', { limit: 1 })) as {
				notes: Array<{ workspace: string }>;
				total: number;
				hasMore: boolean;
				workspaces: Array<{ workspace: string; noteCount: number }>;
			};
			expect(result.notes).toHaveLength(1);
			expect(result.total).toBe(6);
			expect(result.hasMore).toBe(true);
			expect(result.notes[0].workspace).toBeTruthy();
			expect(result.workspaces.map((item) => item.noteCount)).toEqual([3, 3]);
		} finally {
			mock.mockRestore();
		}
	});

	it('passes on the refusal for a hidden note instead of reporting it missing', async () => {
		const personal = workspace('Personal');
		const work = workspace('Work');
		const session = new VaultSession('https://scrapscache.example', [personal, work]);
		const hidden = noteEnvelope(work.syncKey, {
			title: 'Bank things',
			body: 'the vault code is HUNTER2-9931',
			secret: true
		});
		const relay = vi
			.spyOn(ScrapscacheSyncClient.prototype, 'syncDelta')
			.mockImplementation(async function (this: ScrapscacheSyncClient, cursor: number) {
				return {
					cursor: cursor + 1,
					envelopes: this.getSyncKey() === work.syncKey && cursor === 0 ? [hidden] : [],
					conflicts: [],
					hasMore: false,
					reset: false,
					writesAccepted: true
				};
			});
		try {
			const refusal = await session.callTool('open_note', { id: 'x' }).then(
				() => null,
				(err: Error) => err.message
			);
			expect(refusal).toMatch(/open_secret_note/);
			expect(refusal).not.toMatch(/not found/i);
			expect(refusal).not.toMatch(/hunter2|bank things/i);

			expect(
				await session.callTool('open_secret_note', { id: 'x', title: 'Bank things' })
			).toMatchObject({
				body: 'the vault code is HUNTER2-9931',
				secret: true,
				workspace: 'Work'
			});
			await expect(
				session.callTool('open_secret_note', { id: 'x', title: 'Shopping' })
			).rejects.toThrow(/title does not match/);

			await expect(
				session.callTool('update_note', { id: 'x', toggleChecklistItems: ['no such line'] })
			).rejects.toThrow(/cannot be ticked by text/);
			await expect(
				session.callTool('update_note', { id: 'x', title: 'Groceries' })
			).rejects.toThrow(/title cannot be changed/);

			expect(await session.listResources()).toEqual({ resources: [] });
			for (const uri of ['scrapscache://notes/x', 'scrapscache://workspace/Work/notes/x']) {
				await expect(session.readResource(uri)).rejects.toThrow(/open_secret_note/);
			}
		} finally {
			relay.mockRestore();
		}
	});

	it('writes nothing when the note id is in more than one workspace', async () => {
		const session = new VaultSession('https://scrapscache.example', [
			workspace('Personal'),
			workspace('Work')
		]);
		const uploads: SyncEnvelope[] = [];
		const relay = vi
			.spyOn(ScrapscacheSyncClient.prototype, 'syncDelta')
			.mockImplementation(async function (
				this: ScrapscacheSyncClient,
				cursor: number,
				sent: SyncEnvelope[] = []
			) {
				uploads.push(...sent);
				return {
					cursor: cursor + 1,
					envelopes: cursor === 0 ? [noteEnvelope(this.getSyncKey(), { body: 'b' })] : [],
					conflicts: [],
					hasMore: false,
					reset: false,
					writesAccepted: true
				};
			});
		try {
			await expect(session.callTool('update_note', { id: 'x', appendBody: 'z' })).rejects.toThrow(
				'exists in Personal, Work. Pass workspace.'
			);
			expect(uploads).toEqual([]);
			await expect(session.readResource('scrapscache://notes/x')).rejects.toThrow(
				'exists in Personal, Work. Use a workspace URI.'
			);
		} finally {
			relay.mockRestore();
		}
	});

	it('names an unavailable workspace instead of calling the note missing', async () => {
		const personal = workspace('Personal');
		const work = workspace('Work');
		const session = new VaultSession('https://scrapscache.example', [personal, work]);
		let workHasNote = false;
		const relay = vi
			.spyOn(ScrapscacheSyncClient.prototype, 'syncDelta')
			.mockImplementation(async function (this: ScrapscacheSyncClient, cursor: number) {
				if (this.getSyncKey() === personal.syncKey) throw new Error('Sync account not found');
				return {
					cursor: cursor + 1,
					envelopes: workHasNote ? [noteEnvelope(work.syncKey, { body: 'b' })] : [],
					conflicts: [],
					hasMore: false,
					reset: false,
					writesAccepted: true
				};
			});
		try {
			const unavailable = 'Personal: Sync account not found';
			await expect(session.callTool('open_note', { id: 'x' })).rejects.toThrow(unavailable);
			await expect(session.readResource('scrapscache://notes/x')).rejects.toThrow(unavailable);

			workHasNote = true;
			expect(await session.callTool('open_note', { id: 'x' })).toMatchObject({
				body: 'b',
				workspace: 'Work'
			});
			// The unreachable workspace may hold the note as well: only a read may guess.
			await expect(session.callTool('update_note', { id: 'x', appendBody: 'z' })).rejects.toThrow(
				unavailable
			);
			expect(
				await session.callTool('update_note', { id: 'x', appendBody: 'z', workspace: 'Work' })
			).toMatchObject({ workspace: 'Work' });
		} finally {
			relay.mockRestore();
		}
	});

	it('keeps the hidden marker on rows combined across workspaces', async () => {
		const session = new VaultSession('https://scrapscache.example', [
			workspace('Personal'),
			workspace('Work')
		]);
		const row = {
			id: 'x',
			title: 'Bank things',
			preview: '',
			secret: true,
			updatedAt: '2026-09-22'
		};
		const mock = vi
			.spyOn(McpSession.prototype, 'callTool')
			.mockImplementation(async () => ({ notes: [row], total: 1, hasMore: false }));
		try {
			const result = (await session.callTool('list_notes', {})) as { notes: unknown[] };
			expect(result.notes).toEqual([
				{ ...row, workspace: 'Personal' },
				{ ...row, workspace: 'Work' }
			]);
		} finally {
			mock.mockRestore();
		}
	});
});
