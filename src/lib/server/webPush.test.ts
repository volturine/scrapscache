import { beforeEach, describe, expect, it, vi } from 'vitest';
import { base64urlToBytes, bytesToBase64url } from '#lib/model/base64url.js';
import { envModule, privateEnv } from '../../tests/env';

const storeMock = vi.hoisted(() => ({
	getMeta: vi.fn<(key: string) => string | null>(() => null),
	setMetaIfAbsent: vi.fn<(key: string, value: string) => string>((_key, value) => value),
	countPushDevices: vi.fn<() => number>(() => 0),
	vapidSubject: 'https://scrapscache.com'
}));

vi.mock('#lib/server/syncStore.js', () => ({
	getSyncStore: () => ({ countPushDevices: storeMock.countPushDevices })
}));
vi.mock('#lib/server/runtimeSettings.js', () => ({
	getRuntimeSettings: async () => ({ vapidSubject: storeMock.vapidSubject })
}));

vi.mock('#lib/server/db.js', () => ({
	getDb: () => ({ ready: Promise.resolve() }),
	getMeta: (_db: unknown, key: string) => storeMock.getMeta(key),
	setMetaIfAbsent: (_db: unknown, key: string, value: string) =>
		storeMock.setMetaIfAbsent(key, value)
}));

async function importFreshWebPush() {
	vi.resetModules();
	vi.doMock('$app/env/private', () => envModule(false));
	return await import('./webPush');
}

describe('getVapidKeys', () => {
	beforeEach(() => {
		storeMock.getMeta.mockReset();
		storeMock.getMeta.mockReturnValue(null);
		storeMock.setMetaIfAbsent.mockReset();
		storeMock.setMetaIfAbsent.mockImplementation((_key, value) => value);
		storeMock.countPushDevices.mockReset();
		storeMock.countPushDevices.mockReturnValue(0);
	});

	it('returns env keys when both are configured', async () => {
		privateEnv.SCRAPSCACHE_VAPID_PUBLIC_KEY = 'env-public';
		privateEnv.SCRAPSCACHE_VAPID_PRIVATE_KEY = 'env-private';
		const { getVapidKeys } = await importFreshWebPush();
		expect(await getVapidKeys()).toEqual({ publicKey: 'env-public', privateKey: 'env-private' });
		expect(storeMock.setMetaIfAbsent).not.toHaveBeenCalled();
	});

	it('throws when only one VAPID env key is configured', async () => {
		privateEnv.SCRAPSCACHE_VAPID_PUBLIC_KEY = 'env-public';
		const { getVapidKeys } = await importFreshWebPush();
		await expect(getVapidKeys()).rejects.toThrow('Both SCRAPSCACHE_VAPID_PUBLIC_KEY');
	});

	it('returns stored keys without regenerating', async () => {
		storeMock.getMeta.mockReturnValue(
			JSON.stringify({ publicKey: 'stored-public', privateKey: 'stored-private' })
		);
		const { getVapidKeys } = await importFreshWebPush();
		expect(await getVapidKeys()).toEqual({
			publicKey: 'stored-public',
			privateKey: 'stored-private'
		});
		expect(storeMock.setMetaIfAbsent).not.toHaveBeenCalled();
	});

	it('generates and persists keys, warning once when devices are registered', async () => {
		storeMock.countPushDevices.mockReturnValue(3);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { getVapidKeys } = await importFreshWebPush();

		const first = await getVapidKeys();
		expect(first.publicKey).toBeTruthy();
		expect(first.privateKey).toBeTruthy();
		expect(storeMock.setMetaIfAbsent).toHaveBeenCalledWith(
			'vapid-key-pair-v1',
			JSON.stringify(first)
		);

		await getVapidKeys();

		expect(warn).toHaveBeenCalledTimes(1);
		const payload = JSON.parse(vi.mocked(warn).mock.calls[0][0]) as Record<string, unknown>;
		expect(payload.event).toBe('vapid_key_regenerated');
		expect(payload.registeredDevices).toBe(3);
		expect(warn.mock.calls[0][0]).not.toContain(first.privateKey);
		expect(warn.mock.calls[0][0]).not.toContain(first.publicKey);
	});

	it('generates and persists keys without warning when no devices are registered', async () => {
		storeMock.countPushDevices.mockReturnValue(0);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { getVapidKeys } = await importFreshWebPush();

		await getVapidKeys();

		expect(storeMock.setMetaIfAbsent).toHaveBeenCalledTimes(1);
		expect(warn).not.toHaveBeenCalled();
	});

	it('returns the winning atomic key pair during concurrent initialization', async () => {
		const winner = { publicKey: 'winner-public', privateKey: 'winner-private' };
		storeMock.setMetaIfAbsent.mockReturnValue(JSON.stringify(winner));
		const { getVapidKeys } = await importFreshWebPush();

		expect(await getVapidKeys()).toEqual(winner);
	});

	it('generates uncompressed P-256 keys in web-push url-safe form', async () => {
		const { getVapidKeys } = await importFreshWebPush();
		const keys = await getVapidKeys();
		const publicKey = base64urlToBytes(keys.publicKey);
		const privateKey = base64urlToBytes(keys.privateKey);
		expect(publicKey).toHaveLength(65);
		expect(publicKey[0]).toBe(0x04);
		expect(privateKey).toHaveLength(32);
	});
});

describe('encryptWebPushPayload', () => {
	it('matches the RFC 8291 example ciphertext', async () => {
		const { encryptWebPushPayload } = await importFreshWebPush();
		const body = encryptWebPushPayload({
			plaintext: new TextEncoder().encode('When I grow up, I want to be a watermelon'),
			userPublicKey: base64urlToBytes(
				'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'
			),
			authSecret: base64urlToBytes('BTBZMqHH6r4Tts7J_aSIgg'),
			serverPrivateKey: base64urlToBytes('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'),
			salt: base64urlToBytes('DGv6ra1nlYgDCS1FRnbzlw')
		});
		expect(bytesToBase64url(body)).toBe(
			'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'
		);
	});
});

describe('sendReminderTick', () => {
	beforeEach(() => {
		storeMock.getMeta.mockReset();
		storeMock.getMeta.mockReturnValue(null);
		storeMock.setMetaIfAbsent.mockReset();
		storeMock.setMetaIfAbsent.mockImplementation((_key, value) => value);
		storeMock.countPushDevices.mockReset();
		storeMock.countPushDevices.mockReturnValue(0);
		storeMock.vapidSubject = 'https://scrapscache.com';
	});

	async function validDevice() {
		const { p256 } = await import('@noble/curves/nist.js');
		const userPrivate = p256.utils.randomSecretKey();
		const auth = new Uint8Array(16);
		crypto.getRandomValues(auth);
		return {
			accountId: 'account',
			deviceId: 'device',
			wakeId: 'A'.repeat(43),
			fireAt: 1_700_000_000_000,
			endpoint: 'https://fcm.googleapis.com/fcm/send/fake-token',
			p256dh: bytesToBase64url(p256.getPublicKey(userPrivate, false)),
			auth: bytesToBase64url(auth)
		};
	}

	it('posts an aes128gcm body with string headers via fetch', async () => {
		const fetchMock = vi.fn(async () => new Response(null, { status: 201 }));
		vi.stubGlobal('fetch', fetchMock);
		const { sendReminderTick } = await importFreshWebPush();

		await expect(sendReminderTick(await validDevice())).resolves.toBe('sent');

		expect(fetchMock).toHaveBeenCalledOnce();
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('https://fcm.googleapis.com/fcm/send/fake-token');
		expect(init.method).toBe('POST');
		const headers = init.headers as Record<string, string>;
		for (const value of Object.values(headers)) expect(typeof value).toBe('string');
		expect(headers.TTL).toBe('86400');
		expect(headers.Urgency).toBe('high');
		expect(headers['Content-Encoding']).toBe('aes128gcm');
		expect(headers.Authorization).toMatch(
			/^vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=[A-Za-z0-9_-]+$/
		);
		const jwtPayload = JSON.parse(
			new TextDecoder().decode(base64urlToBytes(headers.Authorization.split('.')[1]))
		) as { aud: string; sub: string };
		expect(jwtPayload.aud).toBe('https://fcm.googleapis.com');
		expect(jwtPayload.sub).toBe('https://scrapscache.com');
		expect(init.body).toBeInstanceOf(Uint8Array);
		const body = init.body as Uint8Array;
		expect(body.byteLength).toBeGreaterThan(86);
		expect(new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0)).toBe(4096);
		expect(body[20]).toBe(65);
		expect(body[21]).toBe(0x04);
	});

	it('treats 404 and 410 as gone subscriptions', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(null, { status: 410 }))
		);
		const { sendReminderTick } = await importFreshWebPush();
		await expect(sendReminderTick(await validDevice())).resolves.toBe('gone');
	});

	it('uses the runtime VAPID subject on the next delivery', async () => {
		storeMock.vapidSubject = 'mailto:ops@example.com';
		const fetchMock = vi.fn(async () => new Response(null, { status: 201 }));
		vi.stubGlobal('fetch', fetchMock);
		const { sendReminderTick } = await importFreshWebPush();

		await sendReminderTick(await validDevice());

		const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		const headers = init.headers as Record<string, string>;
		const payload = JSON.parse(
			new TextDecoder().decode(base64urlToBytes(headers.Authorization.split('.')[1]))
		) as { sub: string };
		expect(payload.sub).toBe('mailto:ops@example.com');
	});

	it('does not follow a redirect from the push service', async () => {
		const fetchMock = vi.fn(
			async () =>
				new Response(null, { status: 307, headers: { location: 'https://10.0.0.8/push' } })
		);
		vi.stubGlobal('fetch', fetchMock);
		vi.spyOn(console, 'info').mockImplementation(() => {});
		const { sendReminderTick } = await importFreshWebPush();

		await expect(sendReminderTick(await validDevice())).resolves.toBe('failed');

		expect(fetchMock).toHaveBeenCalledOnce();
		const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(init.redirect).toBe('manual');
	});

	it('drops a stored endpoint that is not on a push service without contacting it', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const info = vi.spyOn(console, 'info').mockImplementation(() => {});
		const { sendReminderTick } = await importFreshWebPush();
		const device = { ...(await validDevice()), endpoint: 'https://push.attacker.example/sub' };

		await expect(sendReminderTick(device)).resolves.toBe('gone');

		expect(fetchMock).not.toHaveBeenCalled();
		expect(info).toHaveBeenCalledOnce();
		expect(String(info.mock.calls[0]?.[0])).not.toContain('attacker');
	});

	it('returns failed when fetch throws', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new Error('network');
			})
		);
		const info = vi.spyOn(console, 'info').mockImplementation(() => {});
		const { sendReminderTick } = await importFreshWebPush();
		await expect(sendReminderTick(await validDevice())).resolves.toBe('failed');
		expect(info).toHaveBeenCalled();
		expect(JSON.parse(String(info.mock.calls[0]?.[0]))).toMatchObject({
			event: 'reminder_wake_failed',
			status: null,
			message: 'network'
		});
	});

	it('returns failed for a subscription whose keys cannot encrypt a push', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const info = vi.spyOn(console, 'info').mockImplementation(() => {});
		const { sendReminderTick } = await importFreshWebPush();
		const device = { ...(await validDevice()), p256dh: 'AAAA' };

		await expect(sendReminderTick(device)).resolves.toBe('failed');
		expect(fetchMock).not.toHaveBeenCalled();
		expect(String(info.mock.calls[0]?.[0])).toContain('Push subscription keys are invalid');
	});

	it('gives up on a push service that does not answer within 10 seconds', async () => {
		const signals: AbortSignal[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(
				(_url: string, init: RequestInit) =>
					new Promise((_resolve, reject) => {
						signals.push(init.signal!);
						init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
					})
			)
		);
		vi.spyOn(console, 'info').mockImplementation(() => {});
		const { sendReminderTick } = await importFreshWebPush();
		const device = await validDevice();
		vi.useFakeTimers();

		const result = sendReminderTick(device);
		await vi.advanceTimersByTimeAsync(10_000);

		await expect(result).resolves.toBe('failed');
		expect(signals[0]?.aborted).toBe(true);
	});
});
