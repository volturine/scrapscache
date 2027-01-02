#!/usr/bin/env node
// Set Stripe up to sell the storage plans in scripts/billing-plans.json on the
// web, or bring it in line after the file changes. Without --apply it only
// reads the account and says what it would do.
//
//   STRIPE_SECRET_KEY
//       a secret key of the account, live or test; it decides which of the two
//       is set up
//   --origin <https://host>
//       the server that sells, which Stripe sends its events to
//   --apply
//       make the changes
//
// In order:
//
//   1. a product for each plan, `scrapscache-<plan>`;
//   2. a monthly and a yearly price for it, found by the lookup key
//      `scrapscache-<plan>-<interval>` and marked with the plan in its metadata,
//      which is how the server knows them. A price cannot change at Stripe: a
//      new amount makes a new price, which takes the lookup key, and the old one
//      is archived. Subscriptions on the old price keep it;
//   3. the webhook endpoint `<origin>/api/billing/stripe/webhook`. Its signing
//      secret is shown once, when the endpoint is made: it is the server's
//      SCRAPSCACHE_STRIPE_WEBHOOK_SECRET;
//   4. the customer portal: cancel at the period's end, change the card, read
//      invoices, and switch between the plans' prices.
//
// It ends with the server settings to make.

import { readFileSync } from 'node:fs';

const API_VERSION = '2026-12-16.endive';
const EVENTS = [
	'checkout.session.completed',
	'customer.subscription.created',
	'customer.subscription.updated',
	'customer.subscription.deleted',
	'customer.subscription.paused',
	'customer.subscription.resumed'
];
const INTERVALS = ['month', 'year'];
// Stripe's own stand-in (stripe/stripe-mock) checks requests without an account.
const API = `${process.env.STRIPE_API_BASE ?? 'https://api.stripe.com'}/v1`;

const argument = (name) => {
	const index = process.argv.indexOf(name);
	return index > 0 ? process.argv[index + 1] : null;
};
const apply = process.argv.includes('--apply');
const origin = argument('--origin');
const key = process.env.STRIPE_SECRET_KEY;
if (!key) throw new Error('Set STRIPE_SECRET_KEY; see the top of scripts/billing-stripe.mjs');
if (!origin || new URL(origin).origin !== origin || !origin.startsWith('https://'))
	throw new Error('--origin needs the https origin of the server that sells, and nothing more');

const catalog = JSON.parse(readFileSync(new URL('./billing-plans.json', import.meta.url), 'utf8'));

async function stripe(method, path, params) {
	const body = params ? new URLSearchParams(params) : undefined;
	const response = await fetch(`${API}${path}${method === 'GET' && body ? `?${body}` : ''}`, {
		method,
		headers: { authorization: `Bearer ${key}`, 'stripe-version': API_VERSION },
		body: method === 'GET' ? undefined : body
	});
	const answer = await response.json();
	if (response.status === 404) return null;
	if (!response.ok) throw new Error(`${method} ${path}: ${answer.error?.message}`);
	return answer;
}

/** Make a change, or say what it would be. */
async function change(what, method, path, params) {
	console.log(`${apply ? '' : 'would: '}${what}`);
	return apply ? stripe(method, path, params) : null;
}

const lookupKey = (plan, interval) => `scrapscache-${plan.id}-${interval}`;
const priceIds = [];

for (const plan of catalog.plans) {
	const productId = `scrapscache-${plan.id}`;
	const product = await stripe('GET', `/products/${productId}`);
	// The tax code says what is sold, for Stripe Tax and for Stripe as the merchant of record.
	const wanted = {
		name: `Scraps Cache ${plan.name}`,
		description: plan.description,
		...(catalog.stripeTaxCode ? { tax_code: catalog.stripeTaxCode } : {})
	};
	const taxCode = typeof product?.tax_code === 'string' ? product.tax_code : product?.tax_code?.id;
	if (!product)
		await change(`make product ${productId}`, 'POST', '/products', { id: productId, ...wanted });
	else if (
		product.name !== wanted.name ||
		product.description !== wanted.description ||
		(wanted.tax_code && taxCode !== wanted.tax_code)
	)
		await change(`update product ${productId}`, 'POST', `/products/${productId}`, wanted);

	for (const interval of INTERVALS) {
		const amount = plan.prices[interval];
		if (!amount) continue;
		const found = await stripe('GET', '/prices', {
			'lookup_keys[]': lookupKey(plan, interval),
			active: 'true'
		});
		const current = found.data[0];
		if (
			current &&
			current.unit_amount === amount &&
			current.currency === catalog.currency &&
			current.recurring?.interval === interval &&
			current.metadata.scrapscache_plan === plan.id
		) {
			console.log(`price ${lookupKey(plan, interval)} is ${amount} ${catalog.currency} already`);
			priceIds.push([productId, current.id]);
			continue;
		}
		const made = await change(
			`make price ${lookupKey(plan, interval)}: ${amount} ${catalog.currency} a ${interval}, tax included`,
			'POST',
			'/prices',
			{
				product: productId,
				currency: catalog.currency,
				unit_amount: String(amount),
				'recurring[interval]': interval,
				tax_behavior: 'inclusive',
				lookup_key: lookupKey(plan, interval),
				transfer_lookup_key: 'true',
				'metadata[scrapscache_plan]': plan.id
			}
		);
		if (made) priceIds.push([productId, made.id]);
		if (current)
			await change(`archive the old price ${current.id}`, 'POST', `/prices/${current.id}`, {
				active: 'false'
			});
	}
}

const webhookUrl = `${origin}/api/billing/stripe/webhook`;
const endpoints = await stripe('GET', '/webhook_endpoints', { limit: '100' });
const endpoint = endpoints.data.find((entry) => entry.url === webhookUrl);
let webhookSecret = null;
if (!endpoint) {
	const made = await change(
		`make the webhook endpoint ${webhookUrl}`,
		'POST',
		'/webhook_endpoints',
		[
			['url', webhookUrl],
			['api_version', API_VERSION],
			...EVENTS.map((event) => ['enabled_events[]', event])
		]
	);
	webhookSecret = made?.secret ?? null;
} else if (EVENTS.some((event) => !endpoint.enabled_events.includes(event))) {
	await change(
		`send the webhook endpoint every event the server reads`,
		'POST',
		`/webhook_endpoints/${endpoint.id}`,
		EVENTS.map((event) => ['enabled_events[]', event])
	);
} else console.log(`webhook endpoint ${webhookUrl} is there already`);

// The portal the server opens is the account's default one.
const portals = await stripe('GET', '/billing_portal/configurations', { is_default: 'true' });
const byProduct = Map.groupBy(priceIds, ([productId]) => productId);
const portal = [
	['business_profile[privacy_policy_url]', `${origin}/privacy`],
	['business_profile[terms_of_service_url]', `${origin}/terms`],
	['features[invoice_history][enabled]', 'true'],
	['features[payment_method_update][enabled]', 'true'],
	['features[subscription_cancel][enabled]', 'true'],
	['features[subscription_cancel][mode]', 'at_period_end'],
	['features[subscription_update][enabled]', 'true'],
	['features[subscription_update][default_allowed_updates][]', 'price'],
	['features[subscription_update][proration_behavior]', 'create_prorations'],
	...[...byProduct].flatMap(([productId, prices], index) => [
		[`features[subscription_update][products][${index}][product]`, productId],
		...prices.map(([, priceId]) => [
			`features[subscription_update][products][${index}][prices][]`,
			priceId
		])
	])
];
await change(
	'set the customer portal up: cancel at the period’s end, cards, invoices, switching price',
	'POST',
	portals.data[0]
		? `/billing_portal/configurations/${portals.data[0].id}`
		: '/billing_portal/configurations',
	portal
);

const plans = catalog.plans.map(({ id, name, bytes }) => ({ id, name, bytes }));
console.log(`
${apply ? 'Done.' : 'Nothing was changed. Run again with --apply to make these changes.'}

Server settings (GitHub Actions: variables and secrets of the environment that deploys ${origin}):
  variable SCRAPSCACHE_BILLING_PLANS          ${JSON.stringify(plans)}
  secret   SCRAPSCACHE_STRIPE_SECRET_KEY      a restricted key of this account (below)
  secret   SCRAPSCACHE_STRIPE_WEBHOOK_SECRET  ${
		webhookSecret ??
		(endpoint
			? 'the signing secret of the endpoint, from the Stripe dashboard (it is shown here only when the endpoint is made)'
			: 'shown here once the endpoint is made')
	}

The server needs a restricted key with: Prices read (listed under Plans),
Checkout Sessions write, Customer portal write, Subscriptions write,
PaymentIntents read and Refunds write. It needs nothing else.`);
