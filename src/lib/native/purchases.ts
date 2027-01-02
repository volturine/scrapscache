import { registerPlugin } from '@capacitor/core';

/** A subscription the App Store sells in this app, with the price it shows this buyer. */
export type StoreProduct = { id: string; price: string };

/** A purchase as the App Store signed it; the server verifies both parts. */
export type StorePurchase = {
	signedTransaction: string;
	signedRenewal?: string;
	/** The subscription's id at the App Store, which `finish` takes. */
	originalId: string;
};

type PurchasesPlugin = {
	/** The app's bundle id, which names its products, and whether this device may buy. */
	info(): Promise<{ bundleId: string; canPay: boolean }>;
	/** The products among `ids` the App Store knows. */
	products(options: { ids: string[] }): Promise<{ products: StoreProduct[] }>;
	/**
	 * Buys through the App Store's own sheet. `pending` is a purchase waiting on
	 * someone else, such as Ask to Buy; it turns up in `current` once approved.
	 */
	purchase(options: {
		id: string;
	}): Promise<{ outcome: 'purchased' | 'cancelled' | 'pending' } & Partial<StorePurchase>>;
	/** The subscriptions this Apple account holds in this app now. */
	current(): Promise<{ purchases: StorePurchase[] }>;
	/**
	 * Tells the App Store a subscription was delivered: the server has it. Until
	 * then the App Store keeps the purchase, and `current` hands it over again.
	 */
	finish(options: { originalId: string }): Promise<void>;
	/** Asks the App Store afresh for this Apple account's purchases; it may ask for a sign-in. */
	restore(): Promise<void>;
	/** Opens the App Store's sheet for changing or cancelling a subscription. */
	manage(): Promise<void>;
};

/** The app shell's StoreKit plugin (ScrapsBridgeViewController.swift); absent on a web build. */
export const Purchases = registerPlugin<PurchasesPlugin>('Purchases');
