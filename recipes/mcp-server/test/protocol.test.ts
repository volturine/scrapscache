import { describe, expect, it, vi } from 'vitest';
import { bytesToBase64Url, computeSlot, encryptSyncPayload, randomBytes } from '../src/crypto.js';
import { McpSession } from '../src/engine.js';
import { handleJsonRpcMessage } from '../src/protocol.js';
import type { ScrapscacheSyncClient } from '../src/syncClient.js';

function sessionWithToolResult(toolResult: unknown, workspaceCount = 1) {
	return {
		touch: vi.fn(),
		getWorkspaceCount: () => workspaceCount,
		runExclusive: async <T>(operation: () => Promise<T>) => operation(),
		callTool: vi.fn().mockResolvedValue(toolResult),
		listResources: async () => ({ resources: [] }),
		readResource: async () => ({})
	};
}

describe('MCP JSON-RPC tool results', () => {
	it('advertises one canonical tool per action and only exposes workspace for multi-workspace grants', async () => {
		for (const workspaceCount of [1, 2, 1]) {
			const response = await handleJsonRpcMessage(sessionWithToolResult({}, workspaceCount), {
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/list'
			});
			const tools = (
				response as {
					result: {
						tools: Array<{
							name: string;
							inputSchema: { properties: Record<string, unknown>; required?: string[] };
							annotations?: { readOnlyHint?: boolean };
							outputSchema?: object;
							_meta?: Record<string, unknown>;
						}>;
					};
				}
			).result.tools;
			const names = tools.map((tool) => tool.name);
			expect(names).toContain('open_note');
			expect(names).not.toContain('read_note');
			expect(names).not.toContain('list_recent_notes');
			expect(
				tools.find((tool) => tool.name === 'open_note')?.inputSchema.properties
			).toHaveProperty('id');
			expect(
				'workspace' in tools.find((tool) => tool.name === 'open_note')!.inputSchema.properties
			).toBe(workspaceCount > 1);
			expect(tools.find((tool) => tool.name === 'search_notes')?.annotations?.readOnlyHint).toBe(
				true
			);
			expect(tools.find((tool) => tool.name === 'search_notes')?.outputSchema).toBeDefined();
			expect(tools.find((tool) => tool.name === 'create_note')?.inputSchema.required).toEqual(
				workspaceCount > 1 ? ['workspace'] : undefined
			);

			// The one way to a hidden note's body is a tool clients ask before running.
			const openSecret = tools.find((tool) => tool.name === 'open_secret_note')!;
			expect(openSecret.annotations).toEqual({
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true
			});
			expect(openSecret._meta).toEqual({ 'anthropic/requiresUserInteraction': true });
			expect(openSecret.inputSchema.required).toEqual(['id', 'title']);
			expect('workspace' in openSecret.inputSchema.properties).toBe(workspaceCount > 1);
			expect(openSecret.outputSchema).toEqual(
				tools.find((tool) => tool.name === 'open_note')?.outputSchema
			);
			for (const name of ['search_notes', 'list_notes', 'open_note']) {
				expect(tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint).toBe(true);
			}
			for (const tool of tools) {
				expect(tool.inputSchema.properties).not.toHaveProperty('secret');
				if (tool.name !== 'open_secret_note') expect(tool._meta).toBeUndefined();
			}
		}
	});

	it('tells the client how hidden notes are read', async () => {
		const response = await handleJsonRpcMessage(sessionWithToolResult({}), {
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: { protocolVersion: '2025-11-25' }
		});
		const { instructions } = (response as { result: { instructions: string } }).result;
		expect(instructions).toContain('open_secret_note');
		expect(instructions).toContain('"secret": true');
	});

	it('returns a refused read as a tool error without structured content', async () => {
		const session = sessionWithToolResult({});
		session.callTool.mockRejectedValue(new Error('call open_secret_note instead'));

		const response = await handleJsonRpcMessage(session, {
			jsonrpc: '2.0',
			id: 3,
			method: 'tools/call',
			params: { name: 'open_note', arguments: { id: 'note-1' } }
		});
		const result = (response as { result: Record<string, unknown> }).result;
		expect(result.isError).toBe(true);
		expect((result.content as [{ text: string }])[0].text).toContain('open_secret_note');
		expect(result).not.toHaveProperty('structuredContent');
	});

	it('returns structured data and text fallback for a successful tool call', async () => {
		const note = { id: 'note-1', title: 'Example', body: 'Hello', checklist: [], labels: [] };
		const response = await handleJsonRpcMessage(sessionWithToolResult(note), {
			jsonrpc: '2.0',
			id: 2,
			method: 'tools/call',
			params: { name: 'open_note', arguments: { id: 'note-1' } }
		});
		const result = (
			response as {
				result: { structuredContent: unknown; content: [{ text: string }]; isError: boolean };
			}
		).result;
		expect(result.structuredContent).toEqual(note);
		expect(JSON.parse(result.content[0].text)).toEqual(note);
		expect(result.isError).toBe(false);
	});

	it('marks partial workspace failures as tool errors', async () => {
		const session = sessionWithToolResult({
			notes: [],
			total: 0,
			workspaces: [{ workspace: 'Ready', noteCount: 0 }],
			errors: [{ workspace: 'Unavailable', error: 'account not found' }]
		});

		const response = await handleJsonRpcMessage(session, {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'list_notes', arguments: {} }
		});
		const result = (response as { result: { isError: boolean; content: [{ text: string }] } })
			.result;

		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain('Unavailable');
	});
});

describe('a hidden note through the JSON-RPC handler', () => {
	const body = 'the vault code is HUNTER2-9931\n- [ ] rotate';
	const noteText = /hunter2|vault code|rotate/i;

	function sessionWithHiddenNote(uploads: unknown[] = []) {
		const syncKey = bytesToBase64Url(randomBytes(32));
		const at = Date.now() - 60_000;
		const slot = computeSlot(syncKey, 'note:hidden-note');
		const value = {
			id: 'hidden-note',
			title: 'Bank things',
			body,
			secret: true,
			labels: [],
			color: 'default',
			pinned: false,
			archived: false,
			trashed: false,
			trashedAt: null,
			reminder: null,
			createdAt: at,
			updatedAt: at,
			fieldTimes: { title: at, body: at, secret: at }
		};
		const envelope = {
			id: 'v1',
			slot,
			ciphertext: encryptSyncPayload(syncKey, { kind: 'note', value }, slot),
			expectedId: null
		};
		const client = {
			getAccountId: () => 'test_account_id',
			getSyncKey: () => syncKey,
			syncDelta: async (cursor: number, sent: unknown[] = []) => {
				uploads.push(...sent);
				return {
					cursor: cursor + 1,
					envelopes: cursor === 0 ? [envelope] : [],
					conflicts: [],
					hasMore: false,
					reset: false,
					writesAccepted: true
				};
			},
			putReminderWakes: async () => true
		} as unknown as ScrapscacheSyncClient;
		return new McpSession(client);
	}

	type ToolCallResult = {
		isError: boolean;
		content: [{ text: string }];
		structuredContent?: Record<string, unknown>;
	};

	async function request(session: McpSession, method: string, params?: Record<string, unknown>) {
		return (await handleJsonRpcMessage(session, { jsonrpc: '2.0', id: 1, method, params })) as {
			result?: unknown;
			error?: { code: number; message: string };
		};
	}

	async function callTool(session: McpSession, name: string, args: Record<string, unknown>) {
		const response = await request(session, 'tools/call', { name, arguments: args });
		return response.result as ToolCallResult;
	}

	it('lists and searches it by title only', async () => {
		const session = sessionWithHiddenNote();

		const listed = await callTool(session, 'list_notes', {});
		expect(listed.isError).toBe(false);
		expect(listed.structuredContent).toMatchObject({
			notes: [{ id: 'hidden-note', title: 'Bank things', preview: '', secret: true }],
			total: 1
		});
		expect(JSON.stringify(listed)).not.toMatch(noteText);

		const byBody = await callTool(session, 'search_notes', { query: 'hunter2-9931' });
		expect(byBody.structuredContent).toEqual({ notes: [], total: 0, hasMore: false });
		const byTitle = await callTool(session, 'search_notes', { query: 'bank' });
		expect(byTitle.structuredContent).toMatchObject({ total: 1 });
		expect(JSON.stringify(byTitle)).not.toMatch(noteText);
	});

	it('refuses it through open_note and names the tool that reads it', async () => {
		const refused = await callTool(sessionWithHiddenNote(), 'open_note', { id: 'hidden-note' });

		expect(refused.isError).toBe(true);
		expect(refused).not.toHaveProperty('structuredContent');
		expect(refused.content[0].text).toContain('open_secret_note');
		expect(JSON.stringify(refused)).not.toMatch(noteText);
		expect(JSON.stringify(refused)).not.toContain('Bank things');
	});

	it('returns it through open_secret_note when the title matches', async () => {
		const session = sessionWithHiddenNote();

		const opened = await callTool(session, 'open_secret_note', {
			id: 'hidden-note',
			title: 'Bank things'
		});
		expect(opened.isError).toBe(false);
		expect(opened.structuredContent).toMatchObject({
			id: 'hidden-note',
			title: 'Bank things',
			body,
			checklist: [{ text: 'rotate', checked: false }],
			secret: true
		});

		const mismatch = await callTool(session, 'open_secret_note', {
			id: 'hidden-note',
			title: 'Shopping'
		});
		expect(mismatch.isError).toBe(true);
		expect(mismatch).not.toHaveProperty('structuredContent');
		expect(mismatch.content[0].text).toContain('title does not match');
		expect(JSON.stringify(mismatch)).not.toMatch(noteText);
		expect(JSON.stringify(mismatch)).not.toContain('Bank things');
	});

	it('refuses update_note a new title or a tick by text, and uploads nothing', async () => {
		const uploads: unknown[] = [];
		const session = sessionWithHiddenNote(uploads);
		const listed = (await callTool(session, 'list_notes', {})).structuredContent;

		const renamed = await callTool(session, 'update_note', {
			id: 'hidden-note',
			title: 'Groceries'
		});
		const ticked = await callTool(session, 'update_note', {
			id: 'hidden-note',
			toggleChecklistItems: ['rotate']
		});
		const missed = await callTool(session, 'update_note', {
			id: 'hidden-note',
			toggleChecklistItems: ['no such line']
		});

		expect(renamed.content[0].text).toContain('title cannot be changed');
		expect(ticked.content[0].text).toContain('cannot be ticked by text');
		expect(missed).toEqual(ticked);
		for (const refused of [renamed, ticked]) {
			expect(refused.isError).toBe(true);
			expect(refused).not.toHaveProperty('structuredContent');
			expect(JSON.stringify(refused)).not.toMatch(noteText);
			expect(JSON.stringify(refused)).not.toContain('Bank things');
		}
		expect(uploads).toEqual([]);
		expect((await callTool(session, 'list_notes', {})).structuredContent).toEqual(listed);

		const opened = await callTool(session, 'open_secret_note', {
			id: 'hidden-note',
			title: 'Groceries'
		});
		expect(opened.isError).toBe(true);
		expect(opened.content[0].text).toContain('title does not match');
	});

	it('leaves it out of resources and refuses to read it as one', async () => {
		const session = sessionWithHiddenNote();

		expect((await request(session, 'resources/list')).result).toEqual({ resources: [] });

		const read = await request(session, 'resources/read', {
			uri: 'scrapscache://notes/hidden-note'
		});
		expect(read.result).toBeUndefined();
		expect(read.error?.code).toBe(-32603);
		expect(read.error?.message).toContain('open_secret_note');
		expect(JSON.stringify(read)).not.toMatch(noteText);
		expect(JSON.stringify(read)).not.toContain('Bank things');
	});
});
