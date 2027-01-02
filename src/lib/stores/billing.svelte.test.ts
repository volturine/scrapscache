// The app's plan store: what it offers where, and what buying, restoring and
// sharing a plan ask of the App Store and the server.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BillingStatus } from '#lib/billing.js';
import type { SyncAccount } from '#lib/relayClient.js';

const native = vi.hoisted(() => ({ app: false, ownServer: true }));
vi.mock('#lib/native.js', () => ({ isNativeApp: () => native.app }));
vi.mock('#lib/serverOrigin.svelte.js', () => ({
	serverSetting: {
		get isDefault() {
			return native.ownServer;
		}
	}
}));
const client = vi.hoisted(() => ({
	loadBillingStatus: vi.fn(),
	startCheckout: vi.fn(),
	openBillingPortal: vi.fn(),
	coverFrom: vi.fn(),
	sendApplePurchase: vi.fn()
}));
vi.mock('#lib/billingClient.js', () => client);
const shop = vi.hoisted(() => ({
	info: vi.fn(),
	products: vi.fn(),
	purchase: vi.fn(),
	current: vi.fn(),
	restore: vi.fn(),
	finish: vi.fn(),
	manage: vi.fn()
}));
vi.mock('#lib/native/purchases.js', () => ({ Purchases: shop }));

/** A new store for each test: the app asks the App Store who it is once. */
let billingStore: typeof import('./billing.svelte').billingStore;

const DAY_MS = 24 * 60 * 60 * 1000;
const account = (id: string): SyncAccount => ({ accountId: id, syncKey: id, authPublicKey: id });
const sells: BillingStatus = {
	plans: [
		{
			id: 'plus',
			name: 'Plus',
			bytes: 5_000_000_000,
			prices: { month: { amount: 300, currency: 'eur', taxExclusive: false } }
		}
	],
	freeBytes: 100_000_000,
	maxWorkspaces: 3,
	appleBundleIds: ['com.example.notes'],
	subscription: null
};
const held = (source: 'apple' | 'stripe'): BillingStatus => ({
	...sells,
	subscription: {
		planId: 'plus',
		source,
		periodEnd: Date.now() + 30 * DAY_MS,
		entitledUntil: Date.now() + 37 * DAY_MS,
		renews: true,
		workspaces: 1,
		withdrawUntil: null
	}
});

let leftFor = '';

beforeEach(async () => {
	vi.resetAllMocks();
	vi.resetModules();
	({ billingStore } = await import('./billing.svelte'));
	native.app = false;
	native.ownServer = true;
	leftFor = '';
	vi.stubGlobal('window', { location: { assign: (url: string) => (leftFor = url) } });
	client.loadBillingStatus.mockResolvedValue(sells);
	shop.info.mockResolvedValue({ bundleId: 'com.example.notes', canPay: true });
	shop.current.mockResolvedValue({ purchases: [] });
	shop.finish.mockResolvedValue(undefined);
	shop.products.mockResolvedValue({
		products: [{ id: 'com.example.notes.plus.year', price: '29,99 €' }]
	});
});

describe('what is offered', () => {
	it('is the server’s web prices in the web app', async () => {
		await billingStore.refresh(account('a'));
		expect(billingStore.shop).toBe('web');
		expect(billingStore.offers.map((offer) => [offer.interval, offer.price])).toEqual([
			['month', new Intl.NumberFormat(undefined, { style: 'currency', currency: 'EUR' }).format(3)]
		]);
		expect(shop.info).not.toHaveBeenCalled();
	});

	it('is the App Store’s products and prices in the iPhone app', async () => {
		native.app = true;
		await billingStore.refresh(account('a'));
		expect(shop.products).toHaveBeenCalledWith({
			ids: ['com.example.notes.plus.month', 'com.example.notes.plus.year']
		});
		expect(billingStore.offers.map((offer) => [offer.interval, offer.price])).toEqual([
			['year', '29,99 €']
		]);
	});

	it('is nothing in the iPhone app on another server, which the App Store does not sell for', async () => {
		native.app = true;
		native.ownServer = false;
		await billingStore.refresh(account('a'));
		expect(billingStore.shop).toBeNull();
		expect(billingStore.offers).toEqual([]);
		expect(shop.info).not.toHaveBeenCalled();
	});

	it('is nothing from a server that sells nothing, or one that cannot be asked', async () => {
		client.loadBillingStatus.mockResolvedValue(null);
		await billingStore.refresh(account('a'));
		expect(billingStore.status).toBeNull();
		client.loadBillingStatus.mockRejectedValue(new Error('offline'));
		await billingStore.refresh(account('a'));
		expect(billingStore.offers).toEqual([]);
	});

	it('is nothing to an app whose purchases the server does not take', async () => {
		native.app = true;
		shop.info.mockResolvedValue({ bundleId: 'com.other.app', canPay: true });
		await billingStore.refresh(account('b'));
		expect(shop.products).not.toHaveBeenCalled();
		expect(billingStore.offers).toEqual([]);
	});
});

it('drops an answer about a workspace the window has left', async () => {
	let answer!: (status: BillingStatus) => void;
	client.loadBillingStatus.mockReturnValue(new Promise((resolve) => (answer = resolve)));
	const asked = billingStore.refresh(account('a'));
	billingStore.show(account('b'));
	answer(held('stripe'));
	await asked;
	expect(billingStore.status).toBeNull();
});

it('says a lapsed subscription is no plan', async () => {
	const lapsed = held('stripe');
	lapsed.subscription!.entitledUntil = Date.now() - 1;
	client.loadBillingStatus.mockResolvedValue(lapsed);
	await billingStore.refresh(account('a'));
	expect(billingStore.plan).toBeNull();
});

describe('buying', () => {
	it('leaves for the provider’s page on the web', async () => {
		client.startCheckout.mockResolvedValue('https://checkout.example/pay');
		await billingStore.refresh(account('a'));
		await billingStore.buy(account('a'), billingStore.offers[0]);
		expect(client.startCheckout).toHaveBeenCalledWith(account('a'), 'plus', 'month');
		expect(leftFor).toBe('https://checkout.example/pay');
	});

	it('hands the server what the App Store signed, and shows the plan it answers with', async () => {
		native.app = true;
		shop.purchase.mockResolvedValue({
			outcome: 'purchased',
			signedTransaction: 'transaction.jws',
			signedRenewal: 'renewal.jws',
			originalId: '2000'
		});
		client.sendApplePurchase.mockResolvedValue(held('apple'));
		await billingStore.refresh(account('a'));
		expect(await billingStore.buy(account('a'), billingStore.offers[0])).toBe('purchased');
		expect(shop.purchase).toHaveBeenCalledWith({ id: 'com.example.notes.plus.year' });
		expect(client.sendApplePurchase).toHaveBeenCalledWith(account('a'), {
			signedTransaction: 'transaction.jws',
			signedRenewal: 'renewal.jws',
			originalId: '2000'
		});
		expect(billingStore.plan?.id).toBe('plus');
		expect(shop.finish).toHaveBeenCalledWith({ originalId: '2000' });
	});

	it('leaves a purchase with the App Store when the server did not take it, and offers it again', async () => {
		native.app = true;
		shop.purchase.mockResolvedValue({
			outcome: 'purchased',
			signedTransaction: 'transaction.jws',
			originalId: '2000'
		});
		client.sendApplePurchase.mockRejectedValue(new Error('offline'));
		await billingStore.refresh(account('a'));
		await expect(billingStore.buy(account('a'), billingStore.offers[0])).rejects.toThrow('offline');
		expect(shop.finish).not.toHaveBeenCalled();

		shop.current.mockResolvedValue({
			purchases: [{ signedTransaction: 'transaction.jws', originalId: '2000' }]
		});
		await billingStore.refresh(account('a'));
		expect(billingStore.unapplied).toBe(true);
		client.sendApplePurchase.mockResolvedValue(held('apple'));
		expect(await billingStore.restore(account('a'), false)).toBe(true);
		expect(billingStore.unapplied).toBe(false);
		expect(shop.finish).toHaveBeenCalledWith({ originalId: '2000' });
	});

	it('tells the server nothing about a purchase that was cancelled or waits for approval', async () => {
		native.app = true;
		await billingStore.refresh(account('a'));
		shop.purchase.mockResolvedValue({ outcome: 'cancelled' });
		expect(await billingStore.buy(account('a'), billingStore.offers[0])).toBe('cancelled');
		shop.purchase.mockResolvedValue({ outcome: 'pending' });
		expect(await billingStore.buy(account('a'), billingStore.offers[0])).toBe('pending');
		expect(client.sendApplePurchase).not.toHaveBeenCalled();
	});
});

describe('restoring', () => {
	beforeEach(() => {
		native.app = true;
	});

	it('puts the workspace under a subscription the Apple account holds', async () => {
		shop.current.mockResolvedValue({
			purchases: [
				{ signedTransaction: 'old.jws', originalId: '1' },
				{ signedTransaction: 'live.jws', originalId: '2' }
			]
		});
		client.sendApplePurchase
			.mockRejectedValueOnce(new Error('The purchase could not be verified'))
			.mockResolvedValueOnce(held('apple'));
		await billingStore.refresh(account('a'));
		expect(await billingStore.restore(account('a'), true)).toBe(true);
		expect(shop.restore).toHaveBeenCalledOnce();
		expect(billingStore.plan?.id).toBe('plus');
	});

	it('says so when the Apple account holds none', async () => {
		shop.current.mockResolvedValue({ purchases: [] });
		expect(await billingStore.restore(account('a'), false)).toBe(false);
		expect(shop.restore).not.toHaveBeenCalled();
	});

	it('passes on the server’s refusal when it took none of them', async () => {
		shop.current.mockResolvedValue({
			purchases: [{ signedTransaction: 'x.jws', originalId: '1' }]
		});
		client.sendApplePurchase.mockRejectedValue(new Error('This plan already covers 3 workspaces'));
		await expect(billingStore.restore(account('a'), false)).rejects.toThrow(
			'This plan already covers 3 workspaces'
		);
	});
});

it('shares the plan of the first other workspace that has one', async () => {
	client.loadBillingStatus.mockImplementation(async (asked: SyncAccount) =>
		asked.accountId === 'c' ? held('stripe') : sells
	);
	expect(await billingStore.shareFrom(account('a'), [account('b'), account('c')])).toBe(true);
	expect(client.coverFrom).toHaveBeenCalledWith(account('a'), account('c'));
	expect(await billingStore.shareFrom(account('a'), [account('b')])).toBe(false);
});

describe('managing', () => {
	it('opens the provider’s page for a web subscription on the web', async () => {
		client.loadBillingStatus.mockResolvedValue(held('stripe'));
		client.openBillingPortal.mockResolvedValue('https://portal.example/1');
		await billingStore.refresh(account('a'));
		expect(await billingStore.manage(account('a'))).toBe(true);
		expect(leftFor).toBe('https://portal.example/1');
	});

	it('opens the App Store’s sheet for an App Store subscription in the iPhone app', async () => {
		native.app = true;
		client.loadBillingStatus.mockResolvedValue(held('apple'));
		await billingStore.refresh(account('a'));
		expect(await billingStore.manage(account('a'))).toBe(true);
		expect(shop.manage).toHaveBeenCalledOnce();
	});

	it('opens nothing for a subscription that is managed elsewhere', async () => {
		client.loadBillingStatus.mockResolvedValue(held('apple'));
		await billingStore.refresh(account('a'));
		expect(await billingStore.manage(account('a'))).toBe(false);
		native.app = true;
		client.loadBillingStatus.mockResolvedValue(held('stripe'));
		await billingStore.refresh(account('a'));
		expect(await billingStore.manage(account('a'))).toBe(false);
		expect(shop.manage).not.toHaveBeenCalled();
		expect(client.openBillingPortal).not.toHaveBeenCalled();
	});
});

it('waits for a web payment until the plan shows', async () => {
	vi.useFakeTimers();
	try {
		client.loadBillingStatus
			.mockResolvedValueOnce(sells)
			.mockResolvedValueOnce(sells)
			.mockResolvedValue(held('stripe'));
		const waited = billingStore.awaitPayment(account('a'));
		await vi.advanceTimersByTimeAsync(10_000);
		expect(await waited).toBe(true);
		expect(client.loadBillingStatus).toHaveBeenCalledTimes(3);
	} finally {
		vi.useRealTimers();
	}
});
