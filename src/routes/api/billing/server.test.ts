// The billing routes against real stores: what each caller is told, and what a
// purchase or a store's message leaves behind.
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { privateEnv } from '../../../tests/env';

vi.mock('#lib/server/db.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/server/db.js')>();
	const { createClient } = await import('@libsql/client/node');
	const db = actual.createDb({
		relay: createClient({ url: ':memory:' }),
		ops: createClient({ url: ':memory:' })
	});
	return { ...actual, getDb: () => db };
});

const apple = vi.hoisted(() => ({
	purchase: vi.fn(),
	verify: vi.fn(),
	notification: vi.fn()
}));
vi.mock('#lib/server/billing/apple.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/server/billing/apple.js')>()),
	stateFromPurchase: apple.purchase,
	verifyAppleJws: apple.verify,
	stateFromNotification: apple.notification
}));

import { getDb } from '#lib/server/db.js';
import { AppleVerificationError } from '#lib/server/billing/apple.js';
import { getBillingStore, type SubscriptionState } from '#lib/server/billing/store.js';
import { clearPriceCache } from '#lib/server/billing/stripe.js';
import { getSyncAuth } from '#lib/server/syncAuth.js';
import { getSyncStore } from '#lib/server/syncStore.js';
import { DEFAULT_MAX_ACCOUNT_BYTES } from '#lib/server/operatorConfig.js';
import { GET as status } from './+server';
import { POST as checkout } from './checkout/+server';
import { POST as portal } from './portal/+server';
import { POST as cover } from './cover/+server';
import { POST as purchase } from './apple/transactions/+server';
import { POST as notify } from './apple/notifications/+server';
import { POST as webhook } from './stripe/webhook/+server';
import { POST as withdrawal } from './withdraw/+server';
import { DELETE as deleteAccount } from '../sync/account/+server';

const DAY_MS = 24 * 60 * 60 * 1000;
const PLAN_BYTES = 5_000_000_000;
const ORIGIN = 'https://notes.example';

type Handler = (event: never) => Response | Promise<Response>;

async function call(
	handler: Handler,
	path: string,
	options: {
		method?: string;
		token?: string;
		body?: unknown;
		headers?: Record<string, string>;
	} = {}
): Promise<Response> {
	const headers = new Headers(options.headers);
	if (options.token) headers.set('authorization', `Bearer ${options.token}`);
	const body =
		options.body === undefined
			? undefined
			: typeof options.body === 'string'
				? options.body
				: JSON.stringify(options.body);
	const request = new Request(`${ORIGIN}${path}`, {
		method: options.method ?? (body === undefined ? 'GET' : 'POST'),
		headers,
		body
	});
	return handler({
		request,
		url: new URL(request.url),
		getClientAddress: () => '203.0.113.7'
	} as never);
}

let accounts = 0;
/** A new synced workspace: its account and a sign-in to it. */
async function workspace(): Promise<{ id: string; token: string }> {
	const id = `account-${(accounts += 1)}`;
	await getSyncStore().createAccount(id, 'credential');
	return { id, token: (await getSyncAuth().createSyncSession(id)).accessToken };
}

function paid(overrides: Partial<SubscriptionState> = {}): SubscriptionState {
	const now = Date.now();
	return {
		source: 'apple',
		externalId: `tx-${accounts}-${now}`,
		planId: 'plus',
		maxBytes: PLAN_BYTES,
		periodEnd: now + 30 * DAY_MS,
		entitledUntil: now + 37 * DAY_MS,
		renews: true,
		at: now,
		...overrides
	};
}

const stripeCalls: { method: string; path: string; body: URLSearchParams }[] = [];
let stripeAnswers: Map<string, unknown>;

beforeEach(async () => {
	privateEnv.SCRAPSCACHE_BILLING_PLANS = '[{"id":"plus","name":"Plus","bytes":5000000000}]';
	privateEnv.SCRAPSCACHE_ORIGIN = ORIGIN;
	privateEnv.SCRAPSCACHE_IOS_APP_IDS = 'ABCDE12345.com.example.notes';
	privateEnv.SCRAPSCACHE_STRIPE_SECRET_KEY = 'sk_test_1';
	privateEnv.SCRAPSCACHE_STRIPE_WEBHOOK_SECRET = 'whsec_1';
	apple.purchase.mockReset();
	apple.verify.mockReset();
	apple.notification.mockReset();
	clearPriceCache();
	stripeCalls.length = 0;
	stripeAnswers = new Map<string, unknown>([
		[
			'GET /v1/prices',
			{
				data: [
					{
						id: 'price_month',
						lookup_key: 'scrapscache-plus-month',
						unit_amount: 300,
						currency: 'eur',
						tax_behavior: 'inclusive',
						recurring: { interval: 'month', interval_count: 1 }
					}
				]
			}
		],
		['POST /v1/checkout/sessions', { url: 'https://checkout.stripe.com/c/pay_1' }],
		['POST /v1/billing_portal/sessions', { url: 'https://billing.stripe.com/p/1' }]
	]);
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string, init: RequestInit = {}) => {
			const url = new URL(input);
			const method = init.method ?? 'GET';
			stripeCalls.push({
				method,
				path: url.pathname,
				body: new URLSearchParams(String(init.body ?? ''))
			});
			const answer = stripeAnswers.get(`${method} ${url.pathname}`);
			if (answer === undefined)
				return Response.json({ error: { code: 'resource_missing' } }, { status: 404 });
			return answer instanceof Response ? answer.clone() : Response.json(answer);
		})
	);
	const db = getDb();
	await db.ready;
	// Each test asks from a fresh allowance.
	await db.ops.execute('DELETE FROM rate_buckets');
});

afterEach(() => vi.unstubAllGlobals());

describe('GET /api/billing', () => {
	it('answers 404 on a server that sells nothing', async () => {
		delete privateEnv.SCRAPSCACHE_BILLING_PLANS;
		expect((await call(status, '/api/billing')).status).toBe(404);
		const { token } = await workspace();
		expect((await call(status, '/api/billing', { token })).status).toBe(404);
	});

	it('still shows a plan to the workspace that holds it after it was taken off sale', async () => {
		const { id, token } = await workspace();
		await getBillingStore().cover(id, await getBillingStore().record(paid()));
		privateEnv.SCRAPSCACHE_BILLING_PLANS = '[]';
		const body = (await (await call(status, '/api/billing', { token })).json()) as {
			plans: unknown[];
			subscription: { planId: string };
		};
		expect(body.plans).toEqual([{ id: 'plus', name: 'Plus', bytes: PLAN_BYTES, prices: {} }]);
		expect(body.subscription.planId).toBe('plus');
	});

	it('lists the plans and their web prices to anyone, and no subscription', async () => {
		const response = await call(status, '/api/billing');
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.json()).toEqual({
			plans: [
				{
					id: 'plus',
					name: 'Plus',
					bytes: PLAN_BYTES,
					prices: { month: { amount: 300, currency: 'eur', taxExclusive: false } }
				}
			],
			freeBytes: DEFAULT_MAX_ACCOUNT_BYTES,
			appleBundleIds: ['com.example.notes'],
			subscription: null
		});
	});

	it('tells a signed-in workspace what covers it, and refuses a bad sign-in', async () => {
		const { id, token } = await workspace();
		const state = paid();
		await getBillingStore().cover(id, await getBillingStore().record(state));
		expect(
			((await (await call(status, '/api/billing', { token })).json()) as { subscription: unknown })
				.subscription
		).toEqual({
			planId: 'plus',
			source: 'apple',
			periodEnd: state.periodEnd,
			entitledUntil: state.entitledUntil,
			renews: true,
			workspaces: 1,
			withdrawUntil: null
		});
		expect((await call(status, '/api/billing', { token: 'x'.repeat(43) })).status).toBe(401);
	});

	it('still lists the plans, without web prices, when Stripe cannot be asked', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		stripeAnswers.delete('GET /v1/prices');
		const body = (await (await call(status, '/api/billing')).json()) as {
			plans: { prices: object }[];
		};
		expect(body.plans).toHaveLength(1);
		expect(body.plans[0].prices).toEqual({});
	});

	it('refuses an address that asks too often', async () => {
		const answers = [];
		for (let index = 0; index < 32; index += 1)
			answers.push((await call(status, '/api/billing')).status);
		expect(answers.slice(0, 30).every((code) => code === 200)).toBe(true);
		expect(answers.at(-1)).toBe(429);
	});
});

describe('POST /api/billing/checkout', () => {
	it('answers with Stripe’s page, and tells Stripe a name that is not the account', async () => {
		const { id, token } = await workspace();
		const response = await call(checkout, '/api/billing/checkout', {
			token,
			body: { planId: 'plus', interval: 'month' }
		});
		expect(await response.json()).toEqual({ url: 'https://checkout.stripe.com/c/pay_1' });
		const sent = stripeCalls.find((entry) => entry.path === '/v1/checkout/sessions')!.body;
		const name = sent.get('client_reference_id')!;
		expect(name).not.toContain(id);
		expect([...sent.values()].join(' ')).not.toContain(id);
		expect(await getBillingStore().checkoutAccount(name)).toBe(id);
		expect(sent.get('success_url')).toBe(`${ORIGIN}/#plan=paid`);
	});

	it('needs a sign-in, a plan that exists and an interval that is sold', async () => {
		const { token } = await workspace();
		const post = (body: unknown, auth?: string) =>
			call(checkout, '/api/billing/checkout', { token: auth, body });
		expect((await post({ planId: 'plus', interval: 'month' })).status).toBe(401);
		expect((await post({ planId: 'max', interval: 'month' }, token)).status).toBe(400);
		expect((await post({ planId: 'plus', interval: 'week' }, token)).status).toBe(400);
		// No yearly price at Stripe.
		expect((await post({ planId: 'plus', interval: 'year' }, token)).status).toBe(409);
		expect((await post('nonsense', token)).status).toBe(400);
	});

	it('starts no second subscription for a workspace that has a plan, renewing or set to end', async () => {
		const { id, token } = await workspace();
		await getBillingStore().cover(id, await getBillingStore().record(paid({ renews: false })));
		const response = await call(checkout, '/api/billing/checkout', {
			token,
			body: { planId: 'plus', interval: 'month' }
		});
		expect(response.status).toBe(409);
		expect(stripeCalls.some((entry) => entry.method === 'POST')).toBe(false);
	});

	it('is not there on a server without web checkout', async () => {
		delete privateEnv.SCRAPSCACHE_STRIPE_SECRET_KEY;
		const { token } = await workspace();
		expect(
			(
				await call(checkout, '/api/billing/checkout', {
					token,
					body: { planId: 'plus', interval: 'month' }
				})
			).status
		).toBe(404);
	});
});

describe('POST /api/billing/portal', () => {
	it('opens Stripe’s portal for a web subscription only', async () => {
		const web = await workspace();
		await getBillingStore().cover(
			web.id,
			await getBillingStore().record(
				paid({ source: 'stripe', externalId: 'sub_9', customerId: 'cus_9' })
			)
		);
		const response = await call(portal, '/api/billing/portal', {
			token: web.token,
			method: 'POST'
		});
		expect(await response.json()).toEqual({ url: 'https://billing.stripe.com/p/1' });
		expect(stripeCalls.at(-1)!.body.get('customer')).toBe('cus_9');

		const phone = await workspace();
		await getBillingStore().cover(phone.id, await getBillingStore().record(paid()));
		expect(
			(await call(portal, '/api/billing/portal', { token: phone.token, method: 'POST' })).status
		).toBe(404);
		const none = await workspace();
		expect(
			(await call(portal, '/api/billing/portal', { token: none.token, method: 'POST' })).status
		).toBe(404);
	});
});

describe('POST /api/billing/withdraw', () => {
	const ended = {
		id: 'sub_w',
		status: 'canceled',
		customer: 'cus_w',
		ended_at: 1,
		items: { data: [] }
	};

	/** A workspace under a web purchase made so many days ago. */
	async function bought(daysAgo: number, externalId = 'sub_w') {
		const web = await workspace();
		await getBillingStore().cover(
			web.id,
			await getBillingStore().record(
				paid({
					source: 'stripe',
					externalId,
					customerId: 'cus_w',
					startedAt: Date.now() - daysAgo * DAY_MS
				})
			)
		);
		return web;
	}
	const ask = (token: string) =>
		call(withdrawal, '/api/billing/withdraw', { token, method: 'POST' });

	it('offers withdrawal for 14 days after a web purchase, and carries it out', async () => {
		const web = await bought(3);
		const before = Date.now();
		const told = (await (await call(status, '/api/billing', { token: web.token })).json()) as {
			subscription: { withdrawUntil: number };
		};
		expect(told.subscription.withdrawUntil).toBeGreaterThan(before + 11 * DAY_MS);
		stripeAnswers.set('GET /v1/payment_intents', { data: [{ id: 'pi_w', status: 'succeeded' }] });
		stripeAnswers.set('POST /v1/refunds', { id: 're_w' });
		stripeAnswers.set('DELETE /v1/subscriptions/sub_w', ended);
		stripeAnswers.set('GET /v1/subscriptions/sub_w', {
			...ended,
			items: { data: [{ price: { metadata: { scrapscache_plan: 'plus' } } }] }
		});
		const response = await ask(web.token);
		expect(response.status).toBe(200);
		const receipt = (await response.json()) as {
			receivedAt: number;
			refunded: boolean;
			ended: boolean;
		};
		expect(receipt).toMatchObject({ refunded: true, ended: true });
		expect(receipt.receivedAt).toBeGreaterThanOrEqual(before);
		expect(
			stripeCalls.find((sent) => sent.path === '/v1/refunds')?.body.get('payment_intent')
		).toBe('pi_w');
		// The plan is over, so there is nothing left to withdraw from.
		expect((await getBillingStore().subscriptionOf(web.id))!.entitledUntil).toBeLessThanOrEqual(
			Date.now()
		);
		expect((await ask(web.token)).status).toBe(409);
	});

	it('refuses after the time has passed, for an App Store purchase and without a plan', async () => {
		const late = await bought(16, 'sub_late');
		expect((await ask(late.token)).status).toBe(409);
		const phone = await workspace();
		await getBillingStore().cover(phone.id, await getBillingStore().record(paid()));
		expect((await ask(phone.token)).status).toBe(409);
		expect((await ask((await workspace()).token)).status).toBe(409);
		expect((await call(withdrawal, '/api/billing/withdraw', { method: 'POST' })).status).toBe(401);
		expect(stripeCalls).toEqual([]);
	});

	it('leaves a second withdrawal of the same workspace to the operator', async () => {
		const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const web = await bought(2, 'sub_first');
		stripeAnswers.set('GET /v1/payment_intents', { data: [] });
		stripeAnswers.set('DELETE /v1/subscriptions/sub_first', ended);
		stripeAnswers.set('GET /v1/subscriptions/sub_first', {
			...ended,
			id: 'sub_first',
			items: { data: [{ price: { metadata: { scrapscache_plan: 'plus' } } }] }
		});
		expect(await (await ask(web.token)).json()).toMatchObject({ refunded: true, ended: true });

		// Bought again, and withdrawn from again.
		await getBillingStore().cover(
			web.id,
			await getBillingStore().record(
				paid({
					source: 'stripe',
					externalId: 'sub_second',
					customerId: 'cus_2',
					startedAt: Date.now()
				})
			)
		);
		stripeCalls.length = 0;
		const response = await ask(web.token);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ refunded: false, ended: false });
		expect(stripeCalls).toEqual([]);
		expect(said.mock.calls.flat().join(' ')).toContain('billing_withdrawal_repeated');
	});

	it('reports a refund that went through when Stripe does not end the subscription, and a payment on its way', async () => {
		const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const running = {
			id: 'sub_stays',
			status: 'active',
			customer: 'cus_w',
			items: { data: [{ price: { metadata: { scrapscache_plan: 'plus' } } }] }
		};
		const web = await bought(1, 'sub_stays');
		stripeAnswers.set('GET /v1/payment_intents', { data: [{ id: 'pi_s', status: 'succeeded' }] });
		stripeAnswers.set('POST /v1/refunds', { id: 're_s' });
		stripeAnswers.set(
			'DELETE /v1/subscriptions/sub_stays',
			Response.json({ error: { type: 'invalid_request_error' } }, { status: 403 })
		);
		stripeAnswers.set('GET /v1/subscriptions/sub_stays', running);
		expect(await (await ask(web.token)).json()).toMatchObject({ refunded: true, ended: false });
		expect(said.mock.calls.flat().join(' ')).toContain('billing_withdrawal_not_ended');

		const debit = await bought(1, 'sub_debit');
		stripeAnswers.set('GET /v1/payment_intents', { data: [{ id: 'pi_d', status: 'processing' }] });
		stripeAnswers.set('DELETE /v1/subscriptions/sub_debit', ended);
		stripeAnswers.set('GET /v1/subscriptions/sub_debit', { ...ended, id: 'sub_debit' });
		expect(await (await ask(debit.token)).json()).toMatchObject({ refunded: false, ended: true });
		expect(said.mock.calls.flat().join(' ')).toContain('billing_withdrawal_payment_pending');
	});

	it('takes the statement and tells the operator when Stripe refuses this server', async () => {
		const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const web = await bought(1, 'sub_refused');
		stripeAnswers.set(
			'GET /v1/payment_intents',
			Response.json({ error: { type: 'invalid_request_error' } }, { status: 403 })
		);
		const response = await ask(web.token);
		expect(response.status).toBe(200);
		expect(((await response.json()) as { refunded: boolean }).refunded).toBe(false);
		expect(said.mock.calls.flat().join(' ')).toContain('billing_withdrawal_not_carried_out');
	});

	it('receives nothing when Stripe cannot be reached, so the buyer tries again', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const web = await bought(1, 'sub_down');
		stripeAnswers.set(
			'GET /v1/payment_intents',
			Response.json({ error: { type: 'api_error' } }, { status: 500 })
		);
		expect((await ask(web.token)).status).toBe(503);
	});
});

describe('/api/billing/cover', () => {
	it('brings a plan to another workspace of a device that holds both', async () => {
		const holder = await workspace();
		const other = await workspace();
		await getBillingStore().cover(holder.id, await getBillingStore().record(paid()));

		const response = await call(cover, '/api/billing/cover', {
			token: other.token,
			body: { from: holder.token }
		});
		expect(response.status).toBe(200);
		expect((await getSyncStore().sync(other.id, 0, [], [])).usage.maxBytes).toBe(PLAN_BYTES);
		expect((await getBillingStore().subscriptionOf(holder.id))?.workspaces).toBe(2);
	});

	it('refuses without a sign-in to the workspace that has the plan', async () => {
		const holder = await workspace();
		const other = await workspace();
		await getBillingStore().cover(holder.id, await getBillingStore().record(paid()));
		const post = (from: unknown) =>
			call(cover, '/api/billing/cover', { token: other.token, body: { from } });
		expect((await post(holder.id)).status).toBe(401);
		expect((await post('x'.repeat(43))).status).toBe(401);
		expect((await post(other.token)).status).toBe(401);
		expect(await getBillingStore().subscriptionOf(other.id)).toBeNull();
	});

	it('refuses a workspace with no plan, and one whose plan lapsed', async () => {
		const holder = await workspace();
		const other = await workspace();
		const post = () =>
			call(cover, '/api/billing/cover', { token: other.token, body: { from: holder.token } });
		expect((await post()).status).toBe(404);

		const lapsed = await getBillingStore().record(paid({ entitledUntil: Date.now() - 1 }));
		await getBillingStore().cover(holder.id, lapsed);
		expect((await post()).status).toBe(404);
	});

	it('refuses a workspace that holds more than the plan has room for', async () => {
		const holder = await workspace();
		const other = await workspace();
		await getBillingStore().cover(
			holder.id,
			await getBillingStore().record(paid({ maxBytes: 600 }))
		);
		await getSyncStore().sync(
			other.id,
			0,
			[{ id: 'r', slot: 'a'.repeat(64), ciphertext: 'x'.repeat(200) }],
			[]
		);
		const response = await call(cover, '/api/billing/cover', {
			token: other.token,
			body: { from: holder.token }
		});
		expect(response.status).toBe(409);
		expect(await getBillingStore().subscriptionOf(other.id)).toBeNull();
	});
});

describe('POST /api/billing/apple/transactions', () => {
	it('puts the workspace under the verified purchase and answers with its plan', async () => {
		const { id, token } = await workspace();
		const state = paid({ externalId: '2000000000000001' });
		apple.purchase.mockResolvedValue(state);
		const response = await call(purchase, '/api/billing/apple/transactions', {
			token,
			body: { signedTransaction: 'signed.transaction.jws', signedRenewal: 'signed.renewal.jws' }
		});
		expect(response.status).toBe(200);
		expect(apple.purchase.mock.calls[0].slice(0, 2)).toEqual([
			'signed.transaction.jws',
			'signed.renewal.jws'
		]);
		expect(
			((await response.json()) as { subscription: { planId: string } }).subscription.planId
		).toBe('plus');
		expect((await getBillingStore().subscriptionOf(id))?.id).toBe('apple:2000000000000001');
	});

	it('covers nothing for a purchase that cannot be verified', async () => {
		const { id, token } = await workspace();
		apple.purchase.mockRejectedValue(new AppleVerificationError('Signature does not match'));
		const response = await call(purchase, '/api/billing/apple/transactions', {
			token,
			body: { signedTransaction: 'forged' }
		});
		expect(response.status).toBe(400);
		// The reason stays on the server.
		expect(await response.json()).toEqual({ error: 'The purchase could not be verified' });
		expect(await getBillingStore().subscriptionOf(id)).toBeNull();
	});

	it('needs a sign-in and a purchase, and an app this server names', async () => {
		const { token } = await workspace();
		const post = (body: unknown, auth?: string) =>
			call(purchase, '/api/billing/apple/transactions', { token: auth, body });
		expect((await post({ signedTransaction: 'x' })).status).toBe(401);
		expect((await post({}, token)).status).toBe(400);
		delete privateEnv.SCRAPSCACHE_IOS_APP_IDS;
		expect((await post({ signedTransaction: 'x' }, token)).status).toBe(404);
		expect(apple.purchase).not.toHaveBeenCalled();
	});

	it('puts any number of workspaces under one purchase', async () => {
		apple.purchase.mockResolvedValue(paid({ externalId: '2000000000000002' }));
		for (const { token, id } of [await workspace(), await workspace(), await workspace()]) {
			const response = await call(purchase, '/api/billing/apple/transactions', {
				token,
				body: { signedTransaction: 'x' }
			});
			expect(response.status).toBe(200);
			expect((await getBillingStore().subscriptionOf(id))?.externalId).toBe('2000000000000002');
		}
	});
});

describe('POST /api/billing/apple/notifications', () => {
	const post = (body: unknown = { signedPayload: 'signed.notification.jws' }) =>
		call(notify, '/api/billing/apple/notifications', { body });

	it('records what a genuine notification says about a subscription', async () => {
		const { id } = await workspace();
		const state = paid({ externalId: '2000000000000003' });
		await getBillingStore().cover(id, await getBillingStore().record(state));
		apple.verify.mockResolvedValue({ notificationType: 'REFUND', signedDate: Date.now() });
		apple.notification.mockResolvedValue({
			...state,
			periodEnd: Date.now() - 1,
			entitledUntil: Date.now() - 1,
			renews: false,
			at: state.at + 1
		});
		expect((await post()).status).toBe(200);
		expect((await getSyncStore().sync(id, 0, [], [])).usage.maxBytes).toBe(
			DEFAULT_MAX_ACCOUNT_BYTES
		);
	});

	it('refuses what the App Store did not sign, and records nothing', async () => {
		apple.verify.mockRejectedValue(
			new AppleVerificationError('Certificate chain does not end at Apple')
		);
		expect((await post()).status).toBe(400);
		expect((await post({})).status).toBe(400);
		expect(apple.notification).not.toHaveBeenCalled();
	});

	it('takes a genuine notification that has nothing for this server, so it is not sent again', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		apple.verify.mockResolvedValue({ notificationType: 'TEST', signedDate: Date.now() });
		apple.notification.mockResolvedValue(null);
		expect((await post()).status).toBe(200);
		apple.notification.mockRejectedValue(
			new AppleVerificationError('Purchase is from another app')
		);
		expect((await post()).status).toBe(200);
	});

	it('fails, so the App Store sends it again, when it cannot be recorded', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		apple.verify.mockResolvedValue({ notificationType: 'DID_RENEW', signedDate: Date.now() });
		apple.notification.mockRejectedValue(new Error('database is locked'));
		expect((await post()).status).toBe(503);
	});

	it('is not there on a server that names no app', async () => {
		delete privateEnv.SCRAPSCACHE_IOS_APP_IDS;
		expect((await post()).status).toBe(404);
	});
});

describe('POST /api/billing/stripe/webhook', () => {
	function signed(event: unknown, secret = 'whsec_1') {
		const body = JSON.stringify(event);
		const timestamp = Math.floor(Date.now() / 1000);
		const digest = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
		return { body, headers: { 'stripe-signature': `t=${timestamp},v1=${digest}` } };
	}
	const paidFor = (checkoutName: string) => ({
		id: 'sub_42',
		status: 'active',
		customer: 'cus_42',
		metadata: { scrapscache_checkout: checkoutName },
		items: {
			data: [
				{
					current_period_start: Math.floor(Date.now() / 1000),
					current_period_end: Math.floor(Date.now() / 1000) + 30 * 86_400,
					price: { id: 'price_month', metadata: { scrapscache_plan: 'plus' } }
				}
			]
		}
	});

	it('gives the workspace that paid its plan', async () => {
		const { id, token } = await workspace();
		await call(checkout, '/api/billing/checkout', {
			token,
			body: { planId: 'plus', interval: 'month' }
		});
		const name = stripeCalls.at(-1)!.body.get('client_reference_id')!;
		stripeAnswers.set('GET /v1/subscriptions/sub_42', paidFor(name));

		const response = await call(webhook, '/api/billing/stripe/webhook', {
			...signed({
				type: 'checkout.session.completed',
				created: Math.floor(Date.now() / 1000),
				data: { object: { id: 'cs_1', subscription: 'sub_42' } }
			})
		});
		expect(response.status).toBe(200);
		expect((await getSyncStore().sync(id, 0, [], [])).usage.maxBytes).toBe(PLAN_BYTES);
	});

	it('refuses an event Stripe did not sign, before asking Stripe anything', async () => {
		const event = {
			type: 'customer.subscription.updated',
			created: 1,
			data: { object: { id: 'sub_42' } }
		};
		const forged = signed(event, 'whsec_guess');
		expect((await call(webhook, '/api/billing/stripe/webhook', forged)).status).toBe(400);
		expect(
			(await call(webhook, '/api/billing/stripe/webhook', { body: JSON.stringify(event) })).status
		).toBe(400);
		expect(stripeCalls).toHaveLength(0);
	});

	it('fails, so Stripe sends it again, when the subscription cannot be read', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const response = await call(webhook, '/api/billing/stripe/webhook', {
			...signed({
				type: 'customer.subscription.updated',
				created: Math.floor(Date.now() / 1000),
				data: { object: { id: 'sub_404' } }
			})
		});
		expect(response.status).toBe(503);
	});
});

describe('DELETE /api/sync/account with a plan', () => {
	const remove = (token: string) =>
		call(deleteAccount, '/api/sync/account', { token, method: 'DELETE' });

	it('sets a web subscription that covers only this workspace to end', async () => {
		const { id, token } = await workspace();
		await getBillingStore().cover(
			id,
			await getBillingStore().record(
				paid({ source: 'stripe', externalId: 'sub_7', customerId: 'cus_7' })
			)
		);
		stripeAnswers.set('POST /v1/subscriptions/sub_7', {});
		expect((await remove(token)).status).toBe(204);
		expect(stripeCalls.at(-1)).toMatchObject({ method: 'POST', path: '/v1/subscriptions/sub_7' });
		expect(stripeCalls.at(-1)!.body.get('cancel_at_period_end')).toBe('true');
	});

	it('deletes the account when Stripe no longer has the subscription', async () => {
		const { id, token } = await workspace();
		await getBillingStore().cover(
			id,
			await getBillingStore().record(
				paid({ source: 'stripe', externalId: 'sub_gone', customerId: 'cus_gone' })
			)
		);
		// No answer is set for it: the stand-in says 404, as Stripe does.
		expect((await remove(token)).status).toBe(204);
		expect(await getSyncStore().getAuthCredential(id)).toBeNull();
	});

	it('deletes the account and tells the operator when Stripe refuses this server', async () => {
		const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const { id, token } = await workspace();
		await getBillingStore().cover(
			id,
			await getBillingStore().record(
				paid({ source: 'stripe', externalId: 'sub_5', customerId: 'cus_5' })
			)
		);
		const refusal = Response.json({ error: { type: 'invalid_request_error' } }, { status: 401 });
		stripeAnswers.set('POST /v1/subscriptions/sub_5', refusal);
		stripeAnswers.set('GET /v1/subscriptions/sub_5', refusal);
		expect((await remove(token)).status).toBe(204);
		expect(await getSyncStore().getAuthCredential(id)).toBeNull();
		expect(said.mock.calls.flat().join(' ')).toContain('billing_renewal_not_stopped');
	});

	it.each([500, 429])('keeps the account when Stripe answers %i', async (status) => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const { id, token } = await workspace();
		await getBillingStore().cover(
			id,
			await getBillingStore().record(
				paid({ source: 'stripe', externalId: `sub_${status}`, customerId: 'cus_8' })
			)
		);
		stripeAnswers.set(
			`POST /v1/subscriptions/sub_${status}`,
			Response.json({ error: { type: 'api_error' } }, { status })
		);
		expect((await remove(token)).status).toBe(503);
		expect(await getSyncStore().getAuthCredential(id)).toBe('credential');
	});

	it('leaves a subscription that another workspace still uses, and an App Store one', async () => {
		const first = await workspace();
		const second = await workspace();
		const web = await getBillingStore().record(
			paid({ source: 'stripe', externalId: 'sub_6', customerId: 'cus_6' })
		);
		await getBillingStore().cover(first.id, web);
		await getBillingStore().cover(second.id, web);
		expect((await remove(first.token)).status).toBe(204);

		const phone = await workspace();
		await getBillingStore().cover(phone.id, await getBillingStore().record(paid()));
		expect((await remove(phone.token)).status).toBe(204);
		expect(stripeCalls.some((entry) => entry.method === 'POST')).toBe(false);
	});
});
