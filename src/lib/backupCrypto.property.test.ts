import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	decryptBackup,
	encryptBackup,
	isEncryptedScrapsCacheBackup,
	type EncryptedScrapsCacheBackup
} from '#lib/backupCrypto.js';

// Minimum accepted Argon2id params so property tests exercise the real KDF quickly.
const FAST_KDF = { memoryKiB: 8 * 1024, iterations: 2, parallelism: 1 };

function flipChar(value: string): string {
	if (!value.length) return 'A';
	const mid = Math.floor(value.length / 2);
	const replacement = value[mid] === 'A' ? 'B' : 'A';
	return value.slice(0, mid) + replacement + value.slice(mid + 1);
}

describe('backupCrypto properties (fast-check)', () => {
	it('encryptBackup -> decryptBackup round-trips arbitrary JSON payloads across chunk boundaries', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.jsonValue(),
				fc.string({ minLength: 1, maxLength: 32 }),
				fc.constantFrom(1024, 2048),
				async (payload, passphrase, chunkBytes) => {
					const encrypted = await encryptBackup(payload, passphrase, {
						...FAST_KDF,
						chunkBytes
					});
					expect(isEncryptedScrapsCacheBackup(encrypted)).toBe(true);
					const decrypted = await decryptBackup(encrypted, passphrase);
					// JSON round-trip normalizes -0 to 0
					expect(decrypted).toEqual(JSON.parse(JSON.stringify(payload)));
				}
			),
			{ numRuns: 10 }
		);
	});

	it('rejects tampered ciphertext, tampered nonce, KDF downgrade, and wrong passphrase', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.string({ minLength: 1, maxLength: 64 }),
				fc.string({ minLength: 1, maxLength: 24 }),
				async (noteBody, passphrase) => {
					const encrypted = await encryptBackup({ body: noteBody }, passphrase, {
						...FAST_KDF,
						chunkBytes: 1024
					});

					const badCiphertext: EncryptedScrapsCacheBackup = {
						...encrypted,
						chunks: encrypted.chunks.map((c, i) =>
							i === 0 ? { ...c, ciphertext: flipChar(c.ciphertext) } : c
						)
					};
					await expect(decryptBackup(badCiphertext, passphrase)).rejects.toThrow();

					const badNonce: EncryptedScrapsCacheBackup = {
						...encrypted,
						chunks: encrypted.chunks.map((c, i) =>
							i === 0 ? { ...c, nonce: flipChar(c.nonce) } : c
						)
					};
					await expect(decryptBackup(badNonce, passphrase)).rejects.toThrow();

					const downgradedKdf: EncryptedScrapsCacheBackup = {
						...encrypted,
						kdf: { ...encrypted.kdf, memoryKiB: 1024 }
					};
					await expect(decryptBackup(downgradedKdf, passphrase)).rejects.toThrow();

					await expect(decryptBackup(encrypted, `${passphrase}!`)).rejects.toThrow();
				}
			),
			{ numRuns: 6 }
		);
	});
});
