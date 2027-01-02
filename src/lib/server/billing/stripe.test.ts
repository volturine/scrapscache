import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanupTestDbs, testDb } from '../testDb';
import { SyncStore } from '../syncStore';
import type { BillingConfig } from './config';
import { BillingStore } from './store';
import {
	PLAN_METADATA_KEY,
	STRIPE_API_VERSION,
	applyStripeEvent,
	clearPriceCache,
	createCheckout,
	createPortal,
	planPrices,
	stopRenewal,
	stripeState,
	verifyWebhook,
	withdraw
} from './stripe';

const DAY_MS = 24 * 60 * 60 * 1000;
const SECRET = 'whsec_test';
const config: BillingConfig = {
	plans: [{ id: 'plus', name: 'Plus', bytes: 5_000_000_000 }],
	graceMs: 7 * DAY_MS,
	maxWorkspaces: 3,
	stripe: {
		secretKey: 'sk_test_123456',
		webhookSecret: SECRET,
		checkoutParams: 'managed_payments[enabled]=true&allow_promotion_codes=true'
	},
	appleBundleIds: []
};

const monthPrice = {
	id: 'price_month',
	lookup_key: 'scrapscache-plus-month',
	unit_amount: 300,
	currency: 'eur',
	tax_behavior: 'inclusive',
	metadata: { [PLAN_METADATA_KEY]: 'plus' },
	recurring: { interval: 'month', interval_count: 1 }
};
const yearPrice = {
	...monthPrice,
	id: 'price_year',
	lookup_key: 'scrapscache-plus-year',
	unit_amount: 3000,
	recurring: { interval: 'year', interval_count: 1 }
};

type Call = { method: string; url: URL; headers: Headers; body: URLSearchParams };
let calls: Call[];
let answers: Map<string, unknown>;

beforeEach(() => {
	calls = [];
	answers = new Map<string, unknown>([['GET /v1/prices', { data: [monthPrice, yearPrice] }]]);
	clearPriceCache();
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string, init: RequestInit = {}) => {
			const url = new URL(input);
			const method = init.method ?? 'GET';
			calls.push({
				method,
				url,
				headers: new Headers(init.headers),
				body: new URLSearchParams(String(init.body ?? ''))
			});
			const answer = answers.get(`${method} ${url.pathname}`);
			if (answer instanceof Response) return answer.clone();
			return answer === undefined
				? Response.json(
						{ error: { type: 'invalid_request_error', code: 'resource_missing' } },
						{ status: 404 }
					)
				: Response.json(answer);
		})
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	cleanupTestDbs();
});

function subscription(overrides: Record<string, unknown> = {}) {
	const now = Math.floor(Date.now() / 1000);
	return {
		id: 'sub_1',
		status: 'active',
		customer: 'cus_1',
		cancel_at_period_end: false,
		cancel_at: null,
		ended_at: null,
		metadata: {},
		items: {
			data: [
				{
					current_period_start: now - 86_400,
					current_period_end: now + 29 * 86_400,
					price: monthPrice
				}
			]
		},
		...overrides
	};
}

function signature(body: string, at = Date.now(), secret = SECRET): string {
	const timestamp = Math.floor(at / 1000);
	return `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

describe('planPrices', () => {
	it('lists each plan’s prices by interval and asks Stripe once', async () => {
		const prices = await planPrices(config);
		expect(prices.get('plus')).toEqual({
			month: { id: 'price_month', amount: 300, currency: 'eur', taxExclusive: false },
			year: { id: 'price_year', amount: 3000, currency: 'eur', taxExclusive: false }
		});
		await planPrices(config);
		expect(calls).toHaveLength(1);
		expect(calls[0].url.searchParams.getAll('lookup_keys[]')).toEqual([
			'scrapscache-plus-month',
			'scrapscache-plus-year'
		]);
		expect(calls[0].headers.get('authorization')).toBe('Bearer sk_test_123456');
		expect(calls[0].headers.get('stripe-version')).toBe(STRIPE_API_VERSION);
	});

	it('offers no price whose period differs from what its key says', async () => {
		answers.set('GET /v1/prices', {
			data: [{ ...monthPrice, recurring: { interval: 'week', interval_count: 1 } }, yearPrice]
		});
		expect(Object.keys((await planPrices(config)).get('plus') ?? {})).toEqual(['year']);
	});

	it('asks nothing of Stripe when it is not configured', async () => {
		expect((await planPrices({ ...config, stripe: null })).size).toBe(0);
		expect(calls).toHaveLength(0);
	});
});

describe('createCheckout', () => {
	it('opens a subscription checkout that names the checkout, never an account', async () => {
		answers.set('POST /v1/checkout/sessions', { url: 'https://checkout.stripe.com/c/pay_1' });
		const url = await createCheckout(config, {
			planId: 'plus',
			interval: 'year',
			checkoutId: 'checkout-name',
			returnUrl: (outcome) => `https://notes.example/#plan=${outcome}`
		});
		expect(url).toBe('https://checkout.stripe.com/c/pay_1');
		const sent = Object.fromEntries(calls.at(-1)!.body);
		expect(sent).toEqual({
			mode: 'subscription',
			'line_items[0][price]': 'price_year',
			'line_items[0][quantity]': '1',
			client_reference_id: 'checkout-name',
			'subscription_data[metadata][scrapscache_checkout]': 'checkout-name',
			success_url: 'https://notes.example/#plan=paid',
			cancel_url: 'https://notes.example/#plan=cancelled',
			// The operator's own parameters.
			'managed_payments[enabled]': 'true',
			allow_promotion_codes: 'true'
		});
	});

	it('opens nothing for a plan Stripe has no price for', async () => {
		answers.set('GET /v1/prices', { data: [monthPrice] });
		expect(
			await createCheckout(config, {
				planId: 'plus',
				interval: 'year',
				checkoutId: 'c',
				returnUrl: () => 'https://notes.example/'
			})
		).toBeNull();
		expect(calls.some((call) => call.method === 'POST')).toBe(false);
	});

	it('says which request Stripe refused without quoting what was sent', async () => {
		await expect(
			createCheckout(config, {
				planId: 'plus',
				interval: 'month',
				checkoutId: 'c',
				returnUrl: () => 'https://notes.example/'
			})
		).rejects.toThrow('Stripe refused POST checkout: resource_missing');
	});
});

describe('createPortal and stopRenewal', () => {
	it('opens the portal for the subscription’s customer', async () => {
		answers.set('POST /v1/billing_portal/sessions', { url: 'https://billing.stripe.com/p/1' });
		expect(await createPortal(config, 'cus_1', 'https://notes.example/')).toBe(
			'https://billing.stripe.com/p/1'
		);
		expect(Object.fromEntries(calls.at(-1)!.body)).toEqual({
			customer: 'cus_1',
			return_url: 'https://notes.example/'
		});
	});

	it('sets a subscription to end with its paid period', async () => {
		answers.set('POST /v1/subscriptions/sub_1', subscription());
		await stopRenewal(config, 'sub_1');
		expect(Object.fromEntries(calls.at(-1)!.body)).toEqual({ cancel_at_period_end: 'true' });
	});

	it('has nothing to stop when Stripe no longer has it, or it has ended there', async () => {
		await stopRenewal(config, 'sub_gone');
		const refusal = Response.json({ error: { type: 'invalid_request_error' } }, { status: 400 });
		answers.set('POST /v1/subscriptions/sub_1', refusal);
		answers.set('GET /v1/subscriptions/sub_1', subscription({ status: 'canceled' }));
		await stopRenewal(config, 'sub_1');
	});

	it('fails on a refusal that leaves the subscription renewing', async () => {
		const refusal = Response.json({ error: { type: 'invalid_request_error' } }, { status: 400 });
		answers.set('POST /v1/subscriptions/sub_1', refusal);
		answers.set('GET /v1/subscriptions/sub_1', subscription());
		await expect(stopRenewal(config, 'sub_1')).rejects.toMatchObject({ status: 400 });
		answers.set(
			'POST /v1/subscriptions/sub_1',
			Response.json({ error: { type: 'invalid_request_error' } }, { status: 403 })
		);
		await expect(stopRenewal(config, 'sub_1')).rejects.toMatchObject({ status: 403 });
	});
});

describe('withdraw', () => {
	const held = { externalId: 'sub_1', customerId: 'cus_1' };
	const ended = () => subscription({ status: 'canceled', ended_at: Math.floor(Date.now() / 1000) });

	it('refunds every payment made, ends the subscription and records that it ended', async () => {
		const store = new BillingStore(testDb());
		const now = Date.now();
		const id = await store.record(stripeState(subscription(), config, now - 1000)!);
		answers.set('GET /v1/payment_intents', {
			data: [
				{ id: 'pi_1', status: 'succeeded' },
				{ id: 'pi_2', status: 'requires_payment_method' }
			]
		});
		answers.set('POST /v1/refunds', { id: 're_1' });
		answers.set('DELETE /v1/subscriptions/sub_1', ended());
		answers.set('GET /v1/subscriptions/sub_1', ended());
		expect(await withdraw(config, store, held, now)).toEqual({ pending: false, ended: true });
		const refunds = calls.filter((call) => call.url.pathname === '/v1/refunds');
		expect(refunds.map((call) => Object.fromEntries(call.body))).toEqual([
			{ payment_intent: 'pi_1', reason: 'requested_by_customer' }
		]);
		// Sent twice, the refund is made once.
		expect(refunds[0].headers.get('idempotency-key')).toBe('withdraw-pi_1');
		expect(
			calls
				.find((call) => call.method === 'GET' && call.url.pathname === '/v1/payment_intents')
				?.url.searchParams.get('customer')
		).toBe('cus_1');
		expect((await store.find(id))!.entitledUntil).toBeLessThanOrEqual(now);
	});

	it('goes on when a payment was refunded already and the subscription has ended', async () => {
		const store = new BillingStore(testDb());
		answers.set('GET /v1/payment_intents', { data: [{ id: 'pi_1', status: 'succeeded' }] });
		answers.set(
			'POST /v1/refunds',
			Response.json({ error: { code: 'charge_already_refunded' } }, { status: 400 })
		);
		answers.set(
			'DELETE /v1/subscriptions/sub_1',
			Response.json({ error: { type: 'invalid_request_error' } }, { status: 400 })
		);
		answers.set('GET /v1/subscriptions/sub_1', ended());
		await withdraw(config, store, held);
	});

	it('fails when a refund is refused, before it ends anything', async () => {
		const store = new BillingStore(testDb());
		answers.set('GET /v1/payment_intents', { data: [{ id: 'pi_1', status: 'succeeded' }] });
		answers.set(
			'POST /v1/refunds',
			Response.json({ error: { type: 'invalid_request_error' } }, { status: 403 })
		);
		await expect(withdraw(config, store, held)).rejects.toMatchObject({ status: 403 });
		expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
	});

	it('says so when a payment is still on its way, and ends the subscription all the same', async () => {
		const store = new BillingStore(testDb());
		answers.set('GET /v1/payment_intents', { data: [{ id: 'pi_1', status: 'processing' }] });
		answers.set('DELETE /v1/subscriptions/sub_1', ended());
		answers.set('GET /v1/subscriptions/sub_1', ended());
		expect(await withdraw(config, store, held)).toEqual({ pending: true, ended: true });
		expect(calls.some((call) => call.url.pathname === '/v1/refunds')).toBe(false);
	});

	it('says so when Stripe leaves the subscription running after the refund', async () => {
		const store = new BillingStore(testDb());
		answers.set('GET /v1/payment_intents', { data: [] });
		answers.set(
			'DELETE /v1/subscriptions/sub_1',
			Response.json({ error: { type: 'invalid_request_error' } }, { status: 403 })
		);
		answers.set('GET /v1/subscriptions/sub_1', subscription());
		expect(await withdraw(config, store, held)).toEqual({ pending: false, ended: false });
	});
});

describe('stripeState', () => {
	const at = Date.now();

	it('gives the plan through the paid period and the grace after it', () => {
		const bought = Math.floor(at / 1000) - 86_400;
		const active = subscription({ start_date: bought });
		const periodEnd = active.items.data[0].current_period_end * 1000;
		expect(stripeState(active, config, at)).toEqual({
			source: 'stripe',
			externalId: 'sub_1',
			customerId: 'cus_1',
			planId: 'plus',
			maxBytes: 5_000_000_000,
			periodEnd,
			entitledUntil: periodEnd + 7 * DAY_MS,
			renews: true,
			startedAt: bought * 1000,
			at
		});
	});

	it('counts an overdue payment from the start of the period it did not pay for', () => {
		const overdue = subscription({ status: 'past_due' });
		const periodStart = overdue.items.data[0].current_period_start * 1000;
		expect(stripeState(overdue, config, at)).toMatchObject({
			periodEnd: periodStart,
			entitledUntil: periodStart + 7 * DAY_MS
		});
	});

	it('does not renew a subscription set to end', () => {
		expect(stripeState(subscription({ cancel_at_period_end: true }), config, at)?.renews).toBe(
			false
		);
		expect(stripeState(subscription({ cancel_at: 1_900_000_000 }), config, at)?.renews).toBe(false);
	});

	it('ends a cancelled subscription when Stripe ended it, without grace', () => {
		const endedAt = Math.floor(at / 1000) - 3600;
		expect(
			stripeState(subscription({ status: 'canceled', ended_at: endedAt }), config, at)
		).toMatchObject({ periodEnd: endedAt * 1000, entitledUntil: endedAt * 1000, renews: false });
	});

	it('gives nothing for a checkout that was never paid', () => {
		const state = stripeState(subscription({ status: 'incomplete' }), config, at);
		expect(state?.entitledUntil).toBeLessThanOrEqual(at);
		expect(state?.renews).toBe(false);
	});

	it('knows no plan for a price that names none', () => {
		const foreign = subscription({
			items: { data: [{ current_period_end: 1, price: { ...monthPrice, metadata: {} } }] }
		});
		expect(stripeState(foreign, config, at)).toBeNull();
	});
});

describe('verifyWebhook', () => {
	const body = JSON.stringify({
		type: 'customer.subscription.updated',
		created: 1_800_000_000,
		data: { object: { id: 'sub_1' } }
	});

	it('reads an event Stripe signed', async () => {
		expect(await verifyWebhook(body, signature(body), SECRET)).toEqual({
			type: 'customer.subscription.updated',
			created: 1_800_000_000,
			data: { object: { id: 'sub_1' } }
		});
	});

	it('accepts any one of several signatures, as during a secret’s rotation', async () => {
		const [timestamp, current] = signature(body).split(',');
		expect(
			await verifyWebhook(body, `${timestamp},v1=${'0'.repeat(64)},${current}`, SECRET)
		).not.toBeNull();
	});

	it('refuses a changed body, another secret, an old signature and a missing one', async () => {
		expect(await verifyWebhook(`${body} `, signature(body), SECRET)).toBeNull();
		expect(
			await verifyWebhook(body, signature(body, Date.now(), 'whsec_other'), SECRET)
		).toBeNull();
		expect(await verifyWebhook(body, signature(body, Date.now() - 6 * 60_000), SECRET)).toBeNull();
		expect(await verifyWebhook(body, null, SECRET)).toBeNull();
		expect(await verifyWebhook(body, 't=abc,v1=zz', SECRET)).toBeNull();
	});

	it('refuses a signed body that is not an event', async () => {
		expect(await verifyWebhook('[]', signature('[]'), SECRET)).toBeNull();
		expect(await verifyWebhook('not json', signature('not json'), SECRET)).toBeNull();
	});
});

describe('applyStripeEvent', () => {
	function setup() {
		const db = testDb();
		return { billing: new BillingStore(db), sync: new SyncStore(db) };
	}
	const event = (
		type: string,
		object: Record<string, unknown>,
		created = Math.floor(Date.now() / 1000)
	) => ({
		type,
		created,
		data: { object }
	});

	it('covers the account that started the checkout once the subscription is paid', async () => {
		const { billing, sync } = setup();
		await sync.createAccount('a', 'credential');
		const checkout = await billing.startCheckout('a');
		answers.set(
			'GET /v1/subscriptions/sub_1',
			subscription({ metadata: { scrapscache_checkout: checkout } })
		);

		await applyStripeEvent(
			event('checkout.session.completed', { id: 'cs_1', subscription: 'sub_1' }),
			config,
			billing
		);

		expect(await billing.subscriptionOf('a')).toMatchObject({
			id: 'stripe:sub_1',
			customerId: 'cus_1',
			planId: 'plus',
			renews: true
		});
		expect((await sync.sync('a', 0, [], [])).usage.maxBytes).toBe(5_000_000_000);
		expect(await billing.checkoutAccount(checkout)).toBeNull();
	});

	it('waits for the payment before it covers anyone', async () => {
		const { billing, sync } = setup();
		await sync.createAccount('a', 'credential');
		const checkout = await billing.startCheckout('a');
		const metadata = { scrapscache_checkout: checkout };
		answers.set('GET /v1/subscriptions/sub_1', subscription({ status: 'incomplete', metadata }));
		await applyStripeEvent(
			event('customer.subscription.created', { id: 'sub_1' }),
			config,
			billing
		);
		expect(await billing.subscriptionOf('a')).toBeNull();
		expect(await billing.checkoutAccount(checkout)).toBe('a');

		answers.set('GET /v1/subscriptions/sub_1', subscription({ metadata }));
		await applyStripeEvent(
			event('customer.subscription.updated', { id: 'sub_1' }),
			config,
			billing
		);
		expect((await billing.subscriptionOf('a'))?.planId).toBe('plus');
	});

	it('records a renewal after the plan was taken off sale', async () => {
		const { billing, sync } = setup();
		await sync.createAccount('a', 'credential');
		const metadata = { scrapscache_checkout: await billing.startCheckout('a') };
		answers.set('GET /v1/subscriptions/sub_1', subscription({ metadata }));
		await applyStripeEvent(
			event('customer.subscription.created', { id: 'sub_1' }),
			config,
			billing
		);
		const before = (await billing.subscriptionOf('a'))!.entitledUntil;

		const later = Math.floor(Date.now() / 1000) + 60 * 86_400;
		const renewed = subscription({ metadata });
		renewed.items.data[0].current_period_end = later;
		answers.set('GET /v1/subscriptions/sub_1', renewed);
		await applyStripeEvent(
			event('customer.subscription.updated', { id: 'sub_1' }),
			{ ...config, plans: [] },
			billing
		);
		const held = (await billing.subscriptionOf('a'))!;
		expect(held.entitledUntil).toBeGreaterThan(before);
		expect(held).toMatchObject({ planId: 'plus', maxBytes: 5_000_000_000 });
	});

	it('uses a checkout once', async () => {
		const { billing, sync } = setup();
		await sync.createAccount('a', 'credential');
		const metadata = { scrapscache_checkout: await billing.startCheckout('a') };
		answers.set('GET /v1/subscriptions/sub_1', subscription({ metadata }));
		await applyStripeEvent(
			event('customer.subscription.created', { id: 'sub_1' }),
			config,
			billing
		);
		expect(await billing.checkoutAccount(metadata.scrapscache_checkout)).toBeNull();
	});

	it('reads the subscription from Stripe, so a late event cannot turn it back', async () => {
		const { billing, sync } = setup();
		await sync.createAccount('a', 'credential');
		const metadata = { scrapscache_checkout: await billing.startCheckout('a') };
		const now = Math.floor(Date.now() / 1000);
		answers.set('GET /v1/subscriptions/sub_1', subscription({ metadata }));
		await applyStripeEvent(
			event('customer.subscription.created', { id: 'sub_1' }, now),
			config,
			billing
		);
		// Cancelled since; the older "updated" event arrives after the "deleted" one.
		answers.set(
			'GET /v1/subscriptions/sub_1',
			subscription({ metadata, status: 'canceled', ended_at: now })
		);
		await applyStripeEvent(
			event('customer.subscription.deleted', { id: 'sub_1' }, now + 20),
			config,
			billing
		);
		await applyStripeEvent(
			event('customer.subscription.updated', { id: 'sub_1', status: 'active' }, now + 10),
			config,
			billing
		);
		expect(await billing.subscriptionOf('a')).toMatchObject({
			entitledUntil: now * 1000,
			renews: false
		});
	});

	it('ignores events that are not about a subscription, and ids that are not one', async () => {
		const { billing } = setup();
		await applyStripeEvent(
			event('invoice.paid', { id: 'in_1', subscription: 'sub_1' }),
			config,
			billing
		);
		await applyStripeEvent(
			event('checkout.session.completed', { id: 'cs_1', subscription: null }),
			config,
			billing
		);
		await applyStripeEvent(
			event('customer.subscription.updated', { id: '../prices' }),
			config,
			billing
		);
		expect(calls).toHaveLength(0);
	});

	it('fails, so Stripe sends the event again, when the subscription cannot be read', async () => {
		const { billing } = setup();
		await expect(
			applyStripeEvent(event('customer.subscription.updated', { id: 'sub_404' }), config, billing)
		).rejects.toThrow('Stripe refused GET subscriptions');
	});
});
