import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	firstRepeatTime,
	isReminderTime,
	normalizeRepeat,
	reminderDueAt,
	reminderNextAt,
	reminderTimesBetween,
	repeatTimes,
	type ReminderRepeat,
	type RepeatUnit
} from './reminderRepeat.js';

const ZONES = ['UTC', 'Europe/Bratislava', 'America/New_York', 'Pacific/Auckland'] as const;
const UNITS: RepeatUnit[] = ['day', 'week', 'month', 'year'];

const repeatArb: fc.Arbitrary<ReminderRepeat> = fc
	.record({
		unit: fc.constantFrom(...UNITS),
		every: fc.integer({ min: 1, max: 6 }),
		zone: fc.constantFrom(...ZONES),
		weekdays: fc.option(
			fc.uniqueArray(fc.integer({ min: 0, max: 6 }), { minLength: 1, maxLength: 4 }),
			{ nil: undefined }
		)
	})
	.map(({ unit, every, zone, weekdays }) =>
		unit === 'week' && weekdays
			? { unit, every, zone, weekdays: weekdays.toSorted((a, b) => a - b) }
			: { unit, every, zone }
	);

// Spans 2024 (leap year) through 2027, including spring-forward and fall-back DST transitions.
const firstMsArb = fc.integer({
	min: Date.UTC(2024, 0, 1),
	max: Date.UTC(2027, 11, 31)
});

describe('reminderRepeat properties (fast-check)', () => {
	it('repeatTimes is strictly monotonic, >= first, and consistent with isReminderTime/due/next', () => {
		fc.assert(
			fc.property(firstMsArb, repeatArb, (first, repeat) => {
				const sched = { reminder: first, repeat };
				const yielded: number[] = [];
				for (const at of repeatTimes(first, repeat)) {
					yielded.push(at);
					if (yielded.length >= 8) break;
				}
				expect(yielded.length).toBe(8);
				for (let i = 0; i < yielded.length; i++) {
					const t = yielded[i];
					expect(t).toBeGreaterThanOrEqual(first);
					if (i > 0) expect(t).toBeGreaterThan(yielded[i - 1]);
					expect(isReminderTime(sched, t)).toBe(true);
					expect(reminderDueAt(sched, t)).toBe(t);
					const next = reminderNextAt(sched, t);
					expect(next).not.toBeNull();
					if (i + 1 < yielded.length) expect(next).toBe(yielded[i + 1]);
				}

				const windowTimes = reminderTimesBetween(sched, yielded[1], yielded[5]);
				expect(windowTimes).toEqual(yielded.slice(1, 6));
			}),
			{ numRuns: 100 }
		);
	});

	it('firstRepeatTime is always in the future relative to now when picked <= now', () => {
		fc.assert(
			fc.property(
				firstMsArb,
				repeatArb,
				fc.integer({ min: -30 * 86_400_000, max: 30 * 86_400_000 }),
				(picked, repeat, delta) => {
					const now = picked + delta;
					const chosen = firstRepeatTime(picked, repeat, now);
					expect(chosen).toBeGreaterThan(now);
					expect(isReminderTime({ reminder: picked, repeat }, chosen)).toBe(true);
				}
			),
			{ numRuns: 80 }
		);
	});

	it('normalizeRepeat is idempotent on valid repeats and never throws on arbitrary fuzz input', () => {
		fc.assert(
			fc.property(repeatArb, (repeat) => {
				const once = normalizeRepeat(repeat);
				expect(once).toBeDefined();
				expect(normalizeRepeat(once)).toEqual(once);
			}),
			{ numRuns: 100 }
		);

		fc.assert(
			fc.property(fc.anything(), (fuzz) => {
				const result = normalizeRepeat(fuzz);
				if (result !== undefined) {
					expect(normalizeRepeat(result)).toEqual(result);
				}
			}),
			{ numRuns: 200 }
		);
	});
});
