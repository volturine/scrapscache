import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decryptBackup, encryptBackup, isEncryptedScrapsCacheBackup } from '#lib/backupCrypto.js';

// Minimum accepted Argon2id params so property tests exercise the real KDF quickly.
const FAST_KDF = { memoryKiB: 8 * 1024, iterations: 2, parallelism: 1 };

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
});
