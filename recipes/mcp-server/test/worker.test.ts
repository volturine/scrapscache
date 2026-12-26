import { describe, expect, it } from 'vitest';
import { x25519 } from '@noble/curves/ed25519.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { randomBytes, sha256, sha256Base64Url } from '../src/crypto.js';
import { base64urlToBytes, bytesToBase64url } from '../../../src/lib/model/base64url.js';
import { McpOAuthState } from '../src/oauthState.js';
import worker from '../src/worker.js';
import { MemoryState } from './memoryState.js';

describe('Cloudflare Worker OAuth request boundaries', () => {
	it('completes the callback, token exchange, and MCP request with request-bound Durable Object stubs', async () => {
		const state = new McpOAuthState(new MemoryState());
		let currentRequest = 0;
		const env = {
			MCP_SECRET: 'test-mcp-secret-012345678901234567890123456789',
			OAUTH_STATE: {
				idFromName: (name: string) => ({ toString: () => name }),
				get: () => {
					const createdIn = currentRequest;
					return {
						fetch: (input: RequestInfo | URL, init?: RequestInit) => {
							if (createdIn !== currentRequest) throw new Error('Cross-request I/O object reuse');
							return state.fetch(new Request(input, init));
						}
					};
				}
			}
		};
		const send = (request: Request) => {
			currentRequest += 1;
			return worker.fetch(request, env);
		};

		const verifier = 'v'.repeat(43);
		const redirectUri = 'https://chatgpt.com/connector/oauth/test-connection';
		const authorizeUrl = new URL('http://localhost/oauth/authorize');
		for (const [key, value] of Object.entries({
			client_id: 'chatgpt',
			redirect_uri: redirectUri,
			response_type: 'code',
			state: 'test-state',
			code_challenge: sha256Base64Url(verifier),
			code_challenge_method: 'S256'
		})) {
			authorizeUrl.searchParams.set(key, value);
		}
		const authorize = await send(new Request(authorizeUrl));
		expect(authorize.status).toBe(302);
		const approvalUrl = new URL(authorize.headers.get('Location')!);
		const sessionId = approvalUrl.searchParams.get('session_id')!;
		const mcpPublicKey = approvalUrl.searchParams.get('mcp_public_key')!;

		const clientPrivateKey = randomBytes(32);
		const clientPublicKey = bytesToBase64url(x25519.getPublicKey(clientPrivateKey));
		const sharedSecret = x25519.getSharedSecret(clientPrivateKey, base64urlToBytes(mcpPublicKey));
		const handshakeKey = sha256(
			new TextEncoder().encode(`scrapscache-mcp-handshake:v1:${bytesToBase64url(sharedSecret)}`)
		);
		const nonce = randomBytes(24);
		const syncKey = bytesToBase64url(randomBytes(32));
		const grant = JSON.stringify({ v: 1, workspaces: [{ name: 'Personal', syncKey }] });
		const ciphertext = bytesToBase64url(
			xchacha20poly1305(handshakeKey, nonce).encrypt(new TextEncoder().encode(grant))
		);
		const callbackRequest = () =>
			new Request('http://localhost/oauth/callback', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					sessionId,
					clientPublicKey,
					ciphertext,
					nonce: bytesToBase64url(nonce)
				})
			});
		const callback = await send(callbackRequest());
		expect(callback.status).toBe(200);
		const callbackBody = (await callback.json()) as { redirectTo: string };
		const code = new URL(callbackBody.redirectTo).searchParams.get('code')!;
		expect((await send(callbackRequest())).status).toBe(400);

		const exchange = await send(
			new Request('http://localhost/oauth/token', {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams({
					grant_type: 'authorization_code',
					client_id: 'chatgpt',
					redirect_uri: redirectUri,
					code,
					code_verifier: verifier
				})
			})
		);
		expect(exchange.status).toBe(200);
		const issued = (await exchange.json()) as { refresh_token: string };
		const refresh = () =>
			send(
				new Request('http://localhost/oauth/token', {
					method: 'POST',
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					body: new URLSearchParams({
						grant_type: 'refresh_token',
						refresh_token: issued.refresh_token
					})
				})
			);
		const refreshed = await refresh();
		expect(refreshed.status).toBe(200);
		const { access_token } = (await refreshed.json()) as { access_token: string };
		const reused = await refresh();
		expect(reused.status).toBe(400);
		expect(await reused.json()).toEqual({
			error: 'invalid_grant',
			error_description: 'Invalid or expired refresh token'
		});

		const rpc = await send(
			new Request('http://localhost/mcp', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${access_token}`
				},
				body: JSON.stringify({
					jsonrpc: '2.0',
					id: 1,
					method: 'tools/call',
					params: { name: 'list_workspaces', arguments: {} }
				})
			})
		);
		expect(rpc.status).toBe(200);
		const response = (await rpc.json()) as {
			result: { content: Array<{ text: string }> };
		};
		expect(JSON.parse(response.result.content[0].text)).toEqual({
			workspaces: [{ workspace: 'Personal' }]
		});
	});
});
