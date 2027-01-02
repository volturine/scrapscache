import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountSummary } from '#lib/operatorTypes.js';
import { adminClient } from './adminClient.svelte';
import Dashboard from './Dashboard.svelte';

const account = (accountId: string): AccountSummary => ({
	accountId,
	envelopeCount: 1,
	ciphertextBytes: 1,
	storageBytes: 1,
	lastSeenAt: 0,
	maxBytes: 100,
	maxBytesOverridden: false,
	plan: null,
	syncPerMinute: 10,
	syncPerMinuteOverridden: false
});

describe('the account table', () => {
	beforeEach(() => {
		vi.spyOn(adminClient, 'status').mockResolvedValue({
			generatedAt: 0,
			storage: { ciphertextBytes: 0, storageBytes: 0, gigabytes: 0, envelopes: 0 },
			accounts: { total: 2, active: {}, staleForRetention: null },
			activity: null,
			retention: {
				enabled: false,
				inactiveDays: 0,
				lastRunAt: 0,
				deletedAccountsTotal: 0,
				failures: 0,
				lastError: null
			},
			quotas: { maxAccountBytes: 100 }
		});
		vi.spyOn(adminClient, 'telemetry').mockResolvedValue({
			available: false,
			activity: null,
			throttledNow: null,
			http: []
		});
		const values = {
			maxAccountBytes: 100,
			syncPerMinute: 10,
			maxConcurrentSyncRequests: 8,
			retentionInactiveDays: 0,
			allowIndexing: false,
			vapidSubject: ''
		};
		vi.spyOn(adminClient, 'settings').mockResolvedValue({
			values,
			defaults: values,
			overrides: {}
		});
		vi.spyOn(adminClient, 'account').mockImplementation(async (id) => account(id));
	});

	it('starts the next account with its own limits, not text typed for the one before', async () => {
		vi.spyOn(adminClient, 'accounts').mockResolvedValue({
			total: 2,
			accounts: [account('first'), account('second')]
		});
		render(Dashboard);
		await fireEvent.click(await screen.findByRole('button', { name: 'first' }));
		await screen.findByRole('heading', { name: 'first' });
		await fireEvent.input(screen.getByLabelText('Storage bytes'), { target: { value: 'x' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save limits' }));
		expect(screen.getByRole('alert')).toBeTruthy();

		await fireEvent.click(screen.getByRole('button', { name: 'second' }));
		await screen.findByRole('heading', { name: 'second' });
		expect(screen.getByLabelText<HTMLInputElement>('Storage bytes').value).toBe('');
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('shows the results of the search in the box when an earlier one answers late', async () => {
		type Page = { total: number; accounts: AccountSummary[] };
		const answers = new Map<string, (page: Page) => void>();
		vi.spyOn(adminClient, 'accounts').mockImplementation((search) =>
			search
				? new Promise((resolve) => answers.set(search, resolve))
				: Promise.resolve({ total: 0, accounts: [] })
		);
		render(Dashboard);
		const box = await screen.findByRole('searchbox');
		await fireEvent.input(box, { target: { value: 'a' } });
		await fireEvent.input(box, { target: { value: 'ab' } });
		answers.get('ab')!({ total: 1, accounts: [account('ab-1')] });
		await screen.findByRole('button', { name: 'ab-1' });
		answers.get('a')!({ total: 1, accounts: [account('a-1')] });
		await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
		await new Promise((resolve) => setTimeout(resolve));

		expect(screen.getByRole('button', { name: 'ab-1' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'a-1' })).toBeNull();
	});

	it('keeps loading until the newest search answers, and reports no failure of an older one', async () => {
		const answers = new Map<string, PromiseWithResolvers<{ total: number; accounts: [] }>>();
		vi.spyOn(adminClient, 'accounts').mockImplementation((search) => {
			if (!search) return Promise.resolve({ total: 0, accounts: [] });
			answers.set(search, Promise.withResolvers());
			return answers.get(search)!.promise;
		});
		render(Dashboard);
		const box = await screen.findByRole('searchbox');
		await screen.findByText('No accounts match.');
		await fireEvent.input(box, { target: { value: 'a' } });
		await fireEvent.input(box, { target: { value: 'ab' } });
		answers.get('a')!.reject(new Error('Too slow'));
		await new Promise((resolve) => setTimeout(resolve));

		expect(screen.queryByRole('alert')).toBeNull();
		expect(screen.queryByText('No accounts match.')).toBeNull();

		answers.get('ab')!.resolve({ total: 0, accounts: [] });
		await screen.findByText('No accounts match.');
	});
});
