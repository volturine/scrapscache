#!/usr/bin/env node
// Make the App Store subscriptions for the storage plans in
// scripts/billing-plans.json, for one of the iPhone apps, or fill in what is
// missing after the file grows. Without --apply it only reads App Store Connect
// and says what it would do.
//
//   ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH
//       an App Store Connect API key (.p8) with the Admin or App Manager role
//   --app <bundle id>
//       com.scrapscache.app or com.scrapscache.app.dev
//   --origin <https://host>
//       the server that app syncs with, which the App Store reports renewals,
//       refunds and cancellations to
//   --apply
//       make the changes
//
// In order:
//
//   1. the subscription group, one for all plans, so a buyer holds one at a time
//      and can move between them;
//   2. for each plan, a monthly and a yearly subscription with the product id
//      `<bundle id>.<plan>.<month|year>`, which is how the app and the server
//      know them, its English name and description, its price in the file's
//      territory and Apple's equivalent of it everywhere else, and sale in every
//      territory. A product id is used up for good once made, even if the
//      subscription is deleted;
//   3. the app's App Store Server Notifications address, version 2, for
//      production and sandbox: `<origin>/api/billing/apple/notifications`.
//
// It never changes a subscription that is there: prices, names and the rest are
// then changed in App Store Connect, where a price change has rules of its own.
// Left to do by hand, because Apple takes them only there: a review screenshot
// for each subscription, and submitting the first ones together with an app
// version.

import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const LOCALE = 'en-US';
const PERIODS = {
	month: { period: 'ONE_MONTH', label: 'Monthly' },
	year: { period: 'ONE_YEAR', label: 'Yearly' }
};

const env = (name) => {
	const value = process.env[name];
	if (!value) throw new Error(`Set ${name}; see the top of scripts/ios-subscriptions.mjs`);
	return value;
};
const argument = (name) => {
	const index = process.argv.indexOf(name);
	return index > 0 ? process.argv[index + 1] : null;
};
const keyId = env('ASC_KEY_ID');
const issuerId = env('ASC_ISSUER_ID');
const apiKey = createPrivateKey(readFileSync(env('ASC_KEY_PATH')));
const apply = process.argv.includes('--apply');
const bundleId = argument('--app');
const origin = argument('--origin');
if (!bundleId) throw new Error('--app needs the bundle id of the app that sells');
if (!origin || new URL(origin).origin !== origin || !origin.startsWith('https://'))
	throw new Error('--origin needs the https origin of the server the app syncs with');

const catalog = JSON.parse(readFileSync(new URL('./billing-plans.json', import.meta.url), 'utf8'));

function token() {
	const encode = (part) => Buffer.from(JSON.stringify(part)).toString('base64url');
	const now = Math.floor(Date.now() / 1000);
	const unsigned = `${encode({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${encode({
		iss: issuerId,
		iat: now,
		exp: now + 600,
		aud: 'appstoreconnect-v1'
	})}`;
	const signature = sign('sha256', Buffer.from(unsigned), {
		key: apiKey,
		dsaEncoding: 'ieee-p1363'
	});
	return `${unsigned}.${signature.toString('base64url')}`;
}

async function api(method, path, body) {
	const url = path.startsWith('https://') ? path : `https://api.appstoreconnect.apple.com${path}`;
	const response = await fetch(url, {
		method,
		headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
		body: body ? JSON.stringify({ data: body }) : undefined
	});
	const text = await response.text();
	if (!response.ok) {
		const errors = text ? (JSON.parse(text).errors ?? []) : [];
		throw new Error(
			`${method} ${path}: ${response.status} ${errors.map((e) => e.detail).join('; ')}`
		);
	}
	return text ? JSON.parse(text) : null;
}

/** Every page of a list. */
async function list(path) {
	const all = [];
	for (let next = path; next;) {
		const page = await api('GET', next);
		all.push(...page.data);
		next = page.links?.next ?? null;
	}
	return all;
}

/** Make a change, or say what it would be; null when it was only said. */
async function change(what, method, path, body) {
	console.log(`${apply ? '' : 'would: '}${what}`);
	return apply ? api(method, path, body) : null;
}

const one = (type, id) => ({ data: { type, id } });

const [app] = (await api('GET', `/v1/apps?filter[bundleId]=${bundleId}`)).data;
if (!app) throw new Error(`App Store Connect has no app ${bundleId}`);

// 1. The group.
const groups = await list(`/v1/apps/${app.id}/subscriptionGroups?limit=200`);
let group = groups.find((entry) => entry.attributes.referenceName === catalog.group) ?? null;
if (!group) {
	group =
		(
			await change(
				`make the subscription group “${catalog.group}”`,
				'POST',
				'/v1/subscriptionGroups',
				{
					type: 'subscriptionGroups',
					attributes: { referenceName: catalog.group },
					relationships: { app: one('apps', app.id) }
				}
			)
		)?.data ?? null;
	if (group)
		await api('POST', '/v1/subscriptionGroupLocalizations', {
			type: 'subscriptionGroupLocalizations',
			attributes: { name: catalog.group, locale: LOCALE },
			relationships: { subscriptionGroup: one('subscriptionGroups', group.id) }
		});
}

// 2. The subscriptions.
const existing = group
	? await list(`/v1/subscriptionGroups/${group.id}/subscriptions?limit=200`)
	: [];
const territories = apply ? await list('/v1/territories?limit=200') : [];

for (const [index, plan] of catalog.plans.entries()) {
	for (const [interval, { period, label }] of Object.entries(PERIODS)) {
		const amount = plan.prices[interval];
		if (!amount) continue;
		const productId = `${bundleId}.${plan.id}.${interval}`;
		const name = `${plan.name} ${label}`;
		if (existing.some((entry) => entry.attributes.productId === productId)) {
			console.log(`${productId} is there already`);
			continue;
		}
		const price = (amount / 100).toFixed(2);
		const made = await change(
			`make ${productId}: “${name}”, ${price} in ${catalog.appleTerritory} and Apple’s equivalent elsewhere`,
			'POST',
			'/v1/subscriptions',
			{
				type: 'subscriptions',
				attributes: {
					name,
					productId,
					subscriptionPeriod: period,
					// A bigger plan ranks above a smaller one; month and year of one plan rank alike.
					groupLevel: catalog.plans.length - index,
					familySharable: false,
					reviewNote: `${plan.description}, shared by the synced workspaces the buyer puts under it, in place of the free allowance. Bought in Sync > Get more storage.`
				},
				relationships: { group: one('subscriptionGroups', group?.id) }
			}
		);
		if (!made) continue;
		const subscription = one('subscriptions', made.data.id);

		await api('POST', '/v1/subscriptionLocalizations', {
			type: 'subscriptionLocalizations',
			attributes: { name, description: plan.description, locale: LOCALE },
			relationships: { subscription }
		});

		const points = await list(
			`/v1/subscriptions/${made.data.id}/pricePoints?filter[territory]=${catalog.appleTerritory}&limit=200`
		);
		const base = points.find((point) => Number(point.attributes.customerPrice) === amount / 100);
		if (!base) {
			const near = points
				.map((point) => Number(point.attributes.customerPrice))
				.sort((a, b) => Math.abs(a - amount / 100) - Math.abs(b - amount / 100))
				.slice(0, 4);
			throw new Error(
				`Apple has no ${price} price in ${catalog.appleTerritory}; the nearest are ${near.join(', ')}. ` +
					`${productId} is made without a price: give it one in App Store Connect, or change the file and the Stripe price to match.`
			);
		}
		const equal = await list(`/v1/subscriptionPricePoints/${base.id}/equalizations?limit=200`);
		for (const point of [base, ...equal])
			await api('POST', '/v1/subscriptionPrices', {
				type: 'subscriptionPrices',
				attributes: { preserveCurrentPrice: false },
				relationships: {
					subscription,
					subscriptionPricePoint: one('subscriptionPricePoints', point.id)
				}
			});
		console.log(`  priced in ${equal.length + 1} territories`);

		await api('POST', '/v1/subscriptionAvailabilities', {
			type: 'subscriptionAvailabilities',
			attributes: { availableInNewTerritories: true },
			relationships: {
				subscription,
				availableTerritories: {
					data: territories.map((territory) => ({ type: 'territories', id: territory.id }))
				}
			}
		});
	}
}

// 3. Where the App Store reports what happens to a subscription.
const notifications = `${origin}/api/billing/apple/notifications`;
const wanted = {
	subscriptionStatusUrl: notifications,
	subscriptionStatusUrlVersion: 'V2',
	subscriptionStatusUrlForSandbox: notifications,
	subscriptionStatusUrlVersionForSandbox: 'V2'
};
if (Object.entries(wanted).some(([name, value]) => app.attributes[name] !== value))
	await change(`report subscription events to ${notifications}`, 'PATCH', `/v1/apps/${app.id}`, {
		type: 'apps',
		id: app.id,
		attributes: wanted
	});
else console.log(`subscription events go to ${notifications} already`);

console.log(`
${apply ? 'Done.' : 'Nothing was changed. Run again with --apply to make these changes.'}

Left to do in App Store Connect, under the app's Subscriptions:
  - add a review screenshot to each subscription (the plan screen in Sync);
  - for the first release, add the subscriptions to the app version under
    “In-App Purchases and Subscriptions” and submit them with it.`);
