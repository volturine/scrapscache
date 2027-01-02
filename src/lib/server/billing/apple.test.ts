import { describe, expect, it } from 'vitest';
import {
	APPLE_ROOTS,
	AppleVerificationError,
	RECEIPT_INTERMEDIATE_OID,
	appleState,
	extensionOids,
	stateFromNotification,
	stateFromPurchase,
	verifyAppleJws
} from './apple';
import { appleTestChain } from './appleTestChain';
import type { BillingConfig } from './config';

const DAY_MS = 24 * 60 * 60 * 1000;
const BUNDLE = 'com.example.notes';
const config: BillingConfig = {
	plans: [{ id: 'plus', name: 'Plus', bytes: 5_000_000_000 }],
	graceMs: 7 * DAY_MS,
	maxWorkspaces: 3,
	stripe: null,
	appleBundleIds: [BUNDLE]
};

/** Apple Worldwide Developer Relations Certification Authority G6, which issues the App Store's signing certificates. */
const APPLE_WWDR_G6 =
	'MIIDFjCCApygAwIBAgIUIsGhRwp0c2nvU4YSycafPTjzbNcwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUg' +
	'Um9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBw' +
	'bGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMjEwMzE3MjAzNzEwWhcNMzYwMzE5MDAwMDAwWjB1MUQwQgYDVQQDDDtB' +
	'cHBsZSBXb3JsZHdpZGUgRGV2ZWxvcGVyIFJlbGF0aW9ucyBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTELMAkGA1UE' +
	'CwwCRzYxEzARBgNVBAoMCkFwcGxlIEluYy4xCzAJBgNVBAYTAlVTMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAEbsQK' +
	'C94PrlWmZXnXgtxzdVJL8T0SGYngDRGpngn3N6PT8JMEb7FDi4bBmPhCnZ3/sq6PF/cGcKXWsL5vOteRhyJ45x3A' +
	'SP7cOB+aao90fcpxSv/EZFbniAbNgZGhIhpIo4H6MIH3MBIGA1UdEwEB/wQIMAYBAf8CAQAwHwYDVR0jBBgwFoAU' +
	'u7DeoVgziJqkipnevr3rr9rLJKswRgYIKwYBBQUHAQEEOjA4MDYGCCsGAQUFBzABhipodHRwOi8vb2NzcC5hcHBs' +
	'ZS5jb20vb2NzcDAzLWFwcGxlcm9vdGNhZzMwNwYDVR0fBDAwLjAsoCqgKIYmaHR0cDovL2NybC5hcHBsZS5jb20v' +
	'YXBwbGVyb290Y2FnMy5jcmwwHQYDVR0OBBYEFD8vlCNR01DJmig97bB85c+lkGKZMA4GA1UdDwEB/wQEAwIBBjAQ' +
	'BgoqhkiG92NkBgIBBAIFADAKBggqhkjOPQQDAwNoADBlAjBAXhSq5IyKogMCPtw490BaB677CaEGJXufQB/EqZGd' +
	'6CSjiCtOnuMTbXVXmxxcxfkCMQDTSPxarZXvNrkxU3TkUMI33yzvFVVRT4wxWJC994OsdcZ4+RGNsYDyR5gmdr0n' +
	'DGg=';

function transaction(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	const now = Date.now();
	return {
		originalTransactionId: '2000000123456789',
		transactionId: '2000000123456790',
		bundleId: BUNDLE,
		productId: `${BUNDLE}.plus.month`,
		type: 'Auto-Renewable Subscription',
		environment: 'Production',
		purchaseDate: now - DAY_MS,
		expiresDate: now + 29 * DAY_MS,
		signedDate: now - 1000,
		...overrides
	};
}

const refused = (work: Promise<unknown>) =>
	expect(work).rejects.toBeInstanceOf(AppleVerificationError);

describe('Apple certificates', () => {
	it('pins the Apple root that the published intermediate is signed by', async () => {
		const { X509Certificate, createHash } = await import('node:crypto');
		const root = new X509Certificate(APPLE_ROOTS[0]);
		const intermediate = new X509Certificate(Buffer.from(APPLE_WWDR_G6, 'base64'));
		expect(createHash('sha256').update(APPLE_ROOTS[0]).digest('hex')).toBe(
			'63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179'
		);
		expect(root.subject).toContain('Apple Root CA - G3');
		expect(intermediate.verify(root.publicKey)).toBe(true);
	});

	it('reads the marker on Apple’s own intermediate certificate', () => {
		const oids = extensionOids(Buffer.from(APPLE_WWDR_G6, 'base64'));
		expect(oids).toContain(RECEIPT_INTERMEDIATE_OID);
		// Basic constraints and key usage, read as ordinary extensions.
		expect(oids).toEqual(expect.arrayContaining(['2.5.29.19', '2.5.29.15']));
	});

	it('refuses a certificate that is cut short', () => {
		const der = Buffer.from(APPLE_WWDR_G6, 'base64');
		expect(() => extensionOids(der.subarray(0, 300))).toThrow(AppleVerificationError);
	});
});

describe('verifyAppleJws', () => {
	it('returns the payload of data signed under a trusted chain', async () => {
		const chain = appleTestChain();
		const payload = transaction();
		expect(await verifyAppleJws(chain.signed(payload), { roots: chain.roots })).toEqual(payload);
	});

	it('refuses a chain that ends at another root, Apple’s pinned one included', async () => {
		const chain = appleTestChain();
		const other = appleTestChain();
		await refused(verifyAppleJws(chain.signed(transaction()), { roots: other.roots }));
		await refused(verifyAppleJws(chain.signed(transaction())));
	});

	it('refuses data signed by a key other than the certificate’s', async () => {
		const chain = appleTestChain();
		await refused(
			verifyAppleJws(chain.signed(transaction(), {}, chain.otherKey), { roots: chain.roots })
		);
	});

	it('refuses a payload changed after signing', async () => {
		const chain = appleTestChain();
		const [header, , signature] = chain.signed(transaction()).split('.');
		const forged = Buffer.from(
			JSON.stringify(transaction({ expiresDate: Date.now() + 3650 * DAY_MS }))
		).toString('base64url');
		await refused(verifyAppleJws(`${header}.${forged}.${signature}`, { roots: chain.roots }));
	});

	it('refuses Apple-issued certificates that are for another purpose', async () => {
		// Apple's root also stands over certificates held by other parties.
		const noLeafMarker = appleTestChain({ leafOid: null });
		await refused(
			verifyAppleJws(noLeafMarker.signed(transaction()), { roots: noLeafMarker.roots })
		);
		const otherIntermediate = appleTestChain({ intermediateOid: '1.2.840.113635.100.6.2.15' });
		await refused(
			verifyAppleJws(otherIntermediate.signed(transaction()), { roots: otherIntermediate.roots })
		);
	});

	it('refuses a chain that skips the intermediate or names another algorithm', async () => {
		const chain = appleTestChain();
		const x5c = chain.chain.map((entry) => entry.toString('base64'));
		await refused(
			verifyAppleJws(chain.signed(transaction(), { x5c: [x5c[0], x5c[2]] }), {
				roots: chain.roots
			})
		);
		await refused(
			verifyAppleJws(chain.signed(transaction(), { x5c: [x5c[0], x5c[2], x5c[2]] }), {
				roots: chain.roots
			})
		);
		await refused(
			verifyAppleJws(chain.signed(transaction(), { alg: 'none' }), { roots: chain.roots })
		);
		await refused(verifyAppleJws('a.b', { roots: chain.roots }));
	});

	it('holds the certificates to the day the data was signed', async () => {
		const now = Date.now();
		const expired = appleTestChain({ leafFrom: now - 400 * DAY_MS, leafTo: now - 10 * DAY_MS });
		// Signed while the certificate was valid: a phone hands it over later.
		expect(
			await verifyAppleJws(expired.signed(transaction({ signedDate: now - 30 * DAY_MS })), {
				roots: expired.roots
			})
		).toMatchObject({ bundleId: BUNDLE });
		// Dated after the certificate ran out.
		await refused(
			verifyAppleJws(expired.signed(transaction({ signedDate: now - DAY_MS })), {
				roots: expired.roots
			})
		);
	});

	it('refuses undated data and data dated in the future', async () => {
		const chain = appleTestChain();
		await refused(
			verifyAppleJws(chain.signed(transaction({ signedDate: undefined })), { roots: chain.roots })
		);
		await refused(
			verifyAppleJws(chain.signed(transaction({ signedDate: Date.now() + DAY_MS })), {
				roots: chain.roots
			})
		);
	});
});

describe('stateFromPurchase', () => {
	it('gives the plan through the paid period', async () => {
		const chain = appleTestChain();
		const payload = transaction();
		const state = await stateFromPurchase(chain.signed(payload), undefined, config, {
			roots: chain.roots
		});
		expect(state).toEqual({
			source: 'apple',
			externalId: '2000000123456789',
			planId: 'plus',
			maxBytes: 5_000_000_000,
			periodEnd: payload.expiresDate,
			entitledUntil: payload.expiresDate,
			renews: undefined,
			at: payload.signedDate
		});
	});

	it('reads whether it renews, and the App Store’s own grace, from the renewal status', async () => {
		const chain = appleTestChain();
		const payload = transaction({ expiresDate: Date.now() - DAY_MS });
		const graceEnd = Date.now() + 15 * DAY_MS;
		const state = await stateFromPurchase(
			chain.signed(payload),
			chain.signed({
				originalTransactionId: payload.originalTransactionId,
				autoRenewStatus: 0,
				gracePeriodExpiresDate: graceEnd,
				signedDate: Date.now() - 500
			}),
			config,
			{ roots: chain.roots }
		);
		// Set to end by its buyer: the App Store's grace, and none from here.
		expect(state.renews).toBe(false);
		expect(state.entitledUntil).toBe(graceEnd);
		const renewing = await stateFromPurchase(
			chain.signed(payload),
			chain.signed({
				originalTransactionId: payload.originalTransactionId,
				autoRenewStatus: 1,
				signedDate: Date.now() - 500
			}),
			config,
			{ roots: chain.roots }
		);
		// A renewal is due and has not come through: this server's grace.
		expect(renewing.entitledUntil).toBe(Number(payload.expiresDate) + 7 * DAY_MS);
		// As old as the transaction: a renewal status signed afresh must not make a
		// transaction that was refunded since look newer than the refund.
		expect(state.at).toBe(payload.signedDate);
	});

	it('gives a sandbox purchase, which costs nothing, no grace of its own', async () => {
		const chain = appleTestChain();
		const payload = transaction({ environment: 'Sandbox' });
		const state = await stateFromPurchase(chain.signed(payload), undefined, config, {
			roots: chain.roots
		});
		expect(state.entitledUntil).toBe(payload.expiresDate);
	});

	it('ends a refunded purchase at the refund, without grace', async () => {
		const chain = appleTestChain();
		const revokedAt = Date.now() - 60_000;
		const state = await stateFromPurchase(
			chain.signed(transaction({ revocationDate: revokedAt })),
			undefined,
			config,
			{ roots: chain.roots }
		);
		// It still names the period it was for, which is how a refund of an earlier
		// period is told from one of the period that runs now.
		expect(state).toMatchObject({ entitledUntil: revokedAt, renews: false });
		expect(state.periodEnd).toBeGreaterThan(revokedAt);
	});

	it('refuses purchases from another app or of another kind', async () => {
		const chain = appleTestChain();
		const purchase = (overrides: Record<string, unknown>) =>
			stateFromPurchase(chain.signed(transaction(overrides)), undefined, config, {
				roots: chain.roots
			});
		await refused(purchase({ bundleId: 'com.other.app' }));
		await refused(purchase({ type: 'Non-Consumable' }));
		await refused(purchase({ inAppOwnershipType: 'FAMILY_SHARED' }));
		await refused(purchase({ productId: `${BUNDLE}.max.week` }));
		// A plan this server does not list has no size: only a subscription recorded
		// while it was listed goes on.
		expect(await purchase({ productId: `${BUNDLE}.max.month` })).toMatchObject({
			planId: 'max',
			maxBytes: null
		});
		await refused(purchase({ productId: 'com.other.app.plus.month' }));
		await refused(purchase({ environment: 'Xcode' }));
		await refused(purchase({ originalTransactionId: 'abc' }));
	});

	it('refuses a renewal status that belongs to another purchase', async () => {
		const chain = appleTestChain();
		await refused(
			stateFromPurchase(
				chain.signed(transaction()),
				chain.signed({ originalTransactionId: '1', autoRenewStatus: 1, signedDate: Date.now() }),
				config,
				{ roots: chain.roots }
			)
		);
	});

	it('takes a Sandbox purchase, which is how App Review buys', async () => {
		const chain = appleTestChain();
		const state = await stateFromPurchase(
			chain.signed(transaction({ environment: 'Sandbox' })),
			undefined,
			config,
			{ roots: chain.roots }
		);
		expect(state.planId).toBe('plus');
	});
});

describe('stateFromNotification', () => {
	it('reads the subscription a notification is about, dated by the notification', async () => {
		const chain = appleTestChain();
		const options = { roots: chain.roots };
		const payload = transaction();
		const signedDate = Date.now() - 10;
		const notification = await verifyAppleJws(
			chain.signed({
				notificationType: 'DID_CHANGE_RENEWAL_STATUS',
				subtype: 'AUTO_RENEW_DISABLED',
				signedDate,
				data: {
					bundleId: BUNDLE,
					environment: 'Production',
					signedTransactionInfo: chain.signed(payload),
					signedRenewalInfo: chain.signed({
						originalTransactionId: payload.originalTransactionId,
						autoRenewStatus: 0,
						signedDate
					})
				}
			}),
			options
		);
		expect(await stateFromNotification(notification, config, options)).toMatchObject({
			externalId: payload.originalTransactionId,
			renews: false,
			at: signedDate
		});
	});

	it('has nothing to say for a notification without a purchase', async () => {
		const chain = appleTestChain();
		const notification = await verifyAppleJws(
			chain.signed({
				notificationType: 'TEST',
				signedDate: Date.now(),
				data: { bundleId: BUNDLE }
			}),
			{ roots: chain.roots }
		);
		expect(await stateFromNotification(notification, config, { roots: chain.roots })).toBeNull();
	});

	it('refuses a notification whose purchase was signed under another chain', async () => {
		const chain = appleTestChain();
		const other = appleTestChain();
		const notification = await verifyAppleJws(
			chain.signed({
				notificationType: 'DID_RENEW',
				signedDate: Date.now(),
				data: { signedTransactionInfo: other.signed(transaction()) }
			}),
			{ roots: chain.roots }
		);
		await refused(stateFromNotification(notification, config, { roots: chain.roots }));
	});
});

describe('appleState', () => {
	it('never lets a revocation extend a purchase past its paid period', () => {
		const expiresDate = Date.now() - 10 * DAY_MS;
		const state = appleState(
			{
				originalTransactionId: '1',
				bundleId: BUNDLE,
				productId: `${BUNDLE}.plus.year`,
				expiresDate,
				revocationDate: Date.now(),
				sandbox: false,
				signedDate: Date.now()
			},
			null,
			config,
			Date.now()
		);
		expect(state.entitledUntil).toBe(expiresDate);
	});
});
