import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTestDbs, testDb } from '../testDb';
import { SyncStore } from '../syncStore';
import { SyncQuotaExceededError } from '../syncStoreBase';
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
		expect(await billing.cover('a', id)).toBe('covered');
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
		await billing.cover('a', await billing.record(paid()));
		await sync.setAccountByteQuota('a', 1_234);
		expect(await limitOf(sync, 'a')).toBe(1_234);
	});

	it('keeps the newest report of a subscription, whatever order reports arrive in', async () => {
		const { billing, sync } = stores();
		await sync.createAccount('a', 'credential');
		const now = Date.now();
		const id = await billing.record(paid({ at: now, entitledUntil: now + 60 * DAY_MS }));
		await billing.cover('a', id);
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

	it('shares one plan’s size between any number of accounts', async () => {
		const { billing, sync } = stores();
		for (const account of ['a', 'b', 'c', 'free']) await sync.createAccount(account, 'credential');
		const id = await billing.record(paid({ maxBytes: 4_000 }));
		for (const account of ['a', 'b', 'c']) expect(await billing.cover(account, id)).toBe('covered');
		// Covering an account again counts it once.
		expect(await billing.cover('a', id)).toBe('covered');
		expect((await billing.find(id))?.workspaces).toBe(3);

		const record = (name: string, bytes: number) => ({
			id: name,
			slot: name.repeat(64),
			ciphertext: 'x'.repeat(bytes)
		});
		const first = await sync.sync('a', 0, [record('1', 2_000)], []);
		expect(first.usage).toMatchObject({ storageBytes: 2_512, maxBytes: 4_000 });
		// The others are told what the plan holds, and have what is left of it.
		expect((await sync.sync('b', 0, [], [])).usage).toMatchObject({
			ciphertextBytes: 0,
			storageBytes: 2_512,
			maxBytes: 4_000
		});
		await expect(sync.sync('b', 0, [record('2', 1_000)], [])).rejects.toThrow(
			SyncQuotaExceededError
		);
		const second = await sync.sync('b', 0, [record('2', 900)], []);
		expect(second.usage).toMatchObject({ ciphertextBytes: 900, storageBytes: 3_924 });
		await expect(sync.sync('a', first.cursor, [record('3', 1)], [])).rejects.toThrow(
			SyncQuotaExceededError
		);
		// An account outside the plan neither counts nor is counted.
		expect((await sync.sync('free', 0, [], [])).usage).toMatchObject({
			storageBytes: 0,
			maxBytes: DEFAULT_MAX_ACCOUNT_BYTES
		});

		// An account with a limit of its own stands apart from the plan, both ways.
		await sync.setAccountByteQuota('c', 700);
		expect((await sync.sync('c', 0, [record('4', 100)], [])).usage).toMatchObject({
			storageBytes: 612,
			maxBytes: 700
		});
		expect((await sync.sync('b', second.cursor, [], [])).usage.storageBytes).toBe(3_924);

		// What a deleted account held is free again.
		await sync.deleteAccount('a');
		expect((await sync.sync('b', second.cursor, [], [])).usage.storageBytes).toBe(1_412);
	});

	it('refuses an account that holds more than the plan has room for', async () => {
		const { billing, sync } = stores();
		for (const account of ['a', 'b', 'c']) await sync.createAccount(account, 'credential');
		const upload = (account: string, bytes: number) =>
			sync.sync(
				account,
				0,
				[{ id: account, slot: account.repeat(64), ciphertext: 'x'.repeat(bytes) }],
				[]
			);
		await upload('a', 3_000);
		await upload('b', 1_000);
		await upload('c', 400);
		// The first account is taken whatever it holds: the plan was bought for it.
		const id = await billing.record(paid({ maxBytes: 3_000 }));
		expect(await billing.cover('a', id)).toBe('covered');
		expect(await billing.cover('b', id)).toBe('full');
		expect(await billing.subscriptionOf('b')).toBeNull();
		expect(await limitOf(sync, 'b')).toBe(DEFAULT_MAX_ACCOUNT_BYTES);
		expect(await billing.cover('a', id)).toBe('covered');

		await billing.record(paid({ maxBytes: 5_000, at: Date.now() + 1 }));
		expect(await billing.cover('b', id)).toBe('full');
		expect(await billing.cover('c', id)).toBe('covered');
		// An account with a limit of its own takes no room, so it always fits.
		await sync.setAccountByteQuota('b', 9_000);
		expect(await billing.cover('b', id)).toBe('covered');
	});

	it('renews a subscription whose plan is no longer listed, at the size it was sold with', async () => {
		const { billing, sync } = stores();
		await sync.createAccount('a', 'credential');
		const now = Date.now();
		const id = await billing.record(paid({ at: now - 1000 }));
		await billing.cover('a', id);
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
		expect(await billing.cover('ghost', id)).toBe('kept');
		expect(await billing.cover('a', 'apple:unknown')).toBe('kept');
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
		await billing.cover('a', lapsed);
		expect(await billing.cover('a', year)).toBe('covered');
		expect(await billing.cover('a', month)).toBe('kept');
		expect((await billing.subscriptionOf('a'))?.id).toBe(year);
	});

	it('spares a paid-up account from the inactivity sweep, and only while it is paid up', async () => {
		const { billing, sync, db } = stores();
		for (const account of ['free', 'paid', 'lapsed'])
			await sync.createAccount(account, 'credential');
		await billing.cover('paid', await billing.record(paid()));
		await billing.cover(
			'lapsed',
			await billing.record(paid({ externalId: 'gone', entitledUntil: Date.now() - 1 }))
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
		await billing.cover('a', await billing.record(state));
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
		await billing.cover('a', await billing.record(paid()));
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
		await billing.cover('a', used);
		await billing.pruneEnded(NOW - 90 * DAY_MS);
		expect(await billing.find(unused)).toBeNull();
		expect(await billing.find(used)).not.toBeNull();
		expect(await billing.find(recent)).not.toBeNull();
	});
});
