import { describe, expect, it } from 'vitest';
import { addFiredReminderKeys, getFiredReminderKeys } from './idb';
import { TEST_WORKSPACE } from '../../tests/workspace';

describe('reminder delivery claims', () => {
	it('allows only one concurrent claim for a wake id', async () => {
		const wakeId = 'a'.repeat(43);
		const claims = await Promise.all([
			addFiredReminderKeys(TEST_WORKSPACE, [wakeId]),
			addFiredReminderKeys(TEST_WORKSPACE, [wakeId])
		]);

		expect(claims.flat()).toEqual([wakeId]);
		expect(await getFiredReminderKeys(TEST_WORKSPACE)).toEqual([wakeId]);
	});
});
