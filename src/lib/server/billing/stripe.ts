// Web checkout, through Stripe's hosted pages: the buyer pays on Stripe's
// checkout and manages the subscription in Stripe's portal, so no payment script
// runs on the origin that holds the sync keys, and the relay never sees a card,
// a name or an email. Stripe is told a random name for the checkout, not the
// account.
import {
	BILLING_INTERVALS,
	stripeLookupKey,
	type BillingInterval,
	type BillingPrice
} from '#lib/billing.js';
import type { BillingConfig } from './config';
import { planById } from './config';
import type { BillingStore, SubscriptionState } from './store';

const API = 'https://api.stripe.com/v1';
/** The API version the shapes read here belong to. */
export const STRIPE_API_VERSION = '2026-12-16.endive';
/** The price metadata key that names the plan a price pays for (scripts/billing-stripe.mjs sets it). */
export const PLAN_METADATA_KEY = 'scrapscache_plan';
/** The subscription metadata key that carries the checkout's name. */
const CHECKOUT_METADATA_KEY = 'scrapscache_checkout';
const PRICE_CACHE_MS = 10 * 60_000;
/** How old a webhook's signature may be (Stripe's own default). */
const SIGNATURE_TOLERANCE_MS = 5 * 60_000;
const STRIPE_TIMEOUT_MS = 10_000;

type StripeConfig = NonNullable<BillingConfig['stripe']>;

export class StripeError extends Error {
	constructor(
		readonly status: number,
		message: string,
		/** Stripe's own word for the refusal, such as `resource_missing`. */
		readonly code = ''
	) {
		super(message);
		this.name = 'StripeError';
	}

	/** Stripe was down or busy (a rate limit): the same call may succeed later. */
	get passing(): boolean {
		return this.status >= 500 || this.status === 429;
	}
}

async function call<T>(
	stripe: StripeConfig,
	method: 'GET' | 'POST' | 'DELETE',
	path: string,
	params?: URLSearchParams,
	/** Names a change, so that sending it twice makes it once. */
	idempotencyKey?: string
): Promise<T> {
	const query = method === 'GET' && params ? `?${params}` : '';
	const response = await fetch(`${API}${path}${query}`, {
		method,
		headers: {
			authorization: `Bearer ${stripe.secretKey}`,
			'stripe-version': STRIPE_API_VERSION,
			...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
			...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {})
		},
		body: method === 'POST' ? (params ?? new URLSearchParams()).toString() : undefined,
		// A request for the plans waits on this; Stripe answers in well under a second.
		signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS)
	});
	if (!response.ok) {
		// Stripe's message may quote what was sent; its type and code say enough.
		const body = (await response.json().catch(() => null)) as {
			error?: { type?: string; code?: string };
		} | null;
		throw new StripeError(
			response.status,
			`Stripe refused ${method} ${path.split('/')[1]}: ${body?.error?.code ?? body?.error?.type ?? response.status}`,
			body?.error?.code
		);
	}
	return (await response.json()) as T;
}

type StripePrice = {
	id: string;
	lookup_key: string | null;
	unit_amount: number | null;
	currency: string;
	tax_behavior?: string | null;
	metadata?: Record<string, string>;
	recurring?: { interval: string; interval_count: number } | null;
};

type PlanPrices = Map<string, Partial<Record<BillingInterval, BillingPrice & { id: string }>>>;

let priceCache: { key: string; at: number; prices: PlanPrices } | null = null;

/** Forget what Stripe last said its prices are. */
export function clearPriceCache(): void {
	priceCache = null;
}

/**
 * What each plan costs on the web, by interval: the active Stripe prices under
 * the plans' lookup keys. Asked of Stripe at most every ten minutes per isolate.
 */
export async function planPrices(config: BillingConfig, now = Date.now()): Promise<PlanPrices> {
	const stripe = config.stripe;
	if (!stripe || !config.plans.length) return new Map();
	const keys = config.plans.flatMap((plan) =>
		BILLING_INTERVALS.map((interval) => stripeLookupKey(plan.id, interval))
	);
	const cacheKey = `${stripe.secretKey.slice(-6)}:${keys.join(',')}`;
	if (priceCache && priceCache.key === cacheKey && now - priceCache.at < PRICE_CACHE_MS)
		return priceCache.prices;
	// Stripe takes ten lookup keys in one request.
	const listed: StripePrice[] = [];
	for (let first = 0; first < keys.length; first += 10) {
		const params = new URLSearchParams({ active: 'true', limit: '100' });
		for (const key of keys.slice(first, first + 10)) params.append('lookup_keys[]', key);
		listed.push(...(await call<{ data: StripePrice[] }>(stripe, 'GET', '/prices', params)).data);
	}
	const prices: PlanPrices = new Map();
	for (const plan of config.plans) {
		for (const interval of BILLING_INTERVALS) {
			const price = listed.find((entry) => entry.lookup_key === stripeLookupKey(plan.id, interval));
			// A price for another period than its key says is not offered.
			if (
				!price ||
				price.unit_amount == null ||
				price.recurring?.interval !== interval ||
				price.recurring.interval_count !== 1
			)
				continue;
			prices.set(plan.id, {
				...prices.get(plan.id),
				[interval]: {
					id: price.id,
					amount: price.unit_amount,
					currency: price.currency,
					taxExclusive: price.tax_behavior === 'exclusive'
				}
			});
		}
	}
	priceCache = { key: cacheKey, at: now, prices };
	return prices;
}

/** Start a checkout for a plan; the answer is the page on Stripe to send the buyer to. */
export async function createCheckout(
	config: BillingConfig,
	options: {
		planId: string;
		interval: BillingInterval;
		/** The checkout's random name (BillingStore.startCheckout). */
		checkoutId: string;
		/** Where the buyer lands afterwards, paid or not. */
		returnUrl: (outcome: 'paid' | 'cancelled') => string;
	}
): Promise<string | null> {
	const stripe = config.stripe;
	const price = (await planPrices(config)).get(options.planId)?.[options.interval];
	if (!stripe || !price) return null;
	const params = new URLSearchParams({
		mode: 'subscription',
		'line_items[0][price]': price.id,
		'line_items[0][quantity]': '1',
		client_reference_id: options.checkoutId,
		[`subscription_data[metadata][${CHECKOUT_METADATA_KEY}]`]: options.checkoutId,
		success_url: options.returnUrl('paid'),
		cancel_url: options.returnUrl('cancelled')
	});
	// The operator's own choices: tax, merchant of record, consent and the like.
	for (const [name, value] of new URLSearchParams(stripe.checkoutParams)) params.set(name, value);
	const session = await call<{ url: string | null }>(stripe, 'POST', '/checkout/sessions', params);
	return session.url;
}

/** A visit to Stripe's portal, where the buyer changes the card, reads invoices or cancels. */
export async function createPortal(
	config: BillingConfig,
	customerId: string,
	returnUrl: string
): Promise<string | null> {
	if (!config.stripe) return null;
	const session = await call<{ url: string }>(
		config.stripe,
		'POST',
		'/billing_portal/sessions',
		new URLSearchParams({ customer: customerId, return_url: returnUrl })
	);
	return session.url;
}

/**
 * Let a subscription run out at its period's end instead of renewing. One that
 * Stripe no longer has, or that has ended there already, has nothing to stop.
 */
export async function stopRenewal(config: BillingConfig, externalId: string): Promise<void> {
	if (!config.stripe) throw new StripeError(503, 'Stripe is not configured');
	const path = `/subscriptions/${encodeURIComponent(externalId)}`;
	try {
		await call(config.stripe, 'POST', path, new URLSearchParams({ cancel_at_period_end: 'true' }));
	} catch (error) {
		if (!(error instanceof StripeError) || error.passing) throw error;
		if (error.code === 'resource_missing') return;
		// Stripe refuses to change a subscription that has ended; ask it whether this one has.
		const held = await call<StripeSubscription>(config.stripe, 'GET', path).catch(() => null);
		if (held?.status === 'canceled' || held?.status === 'incomplete_expired') return;
		throw error;
	}
}

/**
 * Carry out a buyer's withdrawal from a web purchase: every payment made for
 * the subscription is refunded in full and the subscription ends now. Each
 * checkout makes its own Stripe customer, so the customer's payments are the
 * subscription's. Safe to run again after a failure part of the way. It throws
 * when a refund could not be made. The answer says what is left for the
 * operator: `pending` payments still on their way (a bank debit), which cannot
 * be refunded yet, and whether Stripe `ended` the subscription.
 */
export async function withdraw(
	config: BillingConfig,
	store: BillingStore,
	held: { externalId: string; customerId: string },
	now = Date.now()
): Promise<{ pending: boolean; ended: boolean }> {
	const stripe = config.stripe;
	if (!stripe) throw new StripeError(503, 'Stripe is not configured');
	const payments = await call<{ data: Array<{ id: string; status: string }> }>(
		stripe,
		'GET',
		'/payment_intents',
		new URLSearchParams({ customer: held.customerId, limit: '100' })
	);
	for (const payment of payments.data) {
		if (payment.status !== 'succeeded') continue;
		try {
			await call(
				stripe,
				'POST',
				'/refunds',
				new URLSearchParams({ payment_intent: payment.id, reason: 'requested_by_customer' }),
				`withdraw-${payment.id}`
			);
		} catch (error) {
			if (!(error instanceof StripeError) || error.code !== 'charge_already_refunded') throw error;
		}
	}
	const pending = payments.data.some((payment) => payment.status === 'processing');
	const path = `/subscriptions/${encodeURIComponent(held.externalId)}`;
	try {
		await call(stripe, 'DELETE', path);
	} catch (error) {
		if (!(error instanceof StripeError) || error.passing) throw error;
		// Ended already, by an earlier try or in Stripe's dashboard: read below.
	}
	const subscription = await call<StripeSubscription>(stripe, 'GET', path);
	const ended = !RUNNING.has(subscription.status);
	const state = ended ? stripeState(subscription, config, now) : null;
	if (state) await store.record(state);
	return { pending, ended };
}

type StripeSubscription = {
	id: string;
	status: string;
	start_date?: number;
	customer: string | { id: string };
	cancel_at_period_end?: boolean;
	cancel_at?: number | null;
	ended_at?: number | null;
	metadata?: Record<string, string>;
	items?: {
		data: Array<{
			current_period_start?: number;
			current_period_end?: number;
			price?: StripePrice;
		}>;
	};
};

/** Statuses in which Stripe still means to be paid for the running period. */
const RUNNING = new Set(['active', 'trialing', 'past_due']);

/**
 * What a Stripe subscription pays for; null when its price names no plan at
 * all. A plan this server no longer lists has no size here: the subscription
 * keeps the one it was recorded with. A payment that is overdue keeps the storage for the grace after the
 * period it failed to pay for began, not for that whole period.
 */
export function stripeState(
	subscription: StripeSubscription,
	config: BillingConfig,
	at: number
): SubscriptionState | null {
	const item = subscription.items?.data[0];
	const planId = item?.price?.metadata?.[PLAN_METADATA_KEY];
	if (!item || !planId) return null;
	const running = RUNNING.has(subscription.status);
	const periodStart = (item.current_period_start ?? 0) * 1000;
	const periodEnd = running
		? subscription.status === 'past_due'
			? periodStart
			: (item.current_period_end ?? 0) * 1000
		: subscription.ended_at
			? subscription.ended_at * 1000
			: // Never paid (incomplete) or stopped without a date: nothing from now on.
				Math.min(at, periodStart || at);
	return {
		source: 'stripe',
		externalId: subscription.id,
		customerId:
			typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id,
		planId,
		maxBytes: planById(config, planId)?.bytes ?? null,
		periodEnd,
		entitledUntil: running ? periodEnd + config.graceMs : periodEnd,
		renews: running && !subscription.cancel_at_period_end && subscription.cancel_at == null,
		startedAt: (subscription.start_date ?? 0) * 1000,
		at
	};
}

function hexBytes(hex: string): Uint8Array<ArrayBuffer> | null {
	if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) return null;
	const bytes = new Uint8Array(hex.length / 2);
	for (let index = 0; index < bytes.length; index += 1)
		bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
	return bytes;
}

/**
 * The event in a webhook request, once its `Stripe-Signature` holds: an HMAC of
 * the time and the body as sent, made with the endpoint's secret, and recent.
 * Null for anything else.
 */
export async function verifyWebhook(
	body: string,
	signatureHeader: string | null,
	secret: string,
	now = Date.now()
): Promise<{ type: string; created: number; data: { object: Record<string, unknown> } } | null> {
	const fields = (signatureHeader ?? '').split(',').map((field) => field.trim().split('='));
	const timestamp = fields.find(([name]) => name === 't')?.[1] ?? '';
	const signatures = fields.filter(([name]) => name === 'v1').map(([, value]) => value ?? '');
	if (!/^[0-9]{1,12}$/.test(timestamp) || !signatures.length) return null;
	if (Math.abs(now - Number(timestamp) * 1000) > SIGNATURE_TOLERANCE_MS) return null;
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['verify']
	);
	const signed = encoder.encode(`${timestamp}.${body}`);
	let matches = false;
	for (const signature of signatures) {
		const bytes = hexBytes(signature);
		if (bytes && (await crypto.subtle.verify('HMAC', key, bytes, signed))) matches = true;
	}
	if (!matches) return null;
	try {
		const event = JSON.parse(body) as {
			type?: unknown;
			created?: unknown;
			data?: { object?: unknown };
		};
		if (
			typeof event.type !== 'string' ||
			typeof event.created !== 'number' ||
			!event.data?.object ||
			typeof event.data.object !== 'object'
		)
			return null;
		return {
			type: event.type,
			created: event.created,
			data: { object: event.data.object as Record<string, unknown> }
		};
	} catch {
		return null;
	}
}

const SUBSCRIPTION_EVENTS = new Set([
	'customer.subscription.created',
	'customer.subscription.updated',
	'customer.subscription.deleted',
	'customer.subscription.paused',
	'customer.subscription.resumed'
]);

/**
 * Act on a verified event. Whatever the event carries, the subscription is read
 * again from Stripe, so events that arrive late or out of order cannot turn its
 * state back. The account that started the checkout is covered once, when the
 * subscription is first paid for.
 */
export async function applyStripeEvent(
	event: { type: string; created: number; data: { object: Record<string, unknown> } },
	config: BillingConfig,
	store: BillingStore,
	now = Date.now()
): Promise<void> {
	const stripe = config.stripe;
	if (!stripe) return;
	const object = event.data.object;
	const externalId =
		event.type === 'checkout.session.completed'
			? object.subscription
			: SUBSCRIPTION_EVENTS.has(event.type)
				? object.id
				: null;
	if (typeof externalId !== 'string' || !/^sub_[A-Za-z0-9]+$/.test(externalId)) return;
	const subscription = await call<StripeSubscription>(
		stripe,
		'GET',
		`/subscriptions/${externalId}`
	);
	const state = stripeState(subscription, config, event.created * 1000);
	if (!state) return;
	const id = await store.record(state);
	const checkoutId = subscription.metadata?.[CHECKOUT_METADATA_KEY];
	if (!checkoutId || state.entitledUntil <= now) return;
	const accountId = await store.checkoutAccount(checkoutId);
	if (!accountId) return;
	const result = await store.cover(accountId, id, config.maxWorkspaces, now);
	await store.finishCheckout(checkoutId);
	// Paid for, and the workspace is under another plan: the operator's to put right.
	if (result !== 'covered')
		console.warn(JSON.stringify({ level: 'warn', event: 'billing_checkout_not_applied', result }));
}
