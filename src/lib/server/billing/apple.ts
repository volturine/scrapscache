// App Store purchases. The App Store signs what it says about a subscription:
// the transaction the app receives on a purchase, and the notifications it sends
// this server on every renewal, cancellation and refund. Both are a JWS whose
// header carries the certificates that vouch for the signing key, up to Apple's
// root, which is pinned here. Nothing is asked of Apple's servers, so no Apple
// key is needed to take payments.
import { X509Certificate } from 'node:crypto';
import { planOfAppleProduct } from '#lib/billing.js';
import type { BillingConfig } from './config';
import { planById } from './config';
import type { SubscriptionState } from './store';

/**
 * Apple Root CA - G3 (https://www.apple.com/certificateauthority/), valid to
 * 2039. SHA-256 63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179.
 */
const APPLE_ROOT_CA_G3 =
	'MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEcz' +
	'MSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkG' +
	'A1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENB' +
	'IC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMu' +
	'MQswCQYDVQQGEwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWm' +
	'BSp3ZHtfTjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEK' +
	'MaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQD' +
	'AgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4' +
	'at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM6BgD56KyKA==';

export const APPLE_ROOTS: readonly Uint8Array[] = [Buffer.from(APPLE_ROOT_CA_G3, 'base64')];

/**
 * What marks a certificate as one that signs App Store receipts, and the Apple
 * intermediate that issues those. Apple's root also stands over certificates
 * for other purposes, held by other parties, so the chain alone proves nothing.
 */
export const RECEIPT_SIGNING_OID = '1.2.840.113635.100.6.11.1';
export const RECEIPT_INTERMEDIATE_OID = '1.2.840.113635.100.6.2.1';

/** A clock a minute ahead of this server's is still the present. */
const CLOCK_SKEW_MS = 60_000;
const MAX_JWS_LENGTH = 32_768;

export class AppleVerificationError extends Error {
	constructor(reason: string) {
		super(reason);
		this.name = 'AppleVerificationError';
	}
}

const refuse = (reason: string): never => {
	throw new AppleVerificationError(reason);
};

type Tlv = { tag: number; start: number; end: number };

/** One DER element at `offset`: its tag and where its content starts and ends. */
function readTlv(der: Uint8Array, offset: number, limit: number): Tlv {
	if (offset + 2 > limit) return refuse('Certificate is cut short');
	const tag = der[offset];
	let length = der[offset + 1];
	let start = offset + 2;
	if (length & 0x80) {
		const count = length & 0x7f;
		if (count === 0 || count > 3 || start + count > limit)
			return refuse('Certificate length is not readable');
		length = 0;
		for (let index = 0; index < count; index += 1) length = (length << 8) | der[start + index];
		start += count;
	}
	const end = start + length;
	if (end > limit) return refuse('Certificate is cut short');
	return { tag, start, end };
}

function children(der: Uint8Array, parent: Tlv): Tlv[] {
	const found: Tlv[] = [];
	for (let offset = parent.start; offset < parent.end;) {
		const child = readTlv(der, offset, parent.end);
		found.push(child);
		offset = child.end;
	}
	return found;
}

function decodeOid(der: Uint8Array, { start, end }: Tlv): string {
	const arcs: number[] = [];
	let value = 0;
	for (let offset = start; offset < end; offset += 1) {
		value = value * 128 + (der[offset] & 0x7f);
		if (der[offset] & 0x80) continue;
		if (arcs.length === 0) arcs.push(Math.min(Math.floor(value / 40), 2), value % 40);
		else arcs.push(value);
		value = 0;
	}
	return arcs.join('.');
}

const SEQUENCE = 0x30;
const OBJECT_ID = 0x06;
/** `[3] EXPLICIT`, which holds a certificate's extensions. */
const EXTENSIONS = 0xa3;

/** The ids of a certificate's extensions (RFC 5280, 4.1). */
export function extensionOids(der: Uint8Array): string[] {
	const certificate = readTlv(der, 0, der.length);
	const [tbs] = children(der, certificate);
	if (certificate.tag !== SEQUENCE || tbs?.tag !== SEQUENCE)
		return refuse('Certificate is not readable');
	const holder = children(der, tbs).find((part) => part.tag === EXTENSIONS);
	if (!holder) return [];
	const [list] = children(der, holder);
	if (list?.tag !== SEQUENCE) return refuse('Certificate extensions are not readable');
	return children(der, list).map((extension) => {
		const [id] = children(der, extension);
		if (extension.tag !== SEQUENCE || id?.tag !== OBJECT_ID)
			return refuse('Certificate extension is not readable');
		return decodeOid(der, id);
	});
}

function validAt(certificate: X509Certificate, at: number): boolean {
	return Date.parse(certificate.validFrom) <= at && at <= Date.parse(certificate.validTo);
}

function decodePart(part: string): unknown {
	if (!/^[A-Za-z0-9_-]+$/.test(part)) return refuse('Signed data is not readable');
	try {
		return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
	} catch {
		return refuse('Signed data is not readable');
	}
}

/**
 * The payload of something the App Store signed, once its signature and the
 * certificates behind it hold:
 *
 * - the chain is exactly a receipt-signing certificate, Apple's intermediate for
 *   those, and a pinned Apple root, each signed by the next;
 * - each was valid when the payload was signed, and that was not in the future;
 * - the payload is signed by the first certificate's key (ES256).
 */
export async function verifyAppleJws(
	jws: string,
	options: { roots?: readonly Uint8Array[]; now?: number } = {}
): Promise<Record<string, unknown>> {
	const roots = options.roots ?? APPLE_ROOTS;
	const now = options.now ?? Date.now();
	if (typeof jws !== 'string' || jws.length > MAX_JWS_LENGTH)
		return refuse('Signed data is not readable');
	const parts = jws.split('.');
	if (parts.length !== 3) return refuse('Signed data is not readable');
	const [encodedHeader, encodedPayload, encodedSignature] = parts;
	const header = decodePart(encodedHeader) as { alg?: unknown; x5c?: unknown };
	if (header?.alg !== 'ES256') return refuse('Signed data uses another algorithm');
	const chain = header.x5c;
	if (
		!Array.isArray(chain) ||
		chain.length !== 3 ||
		!chain.every((entry) => typeof entry === 'string' && /^[A-Za-z0-9+/]+=*$/.test(entry))
	)
		return refuse('Signed data carries no certificate chain');

	let leaf: X509Certificate;
	let intermediate: X509Certificate;
	let root: X509Certificate;
	try {
		[leaf, intermediate, root] = (chain as string[]).map(
			(entry) => new X509Certificate(Buffer.from(entry, 'base64'))
		);
	} catch {
		return refuse('Certificate is not readable');
	}
	const rootDer = new Uint8Array(root.raw);
	if (
		!roots.some(
			(trusted) =>
				trusted.length === rootDer.length && trusted.every((byte, index) => byte === rootDer[index])
		)
	)
		return refuse('Certificate chain does not end at Apple');
	if (!intermediate.ca || !intermediate.checkIssued(root) || !intermediate.verify(root.publicKey))
		return refuse('Intermediate certificate is not Apple’s');
	if (!leaf.checkIssued(intermediate) || !leaf.verify(intermediate.publicKey))
		return refuse('Signing certificate is not Apple’s');
	if (!extensionOids(new Uint8Array(intermediate.raw)).includes(RECEIPT_INTERMEDIATE_OID))
		return refuse('Intermediate certificate is for another purpose');
	if (!extensionOids(new Uint8Array(leaf.raw)).includes(RECEIPT_SIGNING_OID))
		return refuse('Signing certificate is for another purpose');

	let signed = false;
	try {
		const key = await crypto.subtle.importKey(
			'spki',
			leaf.publicKey.export({ type: 'spki', format: 'der' }),
			{ name: 'ECDSA', namedCurve: 'P-256' },
			false,
			['verify']
		);
		signed = await crypto.subtle.verify(
			{ name: 'ECDSA', hash: 'SHA-256' },
			key,
			Buffer.from(encodedSignature, 'base64url'),
			Buffer.from(`${encodedHeader}.${encodedPayload}`, 'ascii')
		);
	} catch {
		signed = false;
	}
	if (!signed) return refuse('Signature does not match');

	const payload = decodePart(encodedPayload);
	if (!payload || typeof payload !== 'object' || Array.isArray(payload))
		return refuse('Signed data is not readable');
	const signedDate = (payload as { signedDate?: unknown }).signedDate;
	if (typeof signedDate !== 'number' || !Number.isFinite(signedDate))
		return refuse('Signed data is undated');
	if (signedDate > now + CLOCK_SKEW_MS) return refuse('Signed data is dated in the future');
	// The certificates are held to the day of signing: a phone hands over a
	// transaction long after the App Store signed it.
	if (![leaf, intermediate, root].every((certificate) => validAt(certificate, signedDate)))
		return refuse('Certificate was not valid when the data was signed');
	return payload as Record<string, unknown>;
}

/** The App Store environments a purchase may come from. App Review buys in Sandbox, on the production server. */
const ENVIRONMENTS = new Set(['Production', 'Sandbox']);

export type AppleTransaction = {
	originalTransactionId: string;
	bundleId: string;
	productId: string;
	expiresDate: number;
	revocationDate: number | null;
	/** Bought in the App Store's sandbox, where nothing is charged. */
	sandbox: boolean;
	signedDate: number;
};

export type AppleRenewal = {
	originalTransactionId: string;
	autoRenews: boolean;
	gracePeriodExpiresDate: number | null;
	signedDate: number;
};

const isTime = (value: unknown): value is number =>
	typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** A verified transaction, if it is a subscription bought in one of this server's apps. */
export function readTransaction(
	payload: Record<string, unknown>,
	config: BillingConfig
): AppleTransaction {
	const { originalTransactionId, bundleId, productId, expiresDate, revocationDate, type } = payload;
	if (typeof bundleId !== 'string' || !config.appleBundleIds.includes(bundleId))
		return refuse('Purchase is from another app');
	if (!ENVIRONMENTS.has(String(payload.environment)))
		return refuse('Purchase is from a test environment');
	if (type !== 'Auto-Renewable Subscription') return refuse('Purchase is not a subscription');
	// A family member's copy has an id of its own, and would cover workspaces of its own.
	if (payload.inAppOwnershipType === 'FAMILY_SHARED')
		return refuse('Purchase is shared from a family member');
	if (typeof originalTransactionId !== 'string' || !/^[0-9]{1,32}$/.test(originalTransactionId))
		return refuse('Purchase has no id');
	if (typeof productId !== 'string' || !isTime(expiresDate))
		return refuse('Purchase is not readable');
	return {
		originalTransactionId,
		bundleId,
		productId,
		expiresDate,
		revocationDate: isTime(revocationDate) ? revocationDate : null,
		sandbox: payload.environment === 'Sandbox',
		signedDate: Number(payload.signedDate)
	};
}

export function readRenewal(payload: Record<string, unknown>): AppleRenewal {
	const { originalTransactionId, autoRenewStatus, gracePeriodExpiresDate } = payload;
	if (typeof originalTransactionId !== 'string') return refuse('Renewal is not readable');
	return {
		originalTransactionId,
		autoRenews: autoRenewStatus === 1,
		gracePeriodExpiresDate: isTime(gracePeriodExpiresDate) ? gracePeriodExpiresDate : null,
		signedDate: Number(payload.signedDate)
	};
}

/**
 * What a transaction pays for. A refunded or revoked one pays for nothing from
 * that moment, and still names the period it was for; otherwise the plan's
 * storage lasts through the paid period and the App Store's own billing grace,
 * and through this server's while a renewal is due.
 */
export function appleState(
	transaction: AppleTransaction,
	renewal: AppleRenewal | null,
	config: BillingConfig,
	at: number
): SubscriptionState {
	const product = planOfAppleProduct(transaction.bundleId, transaction.productId);
	if (!product) return refuse('Purchase is not a storage plan');
	if (renewal && renewal.originalTransactionId !== transaction.originalTransactionId)
		return refuse('Renewal is for another purchase');
	const periodEnd = transaction.expiresDate;
	const revoked = transaction.revocationDate !== null;
	// The grace is for a renewal that is due and has not come through: not for a
	// subscription its buyer set to end, and not for a sandbox purchase.
	const graceMs = renewal?.autoRenews && !transaction.sandbox ? config.graceMs : 0;
	return {
		source: 'apple',
		externalId: transaction.originalTransactionId,
		planId: product.planId,
		// A plan no longer listed has no size here; the subscription keeps the one it was sold with.
		maxBytes: planById(config, product.planId)?.bytes ?? null,
		periodEnd,
		entitledUntil: revoked
			? Math.min(transaction.revocationDate as number, periodEnd)
			: Math.max(periodEnd, renewal?.gracePeriodExpiresDate ?? 0) + graceMs,
		renews: revoked ? false : renewal?.autoRenews,
		at
	};
}

/**
 * The state in what an app hands over after a purchase: its signed transaction
 * and, when it has one, the signed renewal status. It is as old as the
 * transaction: the renewal status is signed afresh whenever an app asks for it,
 * and would make a transaction that was refunded since look like news.
 */
export async function stateFromPurchase(
	signedTransaction: string,
	signedRenewal: string | undefined,
	config: BillingConfig,
	options: { roots?: readonly Uint8Array[]; now?: number } = {}
): Promise<SubscriptionState> {
	const transaction = readTransaction(await verifyAppleJws(signedTransaction, options), config);
	const renewal = signedRenewal ? readRenewal(await verifyAppleJws(signedRenewal, options)) : null;
	return appleState(transaction, renewal, config, transaction.signedDate);
}

/**
 * The state in a verified App Store Server Notification (version 2); null for
 * one that says nothing about a subscription, such as the test notification.
 * Throws for one about a purchase this server does not sell.
 */
export async function stateFromNotification(
	notification: Record<string, unknown>,
	config: BillingConfig,
	options: { roots?: readonly Uint8Array[]; now?: number } = {}
): Promise<SubscriptionState | null> {
	const data = notification.data as Record<string, unknown> | undefined;
	if (!data || typeof data.signedTransactionInfo !== 'string') return null;
	const transaction = readTransaction(
		await verifyAppleJws(data.signedTransactionInfo, options),
		config
	);
	const renewal =
		typeof data.signedRenewalInfo === 'string'
			? readRenewal(await verifyAppleJws(data.signedRenewalInfo, options))
			: null;
	// The notification is the newest word on the purchase, whatever it carries.
	return appleState(transaction, renewal, config, Number(notification.signedDate));
}
