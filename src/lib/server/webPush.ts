import { SCRAPSCACHE_VAPID_PUBLIC_KEY, SCRAPSCACHE_VAPID_PRIVATE_KEY } from '$app/env/private';
import { Effect, Option, Schema } from 'effect';
import { gcm } from '@noble/ciphers/aes.js';
import { p256 } from '@noble/curves/nist.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes } from '@noble/hashes/utils.js';
import { base64urlToBytes, bytesToBase64url } from '#lib/model/base64url.js';
import { getMeta, getDb, setMetaIfAbsent, type Db } from '#lib/server/db.js';
import { getRuntimeSettings } from '#lib/server/runtimeSettings.js';
import { getSyncStore, type DueWake } from '#lib/server/syncStore.js';
import { isHttpsEndpoint } from '#lib/server/pushWakes.js';

export const VAPID_KEY_PAIR_META_KEY = 'vapid-key-pair-v1';

export type WakeSendResult = 'sent' | 'gone' | 'failed';

const encoder = new TextEncoder();
const RECORD_SIZE = 4096;
const VAPID_TTL_SECONDS = 12 * 60 * 60;

let warnedDefaultSubject = false;
let warnedKeyRegeneration = false;

async function vapidSubject(): Promise<string> {
	const subject = (await getRuntimeSettings()).vapidSubject;
	if (subject !== 'mailto:scrapscache@localhost') return subject;
	if (!warnedDefaultSubject) {
		warnedDefaultSubject = true;
		console.warn(
			JSON.stringify({
				level: 'warn',
				event: 'vapid_subject_default',
				message: 'SCRAPSCACHE_VAPID_SUBJECT is not configured; using placeholder mailto subject'
			})
		);
	}
	return subject;
}

function warnKeyRegeneration(registeredDevices: number): void {
	if (warnedKeyRegeneration || registeredDevices === 0) return;
	warnedKeyRegeneration = true;
	console.warn(
		JSON.stringify({
			level: 'warn',
			event: 'vapid_key_regenerated',
			message:
				'VAPID signing key was regenerated while push devices are registered; existing push subscriptions are invalidated and devices must re-register',
			registeredDevices
		})
	);
}

const decodeVapidKeyPair = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Struct({ publicKey: Schema.NonEmptyString, privateKey: Schema.NonEmptyString })
	)
);

function parseVapidKeyPair(value: string): { publicKey: string; privateKey: string } {
	const decoded = Option.getOrNull(decodeVapidKeyPair(value));
	if (!decoded) throw new Error('Stored VAPID key pair is invalid');
	return decoded;
}

function generateVapidKeyPair(): { publicKey: string; privateKey: string } {
	const privateKey = p256.utils.randomSecretKey();
	return {
		publicKey: bytesToBase64url(p256.getPublicKey(privateKey, false)),
		privateKey: bytesToBase64url(privateKey)
	};
}

export async function getVapidKeys(
	db: Db = getDb()
): Promise<{ publicKey: string; privateKey: string }> {
	await db.ready;
	const fromEnvPublic = SCRAPSCACHE_VAPID_PUBLIC_KEY?.trim();
	const fromEnvPrivate = SCRAPSCACHE_VAPID_PRIVATE_KEY?.trim();
	if (Boolean(fromEnvPublic) !== Boolean(fromEnvPrivate)) {
		throw new Error(
			'Both SCRAPSCACHE_VAPID_PUBLIC_KEY and SCRAPSCACHE_VAPID_PRIVATE_KEY are required'
		);
	}
	if (fromEnvPublic && fromEnvPrivate) {
		return { publicKey: fromEnvPublic, privateKey: fromEnvPrivate };
	}

	const stored = await getMeta(db, VAPID_KEY_PAIR_META_KEY);
	if (stored) return parseVapidKeyPair(stored);

	const generated = generateVapidKeyPair();
	const candidate = JSON.stringify(generated);
	const persisted = await setMetaIfAbsent(db, VAPID_KEY_PAIR_META_KEY, candidate);
	if (persisted === candidate) {
		warnKeyRegeneration(await getSyncStore().countPushDevices());
	}
	return parseVapidKeyPair(persisted);
}

/** RFC 8291 aes128gcm body. `web-push` cannot run on Workers: it needs Node
 * `createECDH` and `https.request`. */
export function encryptWebPushPayload(input: {
	plaintext: Uint8Array;
	userPublicKey: Uint8Array;
	authSecret: Uint8Array;
	serverPrivateKey: Uint8Array;
	salt: Uint8Array;
}): Uint8Array {
	const serverPublicKey = p256.getPublicKey(input.serverPrivateKey, false);
	const ecdhSecret = p256
		.getSharedSecret(input.serverPrivateKey, input.userPublicKey, true)
		.subarray(1);
	const ikm = hkdf(
		sha256,
		ecdhSecret,
		input.authSecret,
		concatBytes(
			encoder.encode('WebPush: info'),
			new Uint8Array([0]),
			input.userPublicKey,
			serverPublicKey
		),
		32
	);
	const cek = hkdf(
		sha256,
		ikm,
		input.salt,
		concatBytes(encoder.encode('Content-Encoding: aes128gcm'), new Uint8Array([0])),
		16
	);
	const nonce = hkdf(
		sha256,
		ikm,
		input.salt,
		concatBytes(encoder.encode('Content-Encoding: nonce'), new Uint8Array([0])),
		12
	);
	const ciphertext = gcm(cek, nonce).encrypt(concatBytes(input.plaintext, new Uint8Array([2])));
	const rs = new Uint8Array(4);
	new DataView(rs.buffer).setUint32(0, RECORD_SIZE);
	return concatBytes(
		input.salt,
		rs,
		new Uint8Array([serverPublicKey.length]),
		serverPublicKey,
		ciphertext
	);
}

function vapidAuthorization(
	audience: string,
	subject: string,
	keys: { publicKey: string; privateKey: string }
): string {
	const header = bytesToBase64url(encoder.encode('{"typ":"JWT","alg":"ES256"}'));
	const payload = bytesToBase64url(
		encoder.encode(
			JSON.stringify({
				aud: audience,
				exp: Math.floor(Date.now() / 1000) + VAPID_TTL_SECONDS,
				sub: subject
			})
		)
	);
	const signingInput = `${header}.${payload}`;
	const signature = p256.sign(encoder.encode(signingInput), base64urlToBytes(keys.privateKey), {
		prehash: true,
		format: 'compact'
	});
	return `vapid t=${signingInput}.${bytesToBase64url(signature)}, k=${bytesToBase64url(base64urlToBytes(keys.publicKey))}`;
}

/** The encrypted push that wakes a device for one reminder. */
function wakeRequest(
	device: DueWake,
	keys: { publicKey: string; privateKey: string },
	subject: string
): RequestInit {
	const userPublicKey = base64urlToBytes(device.p256dh);
	const authSecret = base64urlToBytes(device.auth);
	if (userPublicKey.length !== 65 || authSecret.length < 16) {
		throw new Error('Push subscription keys are invalid');
	}
	const salt = new Uint8Array(16);
	crypto.getRandomValues(salt);
	return {
		method: 'POST',
		// A push service answers in place. A redirect would carry the POST to a host
		// the endpoint check never saw, so it is a failed send instead.
		redirect: 'manual',
		headers: {
			TTL: '86400',
			Urgency: 'high',
			Authorization: vapidAuthorization(new URL(device.endpoint).origin, subject, keys),
			'Content-Encoding': 'aes128gcm',
			'Content-Type': 'application/octet-stream'
		},
		body: new Uint8Array(
			encryptWebPushPayload({
				plaintext: encoder.encode(
					JSON.stringify({ type: 'reminder-wake', id: device.wakeId, fireAt: device.fireAt })
				),
				userPublicKey,
				authSecret,
				serverPrivateKey: p256.utils.randomSecretKey(),
				salt
			})
		)
	};
}

function logWakeFailure(status: number | null, message?: string): void {
	console.info(
		JSON.stringify({
			level: 'info',
			event: 'reminder_wake_failed',
			status,
			...(message === undefined ? {} : { message })
		})
	);
}

/**
 * Every failure is the send's own: it is logged and reported, never thrown. An
 * endpoint that is no longer on a push service is treated as gone, so the
 * device is dropped rather than retried.
 */
export function sendReminderTick(device: DueWake): Promise<WakeSendResult> {
	if (!isHttpsEndpoint(device.endpoint)) {
		logWakeFailure(null, 'Push endpoint is not on a known push service');
		return Promise.resolve<WakeSendResult>('gone');
	}
	return Effect.runPromise(
		Effect.gen(function* () {
			const [keys, subject] = yield* Effect.tryPromise({
				try: () => Promise.all([getVapidKeys(), vapidSubject()]),
				catch: (error) => error
			});
			const request = yield* Effect.try({
				try: () => wakeRequest(device, keys, subject),
				catch: (error) => error
			});
			const response = yield* Effect.tryPromise({
				try: (signal) => fetch(device.endpoint, { ...request, signal }),
				catch: (error) => error
			}).pipe(Effect.timeout('10 seconds'));
			if (response.ok) return 'sent';
			logWakeFailure(response.status);
			return response.status === 404 || response.status === 410 ? 'gone' : 'failed';
		}).pipe(
			Effect.catch((error) => {
				logWakeFailure(null, error instanceof Error ? error.message : 'Web Push delivery failed');
				return Effect.succeed<WakeSendResult>('failed');
			})
		)
	);
}
