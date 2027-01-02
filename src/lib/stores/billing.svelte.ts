import {
	BILLING_INTERVALS,
	appleProductId,
	subscriptionActive,
	type BillingInterval,
	type BillingPlan,
	type BillingStatus
} from '#lib/billing.js';
import {
	coverFrom,
	loadBillingStatus,
	openBillingPortal,
	sendApplePurchase,
	startCheckout,
	withdrawFromPlan,
	type WithdrawalReceipt
} from '#lib/billingClient.js';
import { isNativeApp } from '#lib/native.js';
import { Purchases, type StorePurchase } from '#lib/native/purchases.js';
import type { SyncAccount } from '#lib/relayClient.js';
import { serverSetting } from '#lib/serverOrigin.svelte.js';
import { wait } from '#lib/syncRetry.js';

/** One way to pay for a plan here, with the price as the buyer sees it. */
export type PlanOffer = { plan: BillingPlan; interval: BillingInterval; price: string };

/** How long a web payment is waited for after the buyer comes back: the provider reports it within moments. */
const PAYMENT_CHECKS = 10;
const PAYMENT_CHECK_MS = 3_000;

function webPrice(price: { amount: number; currency: string; taxExclusive: boolean }): string {
	const format = new Intl.NumberFormat(undefined, {
		style: 'currency',
		currency: price.currency.toUpperCase()
	});
	const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
	const shown = format.format(price.amount / 10 ** digits);
	return price.taxExclusive ? `${shown} plus tax` : shown;
}

/**
 * Paid storage for the workspace the window shows: what the server sells, what
 * covers the workspace, and buying or managing a plan. The iPhone app sells
 * through the App Store, and only on the service it is built for; the web app
 * sells through the server's payment provider. Nothing here holds the page up:
 * the Sync dialog shows what is known and fills in the rest as it arrives.
 */
class BillingStore {
	/** Null until the server has answered, and on a server that sells nothing. */
	status = $state<BillingStatus | null>(null);
	/**
	 * The Apple Account holds a subscription that does not cover this workspace:
	 * one paid for when the server could not be told, approved after the app was
	 * left, or bought for another workspace.
	 */
	unapplied = $state(false);
	/** App Store prices by product id. */
	#storePrices = $state<Record<string, string>>({});
	#bundleId = $state('');
	/** The account `status` is of. */
	#accountId = '';

	/** Where this app sells plans, if it does: never the iPhone app pointed at another server. */
	get shop(): 'apple' | 'web' | null {
		if (!isNativeApp()) return 'web';
		return serverSetting.isDefault ? 'apple' : null;
	}

	/** The plan that covers the workspace now. */
	get plan(): BillingPlan | null {
		const subscription = this.status?.subscription ?? null;
		if (!subscriptionActive(subscription)) return null;
		return this.status?.plans.find((plan) => plan.id === subscription?.planId) ?? null;
	}

	/** What can be bought here now. */
	get offers(): PlanOffer[] {
		const shop = this.shop;
		if (!this.status || !shop) return [];
		return this.status.plans.flatMap((plan) =>
			BILLING_INTERVALS.flatMap((interval) => {
				const web = plan.prices[interval];
				const price =
					shop === 'web'
						? web && webPrice(web)
						: this.#storePrices[appleProductId(this.#bundleId, plan.id, interval)];
				return price ? [{ plan, interval, price }] : [];
			})
		);
	}

	/** Forget what was known of another workspace. */
	show(account: SyncAccount | null): void {
		if (account?.accountId === this.#accountId) return;
		this.#accountId = account?.accountId ?? '';
		this.status = null;
		this.unapplied = false;
	}

	/** Ask the server afresh. A failure keeps what was known; the dialog works without it. */
	async refresh(account: SyncAccount): Promise<void> {
		this.show(account);
		let status: BillingStatus | null;
		try {
			status = await loadBillingStatus(account);
		} catch {
			return;
		}
		if (account.accountId !== this.#accountId) return;
		this.status = status;
		if (!status || this.shop !== 'apple') return;
		await this.loadStorePrices(status).catch(() => undefined);
		const held = this.plan
			? []
			: await Purchases.current().then(
					({ purchases }) => purchases,
					() => []
				);
		if (account.accountId === this.#accountId) this.unapplied = held.length > 0;
	}

	private async loadStorePrices(status: BillingStatus): Promise<void> {
		if (!this.#bundleId) {
			const info = await Purchases.info();
			// A device that may not buy, or an app this server takes no purchases from, is offered nothing.
			if (!info.canPay || !status.appleBundleIds.includes(info.bundleId)) return;
			this.#bundleId = info.bundleId;
		}
		const ids = status.plans.flatMap((plan) =>
			BILLING_INTERVALS.map((interval) => appleProductId(this.#bundleId, plan.id, interval))
		);
		const { products } = await Purchases.products({ ids });
		this.#storePrices = Object.fromEntries(products.map((product) => [product.id, product.price]));
	}

	/**
	 * Buy a plan for a workspace. On the web this leaves for the payment
	 * provider's page and does not return. In the iPhone app it says how the App
	 * Store's sheet ended; `pending` is a purchase that waits on someone's approval.
	 */
	async buy(
		account: SyncAccount,
		offer: PlanOffer
	): Promise<'purchased' | 'cancelled' | 'pending'> {
		if (this.shop === 'web') {
			window.location.assign(await startCheckout(account, offer.plan.id, offer.interval));
			return 'pending';
		}
		const result = await Purchases.purchase({
			id: appleProductId(this.#bundleId, offer.plan.id, offer.interval)
		});
		if (result.outcome !== 'purchased' || !result.signedTransaction || !result.originalId)
			return result.outcome;
		await this.handOver(account, {
			signedTransaction: result.signedTransaction,
			signedRenewal: result.signedRenewal,
			originalId: result.originalId
		});
		return 'purchased';
	}

	/**
	 * Give the server a purchase, and only then tell the App Store it was
	 * delivered: one the server never got stays with the App Store, and is
	 * offered again the next time this screen opens.
	 */
	private async handOver(account: SyncAccount, purchase: StorePurchase): Promise<void> {
		const status = await sendApplePurchase(account, purchase);
		if (account.accountId === this.#accountId) {
			this.status = status;
			this.unapplied = false;
		}
		await Purchases.finish({ originalId: purchase.originalId }).catch(() => undefined);
	}

	/**
	 * Put a workspace under a subscription this Apple account already holds.
	 * `afresh` asks the App Store again first, which may ask for a sign-in.
	 * False when the Apple account holds none this server accepts.
	 */
	async restore(account: SyncAccount, afresh: boolean): Promise<boolean> {
		if (afresh) await Purchases.restore();
		const { purchases } = await Purchases.current();
		let refusal: unknown = null;
		for (const purchase of purchases) {
			try {
				await this.handOver(account, purchase);
				return true;
			} catch (error) {
				refusal = error;
			}
		}
		if (refusal) throw refusal;
		return false;
	}

	/**
	 * Put a workspace under the plan of another workspace on this device: the
	 * first of `others` that has one with room. False when none has.
	 */
	async shareFrom(account: SyncAccount, others: SyncAccount[]): Promise<boolean> {
		for (const holder of others) {
			const held = (await loadBillingStatus(holder))?.subscription ?? null;
			if (!subscriptionActive(held)) continue;
			await coverFrom(account, holder);
			await this.refresh(account);
			return true;
		}
		return false;
	}

	/**
	 * Open where the subscription is changed or cancelled: the App Store's sheet in
	 * the iPhone app, the payment provider's page on the web. False when it is
	 * managed somewhere this app cannot open.
	 */
	async manage(account: SyncAccount): Promise<boolean> {
		const source = this.status?.subscription?.source;
		if (source === 'apple' && isNativeApp()) {
			await Purchases.manage();
			await this.refresh(account);
			return true;
		}
		if (source === 'stripe' && !isNativeApp()) {
			window.location.assign(await openBillingPortal(account));
			return true;
		}
		return false;
	}

	/** Withdraw from a plan bought on the web; the answer is the server's receipt. */
	async withdraw(account: SyncAccount): Promise<WithdrawalReceipt> {
		const receipt = await withdrawFromPlan(account);
		await this.refresh(account);
		return receipt;
	}

	/**
	 * After a web payment: ask until the plan shows, since the provider tells the
	 * server on its own schedule. True once it covers the workspace.
	 */
	async awaitPayment(account: SyncAccount, signal?: AbortSignal): Promise<boolean> {
		for (let check = 0; check < PAYMENT_CHECKS; check += 1) {
			await this.refresh(account);
			if (this.plan) return true;
			await wait(PAYMENT_CHECK_MS, signal);
			if (signal?.aborted) return false;
		}
		return false;
	}
}

export const billingStore = new BillingStore();
