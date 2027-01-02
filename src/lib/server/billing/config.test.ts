import { describe, expect, it, vi } from 'vitest';
import { privateEnv } from '../../../tests/env';
import { billingConfig, parsePlans } from './config';

const PLANS = '[{"id":"plus","name":"Plus","bytes":5000000000}]';
const DAY_MS = 24 * 60 * 60 * 1000;

describe('parsePlans', () => {
	it('reads a list of plans, and none from an unset or blank setting', () => {
		expect(parsePlans(PLANS)).toEqual([{ id: 'plus', name: 'Plus', bytes: 5_000_000_000 }]);
		expect(parsePlans(undefined)).toEqual([]);
		expect(parsePlans('  ')).toEqual([]);
	});

	it.each([
		['not json', 'plus'],
		['not a list', '{"id":"plus"}'],
		['an id that is not a plain word', '[{"id":"Plus.1","name":"Plus","bytes":1}]'],
		['a missing name', '[{"id":"plus","bytes":1}]'],
		['a size that is not a positive whole number', '[{"id":"plus","name":"Plus","bytes":0}]'],
		['a size given as text', '[{"id":"plus","name":"Plus","bytes":"5000"}]'],
		['two plans with one id', `[${PLANS.slice(1, -1)},${PLANS.slice(1, -1)}]`]
	])('refuses %s', (_what, value) => {
		expect(() => parsePlans(value)).toThrow();
	});
});

describe('billingConfig', () => {
	it('still hears from the stores with no plan on sale, for what was sold before', () => {
		privateEnv.SCRAPSCACHE_STRIPE_SECRET_KEY = 'sk_live_1';
		privateEnv.SCRAPSCACHE_STRIPE_WEBHOOK_SECRET = 'whsec_1';
		privateEnv.SCRAPSCACHE_IOS_APP_IDS = 'ABCDE12345.com.example.notes';
		expect(billingConfig()).toMatchObject({
			plans: [],
			stripe: { secretKey: 'sk_live_1', webhookSecret: 'whsec_1' },
			appleBundleIds: ['com.example.notes']
		});
	});

	it('takes web payments only with both Stripe secrets', () => {
		privateEnv.SCRAPSCACHE_BILLING_PLANS = PLANS;
		privateEnv.SCRAPSCACHE_STRIPE_SECRET_KEY = 'sk_live_1';
		expect(billingConfig().stripe).toBeNull();
		privateEnv.SCRAPSCACHE_STRIPE_WEBHOOK_SECRET = 'whsec_1';
		expect(billingConfig().stripe).toEqual({
			secretKey: 'sk_live_1',
			webhookSecret: 'whsec_1',
			checkoutParams: ''
		});
	});

	it('takes App Store purchases from the apps the server names', () => {
		privateEnv.SCRAPSCACHE_BILLING_PLANS = PLANS;
		privateEnv.SCRAPSCACHE_IOS_APP_IDS =
			'ABCDE12345.com.example.notes, ABCDE12345.com.example.notes.dev';
		expect(billingConfig().appleBundleIds).toEqual(['com.example.notes', 'com.example.notes.dev']);
	});

	it('reads the grace and the workspace limit, with defaults for unset or unusable values', () => {
		privateEnv.SCRAPSCACHE_BILLING_PLANS = PLANS;
		expect(billingConfig()).toMatchObject({ graceMs: 7 * DAY_MS, maxWorkspaces: 3 });
		privateEnv.SCRAPSCACHE_BILLING_GRACE_DAYS = '0';
		privateEnv.SCRAPSCACHE_BILLING_MAX_WORKSPACES = '5';
		expect(billingConfig()).toMatchObject({ graceMs: 0, maxWorkspaces: 5 });
		privateEnv.SCRAPSCACHE_BILLING_GRACE_DAYS = '-1';
		privateEnv.SCRAPSCACHE_BILLING_MAX_WORKSPACES = '0';
		expect(billingConfig()).toMatchObject({ graceMs: 7 * DAY_MS, maxWorkspaces: 3 });
	});

	it('sells nothing, and says so once, when the plans cannot be read', () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		privateEnv.SCRAPSCACHE_BILLING_PLANS = '[{"id":"plus"}]';
		expect(billingConfig().plans).toEqual([]);
		expect(billingConfig().plans).toEqual([]);
		expect(error).toHaveBeenCalledTimes(1);
		expect(error.mock.calls[0][0]).toContain('billing_plans_invalid');
	});
});
