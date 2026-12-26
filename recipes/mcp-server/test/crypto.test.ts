import { describe, expect, it } from 'vitest';
import { encryptSyncPayload, decryptSyncPayload, computeSlot, randomBytes } from '../src/crypto.js';
import { bytesToBase64url } from '../../../src/lib/model/base64url.js';
import { unboundSyncEnvelope } from '../../../src/tests/unboundEnvelope.js';

describe('MCP crypto primitives', () => {
	const sampleSyncKey = bytesToBase64url(randomBytes(32));

	it('encrypts and decrypts payloads accurately', () => {
		const payload = {
			kind: 'note',
			value: {
				id: 'test-123',
				title: 'Encrypted Note',
				body: 'Top secret thoughts'
			}
		};

		const slot = computeSlot(sampleSyncKey, 'note:test-123');
		const ciphertext = encryptSyncPayload(sampleSyncKey, payload, slot);
		expect(typeof ciphertext).toBe('string');
		expect(ciphertext).not.toContain('Encrypted Note');

		const decrypted = decryptSyncPayload<typeof payload>(sampleSyncKey, ciphertext, slot);
		expect(decrypted).toEqual(payload);
		expect(() => decryptSyncPayload(sampleSyncKey, ciphertext, 'f'.repeat(64))).toThrow();
	});

	it('refuses an envelope sealed without a slot binding', () => {
		const slot = computeSlot(sampleSyncKey, 'note:test-123');
		const payload = { kind: 'note', value: { id: 'test-123' } };
		const markerNonce = randomBytes(24);
		markerNonce[0] = 2;
		for (const envelope of [
			unboundSyncEnvelope(sampleSyncKey, payload),
			unboundSyncEnvelope(sampleSyncKey, payload, markerNonce)
		])
			expect(() => decryptSyncPayload(sampleSyncKey, envelope, slot)).toThrow();
	});

	it('computes deterministic slot identifiers', () => {
		const slot1 = computeSlot(sampleSyncKey, 'note:abc');
		const slot2 = computeSlot(sampleSyncKey, 'note:abc');
		const slot3 = computeSlot(sampleSyncKey, 'note:def');
		expect(slot1).toBe(slot2);
		expect(slot1).not.toBe(slot3);
		expect(slot1).toMatch(/^[a-f0-9]{64}$/);
	});
});
