/**
 * The app's side of paid storage: what the server sells, what covers a
 * workspace, and the requests that buy, move and manage a plan. A server that
 * sells nothing answers 404 to the first of these, and the app then shows
 * nothing about plans at all.
 */
import type { BillingInterval, BillingStatus } from '#lib/billing.js';
import { relay, type SyncAccount } from '#lib/relayClient.js';
import { RELAY_SILENCE_MS, withinTime } from '#lib/syncRetry.js';

/** The server's own sentence for why a plan request was refused. */
export class BillingRefused extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

async function ask<T>(account: SyncAccount, path: string, init: RequestInit = {}): Promise<T> {
	const response = await withinTime(RELAY_SILENCE_MS, null, (signal) =>
		relay.authorizedFetch(
			path,
			// Typed, so SvelteKit's form-CSRF check never depends on how a proxy names the host.
			{ ...init, headers: { 'content-type': 'application/json' }, signal },
			account
		)
	);
	const data = (await response.json().catch(() => ({}))) as { error?: unknown };
	if (!response.ok)
		throw new BillingRefused(
			typeof data.error === 'string' ? data.error : 'The server could not do that',
			response.status
		);
	return data as T;
}

/** What the server sells and what covers this workspace; null from a server that sells nothing. */
export async function loadBillingStatus(account: SyncAccount): Promise<BillingStatus | null> {
	try {
		return await ask<BillingStatus>(account, '/api/billing');
	} catch (error) {
		if (error instanceof BillingRefused && error.status === 404) return null;
		throw error;
	}
}

/** The payment provider's page for buying a plan on the web. */
export async function startCheckout(
	account: SyncAccount,
	planId: string,
	interval: BillingInterval
): Promise<string> {
	const { url } = await ask<{ url: string }>(account, '/api/billing/checkout', {
		method: 'POST',
		body: JSON.stringify({ planId, interval })
	});
	return url;
}

/** The payment provider's page for changing or cancelling a web subscription. */
export async function openBillingPortal(account: SyncAccount): Promise<string> {
	const { url } = await ask<{ url: string }>(account, '/api/billing/portal', { method: 'POST' });
	return url;
}

/** The server's word on a withdrawal: when it got it, and what it did at once. */
export type WithdrawalReceipt = { receivedAt: number; refunded: boolean; ended: boolean };

/**
 * Withdraw from a plan bought on the web: it ends and is refunded. What the
 * server did not do at once is left to the operator.
 */
export async function withdrawFromPlan(account: SyncAccount): Promise<WithdrawalReceipt> {
	return ask(account, '/api/billing/withdraw', { method: 'POST' });
}

/**
 * Put a workspace under the plan of another workspace on this device. Holding
 * both keys is what shows the server they belong to one person.
 */
export async function coverFrom(account: SyncAccount, holder: SyncAccount): Promise<void> {
	await ask<unknown>(account, '/api/billing/cover', {
		method: 'POST',
		body: JSON.stringify({ from: await relay.accessToken(holder) })
	});
}

/** Hand the server an App Store purchase, which it verifies and puts this workspace under. */
export async function sendApplePurchase(
	account: SyncAccount,
	purchase: { signedTransaction: string; signedRenewal?: string }
): Promise<BillingStatus> {
	const { signedTransaction, signedRenewal } = purchase;
	return ask<BillingStatus>(account, '/api/billing/apple/transactions', {
		method: 'POST',
		body: JSON.stringify({ signedTransaction, signedRenewal })
	});
}
