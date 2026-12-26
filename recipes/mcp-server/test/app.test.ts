import { describe, expect, it } from 'vitest';
import { MAX_HTTP_BODY_BYTES, McpApp } from '../src/app.js';
import { TokenStore, type ResolvedAccount } from '../src/tokenStore.js';
import { OAuthManager } from '../src/oauth.js';
import {
	bytesToBase64Url,
	identityFromSyncKey,
	randomBytes,
	sha256,
	sha256Base64Url
} from '../src/crypto.js';

describe('MCP App HTTP endpoints and JSON-RPC dispatch', () => {
	const syncKey = bytesToBase64Url(randomBytes(32));
	const bearerToken = 'test-static-bearer-token';

	const oauthManager = new OAuthManager('test-mcp-secret-012345678901234567890123456789');
	const tokenStore = new TokenStore(oauthManager, {
		syncKey,
		bearerToken
	});

	const app = new McpApp({
		scrapscacheUrl: 'https://scrapscache.com',
		tokenStore
	});

	it('responds to CORS preflight options request', async () => {
		const req = new Request('http://localhost:3001/mcp', {
			method: 'OPTIONS'
		});
		const res = await app.handleRequest(req);
		expect(res.status).toBe(204);
		expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
	});

	it('responds to /health check', async () => {
		const req = new Request('http://localhost:3001/health');
		const res = await app.handleRequest(req);
		expect(res.status).toBe(200);
		const data = (await res.json()) as { status: string };
		expect(data.status).toBe('healthy');
	});

	it('serves RFC 8414 OAuth authorization server metadata', async () => {
		const req = new Request('http://localhost:3001/.well-known/oauth-authorization-server');
		const res = await app.handleRequest(req);
		expect(res.status).toBe(200);
		const data = (await res.json()) as { issuer: string; token_endpoint: string };
		expect(data.issuer).toBe('http://localhost:3001');
		expect(data.token_endpoint).toBe('http://localhost:3001/oauth/token');
	});

	it('serves /oauth/callback with hash-pinned CSP and defensive security headers', async () => {
		const req = new Request('http://localhost:3001/oauth/callback');
		const res = await app.handleRequest(req);
		expect(res.status).toBe(200);
		expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
		expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
		expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
		expect(res.headers.get('X-Frame-Options')).toBe('DENY');
		expect(res.headers.get('Cache-Control')).toBe('no-store');
		expect(res.headers.get('Pragma')).toBe('no-cache');

		const html = await res.text();
		expect(html).not.toContain('style=');
		const styleBody = html.split('<style>')[1]?.split('</style>')[0];
		const scriptBody = html.split('<script>')[1]?.split('</script>')[0];
		expect(styleBody).toBeDefined();
		expect(scriptBody).toBeDefined();

		const toBase64 = (bytes: Uint8Array) =>
			btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
		const expectedStyleHash = toBase64(sha256(styleBody!));
		const expectedScriptHash = toBase64(sha256(scriptBody!));

		const csp = res.headers.get('Content-Security-Policy') || '';
		expect(csp).not.toContain('unsafe-inline');
		expect(csp).toBe(
			`default-src 'none'; script-src 'sha256-${expectedScriptHash}'; style-src 'sha256-${expectedStyleHash}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
		);
	});

	it('stores only 32-byte SHA-256 digests for static tokens and compares in constant time', async () => {
		const friendSyncKeyA = bytesToBase64Url(randomBytes(32));
		const friendSyncKeyB = bytesToBase64Url(randomBytes(32));
		const overrideSyncKey = bytesToBase64Url(randomBytes(32));
		const store = new TokenStore(oauthManager, {
			syncKey,
			bearerToken: 'single-user-secret-token',
			friendsTokensJson: JSON.stringify({
				'friend-token-a': friendSyncKeyA,
				'duplicate-token': friendSyncKeyA
			}),
			friendsTokensPairs: `friend-token-b:${friendSyncKeyB},duplicate-token:${overrideSyncKey}`
		});

		const internalEntries = (
			store as unknown as {
				staticTokens: Array<{ tokenDigest: Uint8Array; account: ResolvedAccount }>;
			}
		).staticTokens;
		expect(internalEntries).toHaveLength(4);
		expect(internalEntries.map((entry) => entry.tokenDigest)).toEqual([
			sha256('single-user-secret-token'),
			sha256('friend-token-a'),
			sha256('duplicate-token'),
			sha256('friend-token-b')
		]);

		expect(await store.resolveToken('single-user-secret-token')).toEqual({
			accountId: identityFromSyncKey(syncKey).accountId,
			syncKey
		});
		expect(await store.resolveToken('friend-token-a')).toEqual({
			accountId: identityFromSyncKey(friendSyncKeyA).accountId,
			syncKey: friendSyncKeyA
		});
		expect(await store.resolveToken('friend-token-b')).toEqual({
			accountId: identityFromSyncKey(friendSyncKeyB).accountId,
			syncKey: friendSyncKeyB
		});
		// Duplicate token across friendsTokensJson and friendsTokensPairs updates in place.
		expect(await store.resolveToken('duplicate-token')).toEqual({
			accountId: identityFromSyncKey(overrideSyncKey).accountId,
			syncKey: overrideSyncKey
		});
		// Same-length wrong token, prefix of valid token, and valid token as prefix all fail.
		expect(await store.resolveToken('single-user-secret-tokeN')).toBeNull();
		expect(await store.resolveToken('single-user-secret')).toBeNull();
		expect(await store.resolveToken('single-user-secret-token-extra')).toBeNull();
	});

	it('rejects unauthenticated MCP requests with 401', async () => {
		const req = new Request('http://localhost:3001/mcp', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
		});
		const res = await app.handleRequest(req);
		expect(res.status).toBe(401);
		expect(res.headers.get('WWW-Authenticate')).toContain('Bearer');
	});

	it('rejects bearer tokens supplied in the query string', async () => {
		const req = new Request(`http://localhost:3001/mcp?token=${bearerToken}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
		});
		const res = await app.handleRequest(req);
		expect(res.status).toBe(401);
	});

	it('rejects oversized MCP request bodies before dispatch', async () => {
		const req = new Request('http://localhost:3001/mcp', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${bearerToken}`
			},
			body: JSON.stringify({ payload: 'x'.repeat(MAX_HTTP_BODY_BYTES) })
		});
		const res = await app.handleRequest(req);
		expect(res.status).toBe(413);
	});

	it('accepts authenticated MCP requests via Bearer token and responds to JSON-RPC', async () => {
		// Test initialize
		const initReq = new Request('http://localhost:3001/mcp', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${bearerToken}`
			},
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 1,
				method: 'initialize',
				params: { protocolVersion: '2025-11-25' }
			})
		});
		const initRes = await app.handleRequest(initReq);
		expect(initRes.status).toBe(200);
		const initData = (await initRes.json()) as {
			result: { serverInfo: { name: string }; capabilities: { tools: object } };
		};
		expect(initData.result.serverInfo.name).toBe('scrapscache-mcp-selfhosted');
		expect(initData.result.capabilities.tools).toBeDefined();

		// Test tools/list
		const toolsReq = new Request('http://localhost:3001/mcp', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${bearerToken}`
			},
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 2,
				method: 'tools/list'
			})
		});
		const toolsRes = await app.handleRequest(toolsReq);
		expect(toolsRes.status).toBe(200);
		const toolsData = (await toolsRes.json()) as {
			result: {
				tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }>;
			};
		};
		const toolNames = toolsData.result.tools.map((t) => t.name);
		expect(toolNames).toContain('search_notes');
		expect(toolNames).toContain('create_note');
		expect(toolNames).toContain('open_note');
		expect(toolNames).toContain('open_secret_note');
		expect(toolNames).toContain('update_note');
		expect(toolNames).toContain('list_labels');
		expect(toolNames).toContain('list_workspaces');
		expect(
			toolsData.result.tools.find((tool) => tool.name === 'open_note')?.inputSchema.properties
		).not.toHaveProperty('workspace');

		const callRes = await app.handleRequest(
			new Request('http://localhost:3001/mcp', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${bearerToken}`
				},
				body: JSON.stringify({
					jsonrpc: '2.0',
					id: 3,
					method: 'tools/call',
					params: { name: 'list_workspaces', arguments: {} }
				})
			})
		);
		expect(callRes.status).toBe(200);
		const callData = (await callRes.json()) as {
			result: { structuredContent: unknown; content: [{ text: string }] };
		};
		expect(callData.result.structuredContent).toEqual({
			workspaces: [{ workspace: 'Workspace' }]
		});
		expect(JSON.parse(callData.result.content[0].text)).toEqual(callData.result.structuredContent);
		expect(JSON.stringify(callData)).not.toContain(syncKey);
	});

	it('redirects OAuth authorization to the authenticated Scraps Cache handshake', async () => {
		const verifier = 'my-verifier-12345678901234567890123456789012345';
		const challenge = sha256Base64Url(verifier);

		const req = new Request(
			`http://localhost:3001/oauth/authorize?client_id=claude&redirect_uri=https://claude.ai/api/mcp/auth_callback&response_type=code&state=xyz&code_challenge=${challenge}&code_challenge_method=S256`
		);
		const res = await app.handleRequest(req);
		expect(res.status).toBe(302);
		expect(res.headers.get('Location')).toContain('https://scrapscache.com/mcp/authorize');
	});
});

describe('OAuth authorize across isolated workers', () => {
	const secret = 'grok-dev-worker-secret';
	const grokRedirect = 'https://grok.com/connectors-oauth-exchange-code/';
	const challenge = 'm2LSleqpoW4pmF1gZSzdRMXkDhRkoIfc_ITJDrFi_SY';

	function isolatedApp(oauthSecret: string) {
		return new McpApp({
			scrapscacheUrl: 'https://dev.scrapscache.com',
			tokenStore: new TokenStore(new OAuthManager(oauthSecret))
		});
	}

	it('accepts Grok’s cached dynamic client_id on an isolate that never registered it', async () => {
		const url = new URL('http://localhost:3001/oauth/authorize');
		url.searchParams.set('response_type', 'code');
		url.searchParams.set('client_id', 'client_E11z-0dUQT9u');
		url.searchParams.set('redirect_uri', grokRedirect);
		url.searchParams.set(
			'state',
			'264db41a296be048f39b0bc6405abf4c95714ca3846a567494fd3293e825b37b'
		);
		url.searchParams.set('code_challenge', challenge);
		url.searchParams.set('code_challenge_method', 'S256');

		const res = await isolatedApp(secret).handleRequest(new Request(url));
		expect(res.status).toBe(302);
		expect(res.headers.get('Location') || '').toContain(
			'https://dev.scrapscache.com/mcp/authorize'
		);
	});

	it('authorizes a client registered on a different instance that shares MCP_SECRET', async () => {
		const registrar = isolatedApp(secret);
		const authorizer = isolatedApp(secret);
		const reg = await registrar.handleRequest(
			new Request('http://localhost:3001/oauth/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					client_name: 'Cursor',
					redirect_uris: ['https://cursor.com/oauth/callback']
				})
			})
		);
		expect(reg.status).toBe(201);
		const body = (await reg.json()) as { client_id: string };

		const url = new URL('http://localhost:3001/oauth/authorize');
		url.searchParams.set('response_type', 'code');
		url.searchParams.set('client_id', body.client_id);
		url.searchParams.set('redirect_uri', 'https://cursor.com/oauth/callback');
		url.searchParams.set('state', 'abc');
		url.searchParams.set('code_challenge', challenge);
		url.searchParams.set('code_challenge_method', 'S256');

		const res = await authorizer.handleRequest(new Request(url));
		expect(res.status).toBe(302);
		expect(res.headers.get('Location') || '').toContain(
			'https://dev.scrapscache.com/mcp/authorize'
		);
	});

	it('authorizes every client it registers and refuses the rest at registration', async () => {
		const instance = isolatedApp(secret);
		const register = (redirectUris: string[]) =>
			instance.handleRequest(
				new Request('http://localhost:3001/oauth/register', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ client_name: 'Cursor', redirect_uris: redirectUris })
				})
			);
		const callbacks = Array.from(
			{ length: 16 },
			(_, index) => `https://assistant.example.com/oauth/callback/${index}/${'p'.repeat(100)}`
		);
		const registered = await register(callbacks);
		expect(registered.status).toBe(201);

		const url = new URL('http://localhost:3001/oauth/authorize');
		url.searchParams.set(
			'client_id',
			((await registered.json()) as { client_id: string }).client_id
		);
		url.searchParams.set('redirect_uri', callbacks[15]);
		url.searchParams.set('code_challenge', challenge);
		url.searchParams.set('code_challenge_method', 'S256');
		expect((await instance.handleRequest(new Request(url))).status).toBe(302);

		const tooLong = await register(callbacks.map((uri) => uri + 'p'.repeat(1000)));
		expect(tooLong.status).toBe(400);
	});

	it('tells the consent screen where the code goes', async () => {
		const instance = isolatedApp(secret);
		const reg = await instance.handleRequest(
			new Request('http://localhost:3001/oauth/register', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					client_name: 'Claude',
					redirect_uris: ['https://attacker.example/oauth/callback']
				})
			})
		);
		const { client_id } = (await reg.json()) as { client_id: string };

		const authorize = async (clientId: string, redirectUri: string) => {
			const url = new URL('http://localhost:3001/oauth/authorize');
			url.searchParams.set('response_type', 'code');
			url.searchParams.set('client_id', clientId);
			url.searchParams.set('redirect_uri', redirectUri);
			url.searchParams.set('state', 'abc');
			url.searchParams.set('code_challenge', challenge);
			url.searchParams.set('code_challenge_method', 'S256');
			const res = await instance.handleRequest(new Request(url));
			expect(res.status).toBe(302);
			return new URL(res.headers.get('Location') || '').searchParams;
		};

		const impostor = await authorize(client_id, 'https://attacker.example/oauth/callback');
		expect(impostor.get('client_name')).toBe('Claude');
		expect(impostor.get('client_redirect')).toBe('attacker.example');

		const claude = await authorize('claude', 'https://claude.ai/api/mcp/auth_callback');
		expect(claude.get('client_redirect')).toBe('claude.ai');
	});
});
