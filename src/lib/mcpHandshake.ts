import { x25519 } from '@noble/curves/ed25519.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { base64urlToBytes, bytesToBase64url } from '#lib/model/base64url.js';

const encoder = new TextEncoder();

export type EncryptedHandshakeGrant = {
	clientPublicKey: string;
	ciphertext: string;
	nonce: string;
};

export function encryptHandshakePayload(params: {
	mcpPublicKey: string;
	syncKey?: string;
	workspaces?: { name: string; syncKey: string }[];
}): EncryptedHandshakeGrant {
	const plaintext = params.workspaces?.length
		? JSON.stringify({ v: 1, workspaces: params.workspaces })
		: params.syncKey || '';
	const clientPrivateKey = crypto.getRandomValues(new Uint8Array(32));
	const clientPublicKey = bytesToBase64url(x25519.getPublicKey(clientPrivateKey));
	const mcpPubBytes = base64urlToBytes(params.mcpPublicKey);
	const sharedSecret = x25519.getSharedSecret(clientPrivateKey, mcpPubBytes);
	const key = sha256(
		encoder.encode(`scrapscache-mcp-handshake:v1:${bytesToBase64url(sharedSecret)}`)
	);
	const nonce = crypto.getRandomValues(new Uint8Array(24));
	const ciphertext = xchacha20poly1305(key, nonce).encrypt(encoder.encode(plaintext));
	return {
		clientPublicKey,
		ciphertext: bytesToBase64url(ciphertext),
		nonce: bytesToBase64url(nonce)
	};
}
