import { expect, test, type Page } from '@playwright/test';
import { openEmptyApp } from './app';

// A deployed relay gates registration behind Turnstile, which no test can pass.
test.skip(
	Boolean(process.env.PLAYWRIGHT_BASE_URL && process.env.PLAYWRIGHT_LOCAL_RELAY !== '1'),
	'registration needs Turnstile on a deployment'
);

const GB = 1_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;

const sells = {
	plans: [
		{
			id: 'plus',
			name: 'Plus',
			bytes: 5 * GB,
			prices: {
				month: { amount: 300, currency: 'eur', taxExclusive: false },
				year: { amount: 3000, currency: 'eur', taxExclusive: false }
			}
		}
	],
	freeBytes: 100_000_000,
	maxWorkspaces: 3,
	appleBundleIds: [],
	subscription: null
};

const subscribed = {
	...sells,
	subscription: {
		planId: 'plus',
		source: 'stripe',
		periodEnd: Date.now() + 30 * DAY_MS,
		entitledUntil: Date.now() + 37 * DAY_MS,
		renews: true,
		workspaces: 1,
		// Bought a moment ago, so the buyer may still withdraw.
		withdrawUntil: Date.now() + 15 * DAY_MS
	}
};

/**
 * The test server sells nothing, and no test can pay a real provider: the plan
 * routes are answered here, as a server with a plan to sell answers them.
 */
async function sellPlans(page: Page, state: { paid: boolean }) {
	await page.route('**/api/billing', (route) =>
		route.fulfill({ json: state.paid ? subscribed : sells })
	);
}

async function openSyncedWorkspace(page: Page) {
	await openEmptyApp(page);
	await page.getByRole('button', { name: /^Sync settings/ }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('button', { name: /^Expand / }).click();
	await dialog.getByRole('button', { name: /^Sync this workspace/ }).click();
	// By key: a click this soon, where the button before it stood, counts as a double click.
	await dialog.getByRole('button', { name: 'Start sync' }).press('Enter');
	await expect(dialog.getByRole('button', { name: / is active$/ })).toContainText('Synced');
	return dialog;
}

// One test, one workspace: the relay lets an address register only a few an hour.
test('plans show only where they are sold; a refusal is said; a purchase comes back with the plan and can be withdrawn from', async ({
	page
}) => {
	const dialog = await openSyncedWorkspace(page);
	await expect(dialog.getByRole('button', { name: 'Sync now' })).toBeVisible();
	await expect(dialog.getByText('Cloud storage')).toHaveCount(0);
	await expect(dialog.getByRole('button', { name: 'Get more storage' })).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Close' }).click();

	const state = { paid: false };
	await sellPlans(page, state);
	await page.route('**/api/billing/checkout', (route) =>
		route.fulfill({ status: 409, json: { error: 'This plan cannot be bought now' } })
	);
	await page.getByRole('button', { name: /^Sync settings/ }).click();
	await expect(dialog.getByRole('meter', { name: 'Cloud storage used' })).toBeVisible();
	await dialog.getByRole('button', { name: 'Get more storage' }).click();
	await expect(dialog.getByRole('heading', { name: 'Cloud storage' })).toBeFocused();
	await expect(dialog.getByRole('link', { name: 'Terms of Service' })).toBeVisible();
	await dialog.getByRole('button', { name: /Plus · Monthly.*€3\.00 a month/ }).click();
	await expect(dialog.getByRole('alert')).toHaveText('This plan cannot be bought now');
	await expect(dialog.getByRole('button', { name: /Plus · Monthly/ })).toBeEnabled();

	let asked: unknown;
	await page.unroute('**/api/billing/checkout');
	await page.route('**/api/billing/checkout', (route) => {
		asked = route.request().postDataJSON();
		// The provider's page, which takes the payment and sends the buyer back.
		state.paid = true;
		return route.fulfill({ json: { url: `${new URL(page.url()).origin}/#plan=paid` } });
	});
	await dialog.getByRole('button', { name: /Plus · Yearly.*€30\.00 a year/ }).click();

	await expect(dialog.getByText(/Renews on .+\. Covers 1 of 3 workspaces\./)).toBeVisible();
	expect(asked).toEqual({ planId: 'plus', interval: 'year' });
	// The way back is used up: a reload does not open the dialog again.
	expect(new URL(page.url()).hash).toBe('');
	await expect(dialog.getByRole('button', { name: 'Change or cancel' })).toBeVisible();

	await dialog.getByRole('button', { name: '← Back to workspaces' }).click();
	await expect(dialog.getByRole('button', { name: 'Storage plan' })).toBeVisible();
	await expect(dialog.getByText('Cloud storage · Plus')).toBeVisible();

	// Withdrawal takes two steps, and the first can be taken back.
	await page.route('**/api/billing/withdraw', (route) => {
		state.paid = false;
		return route.fulfill({ json: { receivedAt: Date.now(), refunded: true, ended: true } });
	});
	await dialog.getByRole('button', { name: 'Storage plan' }).click();
	await dialog.getByRole('button', { name: 'Withdraw from the contract here' }).click();
	await dialog.getByRole('button', { name: 'Keep the plan' }).click();
	await expect(dialog.getByRole('button', { name: 'Change or cancel' })).toBeVisible();
	await dialog.getByRole('button', { name: 'Withdraw from the contract here' }).click();
	await dialog.getByRole('button', { name: 'Confirm withdrawal' }).click();
	await expect(dialog.getByRole('status')).toContainText(
		/Your withdrawal was received on .+ The plan has ended and the payment is refunded in full/
	);
	await expect(dialog.getByRole('button', { name: /Plus · Monthly/ })).toBeVisible();
});
