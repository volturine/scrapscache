import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTestDbs, testDb } from '../testDb';
import { SyncStore } from '../syncStore';
import { DEFAULT_MAX_ACCOUNT_BYTES } from '../operatorConfig';
import { BillingStore, type SubscriptionState } from './store';

const DAY_MS = 24 * 60 * 60 * 1000;
const PLAN_BYTES = 5_000_000_000;

afterEach(() => cleanupTestDbs());

function stores() {
	const db = testDb();
	return { db, billing: new BillingStore(db), sync: new SyncStore(db) };
}

function paid(overrides: Partial<SubscriptionState> = {}): SubscriptionState {
	const now = Date.now();
	return {
		source: 'apple',
		externalId: '1000',
		planId: 'plus',
		maxBytes: PLAN_BYTES,
		periodEnd: now + 30 * DAY_MS,
		entitledUntil: now + 37 * DAY_MS,
		renews: true,
		at: now,
		...overrides
	};
}

/** The storage limit the relay enforces for an account, as a sync round reports it. */
async function limitOf(sync: SyncStore, accountId: string): Promise<number> {
	return (await sync.sync(accountId, 0, [], [])).usage.maxBytes;
}

describe('BillingStore', () => {
	it('gives a covered account its plan’s storage, and the shared quota again once it lapses', async () => {
		const { billing, sync } = stores();
		await sync.createAccount('a', 'credential');
		expect(await limitOf(sync, 'a')).toBe(DEFAULT_MAX_ACCOUNT_BYTES);

		const id = await billing.record(paid());
		expect(await billing.cover('a', id, 3)).toBe('covered');
		expect(await limitOf(sync, 'a')).toBe(PLAN_BYTES);
		expect(await billing.subscriptionOf('a')).toMatchObject({
			id: 'apple:1000',
			planId: 'plus',
			renews: true,
			startedAt: 0,
			workspaces: 1
		});

		await billing.record(
			paid({ periodEnd: Date.now() - DAY_MS, entitledUntil: Date.now() - 1, at: Date.now() + 1 })
		);
		expect(await limitOf(sync, 'a')).toBe(DEFAULT_MAX_ACCOUNT_BYTES);
		// The lapsed subscription is still the account's, so the app can say it ended.
		expect((await billing.subscriptionOf('a'))?.entitledUntil).toBeLessThan(Date.now());
	});

	it('lets the operator’s own limit for an account stand over its plan', async () => {
		const { billing, sync } = stores();
		await sync.createAccount('a', 'credential');
		await billing.cover('a', await billing.record(paid()), 3);
		await sync.setAccountByteQuota('a', 1_234);
		expect(await limitOf(sync, 'a')).toBe(1_234);
	});

	it('keeps the newest report of a subscription, whatever order reports arrive in', async () => {
		const { billing, sync } = stores();
		await sync.createAccount('a', 'credential');
		const now = Date.now();
		const id = await billing.record(paid({ at: now, entitledUntil: now + 60 * DAY_MS }));
		await billing.cover('a', id, 3);
		// A refund reported later, then the purchase handed over again by a phone.
		await billing.record(paid({ at: now + 10, periodEnd: now, entitledUntil: now, renews: false }));
		await billing.record(paid({ at: now, entitledUntil: now + 60 * DAY_MS }));
		expect(await billing.subscriptionOf('a')).toMatchObject({ entitledUntil: now, renews: false });
	});

	it('keeps what it knew of renewal when a report does not say', async () => {
		const { billing } = stores();
		const id = await billing.record(paid({ renews: false }));
		await billing.record(paid({ renews: undefined, at: Date.now() + 5 }));
		expect((await billing.find(id))?.renews).toBe(false);
		expect(
			(await billing.find(await billing.record(paid({ externalId: '2', renews: undefined }))))
				?.renews
		).toBe(true);
	});

	it('covers as many accounts as a subscription may, and no more', async () => {
		const { billing, sync } = stores();
		for (const account of ['a', 'b', 'c']) await sync.createAccount(account, 'credential');
		const id = await billing.record(paid());
		expect(await billing.cover('a', id, 2)).toBe('covered');
		expect(await billing.cover('b', id, 2)).toBe('covered');
		expect(await billing.cover('c', id, 2)).toBe('full');
		expect(await limitOf(sync, 'c')).toBe(DEFAULT_MAX_ACCOUNT_BYTES);
		// Covering an account again takes no second place.
		expect(await billing.cover('a', id, 2)).toBe('covered');
		expect((await billing.find(id))?.workspaces).toBe(2);
	});

	it('renews a subscription whose plan is no longer listed, at the size it was sold with', async () => {
		const { billing, sync } = stores();
		await sync.createAccount('a', 'credential');
		const now = Date.now();
		const id = await billing.record(paid({ at: now - 1000 }));
		await billing.cover('a', id, 3);
		const renewed = now + 60 * DAY_MS;
		await billing.record(
			paid({ maxBytes: null, periodEnd: renewed, entitledUntil: renewed + 7 * DAY_MS, at: now })
		);
		expect(await billing.find(id)).toMatchObject({ planId: 'plus', periodEnd: renewed });
		expect(await limitOf(sync, 'a')).toBe(PLAN_BYTES);
		// One that was never recorded, to a plan not listed, is not recorded now.
		const unknown = await billing.record(paid({ externalId: '2000', maxBytes: null }));
		expect(await billing.find(unknown)).toBeNull();
	});

	it('keeps when a web purchase was made from the first report of it', async () => {
		const { billing } = stores();
		const now = Date.now();
		const bought = now - 3 * DAY_MS;
		const web = { source: 'stripe' as const, externalId: 'sub_1' };
		const id = await billing.record(paid({ ...web, startedAt: bought, at: now - 1000 }));
		await billing.record(paid({ ...web, at: now }));
		expect((await billing.find(id))?.startedAt).toBe(bought);
	});

	it('keeps the period that runs now when an earlier one is refunded', async () => {
		const { billing } = stores();
		const now = Date.now();
		const id = await billing.record(paid({ at: now - 1000 }));
		const lastMonth = now - DAY_MS;
		await billing.record(paid({ periodEnd: lastMonth, entitledUntil: now - 30 * DAY_MS, at: now }));
		expect((await billing.find(id))?.entitledUntil).toBeGreaterThan(now);
		// A refund of the period that runs now ends it.
		const held = await billing.find(id);
		await billing.record(paid({ periodEnd: held!.periodEnd, entitledUntil: now - 1, at: now }));
		expect((await billing.find(id))?.entitledUntil).toBe(now - 1);
	});

	it('remembers a refunded purchase to the end of its period, so it cannot be handed in again', async () => {
		const { billing } = stores();
		const now = Date.now();
		const id = await billing.record(
			paid({
				periodEnd: now + 200 * DAY_MS,
				entitledUntil: now - 100 * DAY_MS,
				at: now - 100 * DAY_MS
			})
		);
		await billing.pruneEnded(now - 90 * DAY_MS);
		// The purchase as it was signed before the refund is older than the refund.
		await billing.record(paid({ at: now - 150 * DAY_MS }));
		expect((await billing.find(id))?.entitledUntil).toBe(now - 100 * DAY_MS);
	});

	it('covers no account that does not exist, and no subscription it never heard of', async () => {
		const { billing, sync } = stores();
		await sync.createAccount('a', 'credential');
		const id = await billing.record(paid());
		expect(await billing.cover('ghost', id, 3)).toBe('kept');
		expect(await billing.cover('a', 'apple:unknown', 3)).toBe('kept');
		expect(await billing.subscriptionOf('a')).toBeNull();
	});

	it('moves an account to a new subscription unless the one it holds lasts longer', async () => {
		const { billing, sync } = stores();
		await sync.createAccount('a', 'credential');
		const now = Date.now();
		const lapsed = await billing.record(
			paid({ externalId: 'old', periodEnd: now - DAY_MS, entitledUntil: now - 1 })
		);
		const year = await billing.record(
			paid({ source: 'stripe', externalId: 'sub_year', entitledUntil: now + 365 * DAY_MS })
		);
		const month = await billing.record(paid({ externalId: 'month' }));
		await billing.cover('a', lapsed, 3);
		expect(await billing.cover('a', year, 3)).toBe('covered');
		expect(await billing.cover('a', month, 3)).toBe('kept');
		expect((await billing.subscriptionOf('a'))?.id).toBe(year);
	});

	it('frees the place of an account that is deleted', async () => {
		const { billing, sync } = stores();
		await sync.createAccount('a', 'credential');
		await sync.createAccount('b', 'credential');
		const id = await billing.record(paid());
		await billing.cover('a', id, 1);
		await sync.deleteAccount('a');
		expect(await billing.cover('b', id, 1)).toBe('covered');
	});

	it('spares a paid-up account from the inactivity sweep, and only while it is paid up', async () => {
		const { billing, sync, db } = stores();
		for (const account of ['free', 'paid', 'lapsed'])
			await sync.createAccount(account, 'credential');
		await billing.cover('paid', await billing.record(paid()), 3);
		await billing.cover(
			'lapsed',
			await billing.record(paid({ externalId: 'gone', entitledUntil: Date.now() - 1 })),
			3
		);
		await db.relay.execute({ sql: 'UPDATE accounts SET last_seen_at = 1', args: [] });
		expect(await sync.deleteInactiveAccounts(Date.now())).toBe(2);
		expect((await sync.listAccounts()).accounts.map((account) => account.accountId)).toEqual([
			'paid'
		]);
	});

	it('shows the operator which accounts a plan covers', async () => {
		const { billing, sync } = stores();
		await sync.createAccount('a', 'credential');
		await sync.createAccount('b', 'credential');
		const state = paid();
		await billing.cover('a', await billing.record(state), 3);
		const accounts = (await sync.listAccounts()).accounts;
		expect(accounts.find((account) => account.accountId === 'a')).toMatchObject({
			maxBytes: PLAN_BYTES,
			maxBytesOverridden: false,
			plan: { id: 'plus', until: state.entitledUntil }
		});
		expect(accounts.find((account) => account.accountId === 'b')).toMatchObject({
			maxBytes: DEFAULT_MAX_ACCOUNT_BYTES,
			plan: null
		});
	});

	it('remembers which account a checkout is for until it is used', async () => {
		const { billing } = stores();
		const checkout = await billing.startCheckout('a');
		expect(checkout).toMatch(/^[A-Za-z0-9_-]{32}$/);
		expect(await billing.checkoutAccount(checkout)).toBe('a');
		expect(await billing.checkoutAccount('unknown')).toBeNull();
		await billing.finishCheckout(checkout);
		expect(await billing.checkoutAccount(checkout)).toBeNull();
	});

	it('forgets a checkout that was abandoned days ago', async () => {
		const { billing } = stores();
		const old = await billing.startCheckout('a', Date.now() - 3 * DAY_MS);
		await billing.startCheckout('b');
		expect(await billing.checkoutAccount(old)).toBeNull();
	});

	it('brings subscriptions already sold to a plan’s new size', async () => {
		const { billing, sync } = stores();
		await sync.createAccount('a', 'credential');
		await billing.cover('a', await billing.record(paid()), 3);
		await billing.alignPlans([{ id: 'plus', name: 'Plus', bytes: 10_000_000_000 }]);
		expect(await limitOf(sync, 'a')).toBe(10_000_000_000);
	});

	it('forgets a subscription that ended long ago and covers no workspace', async () => {
		const { billing, sync } = stores();
		await sync.createAccount('a', 'credential');
		const NOW = Date.now();
		const ended = { entitledUntil: NOW - 100 * DAY_MS, periodEnd: NOW - 100 * DAY_MS };
		const unused = await billing.record(paid({ externalId: 'unused', ...ended }));
		const used = await billing.record(paid({ externalId: 'used', ...ended }));
		const recent = await billing.record(
			paid({ externalId: 'recent', entitledUntil: NOW - DAY_MS, periodEnd: NOW - DAY_MS })
		);
		await billing.cover('a', used, 3);
		await billing.pruneEnded(NOW - 90 * DAY_MS);
		expect(await billing.find(unused)).toBeNull();
		expect(await billing.find(used)).not.toBeNull();
		expect(await billing.find(recent)).not.toBeNull();
	});
});
