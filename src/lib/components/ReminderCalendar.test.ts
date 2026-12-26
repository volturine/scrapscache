import { fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tickAppClock } from '#lib/appClock.svelte.js';
import ReminderCalendarTestWrapper from '../../tests/ReminderCalendarTestWrapper.svelte';
import type { ReminderDayFilter } from './ReminderCalendar.svelte';

function getFilterState(container: HTMLElement): ReminderDayFilter | null {
	const el = container.querySelector('[data-testid="selected-json"]');
	if (!el || !el.textContent) return null;
	return JSON.parse(el.textContent);
}

describe('ReminderCalendar daily and range filtering', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('selects a single day on regular click by default and toggles off on repeat click', async () => {
		const { container } = render(ReminderCalendarTestWrapper, {
			props: { notes: [] }
		});

		const day15 = container.querySelector(
			'button[data-view="day"][data-value$="-15"]'
		) as HTMLButtonElement;
		expect(day15).toBeTruthy();

		await fireEvent.pointerDown(day15);
		await fireEvent.pointerUp(day15);
		await fireEvent.click(day15);
		await tick();

		const selected = getFilterState(container);
		expect(selected).toBeTruthy();
		expect(selected?.from).toMatch(/-15$/);
		expect(selected?.to).toBe(selected?.from);
		expect(container.textContent).toContain('Day filter active');

		// Click day 15 again -> toggles off
		await fireEvent.pointerDown(day15);
		await fireEvent.pointerUp(day15);
		await fireEvent.click(day15);
		await tick();

		expect(getFilterState(container)).toBeNull();
		expect(container.textContent).not.toContain('Day filter active');
	});

	it('switches to range selection on longpress and completes range on next click', async () => {
		const { container } = render(ReminderCalendarTestWrapper, {
			props: { notes: [] }
		});

		const day10 = container.querySelector(
			'button[data-view="day"][data-value$="-10"]'
		) as HTMLButtonElement;
		const day20 = container.querySelector(
			'button[data-view="day"][data-value$="-20"]'
		) as HTMLButtonElement;
		expect(day10).toBeTruthy();
		expect(day20).toBeTruthy();

		// Longpress day 10 (hold for 450ms)
		await fireEvent.pointerDown(day10);
		vi.advanceTimersByTime(450);
		await tick();

		const selectedAfterLongPress = getFilterState(container);
		expect(selectedAfterLongPress).toBeTruthy();
		expect(selectedAfterLongPress?.from).toMatch(/-10$/);
		expect(selectedAfterLongPress?.to).toBeNull();
		expect(container.textContent).toContain('Pick an end day');

		// Releasing day 10 triggers pointerUp and trailing click which should NOT complete or cancel
		await fireEvent.pointerUp(day10);
		await fireEvent.click(day10);
		await tick();
		expect(getFilterState(container)?.to).toBeNull();

		// Clicking day 20 completes the range
		await fireEvent.pointerDown(day20);
		await fireEvent.pointerUp(day20);
		await fireEvent.click(day20);
		await tick();

		const selectedRange = getFilterState(container);
		expect(selectedRange?.from).toMatch(/-10$/);
		expect(selectedRange?.to).toMatch(/-20$/);
		expect(container.textContent).toContain('Range filter active');
	});

	it('handles reverse range selection when end date is before start date', async () => {
		const { container } = render(ReminderCalendarTestWrapper, {
			props: { notes: [] }
		});

		const day20 = container.querySelector(
			'button[data-view="day"][data-value$="-20"]'
		) as HTMLButtonElement;
		const day10 = container.querySelector(
			'button[data-view="day"][data-value$="-10"]'
		) as HTMLButtonElement;

		await fireEvent.pointerDown(day20);
		vi.advanceTimersByTime(450);
		await tick();
		await fireEvent.pointerUp(day20);
		await fireEvent.click(day20);
		await tick();

		await fireEvent.pointerDown(day10);
		await fireEvent.pointerUp(day10);
		await fireEvent.click(day10);
		await tick();

		const selected = getFilterState(container);
		expect(selected?.from).toMatch(/-10$/);
		expect(selected?.to).toMatch(/-20$/);
		expect(container.textContent).toContain('Range filter active');
	});

	it('supports Shift+Click to initiate range selection', async () => {
		const { container } = render(ReminderCalendarTestWrapper, {
			props: { notes: [] }
		});

		const day12 = container.querySelector(
			'button[data-view="day"][data-value$="-12"]'
		) as HTMLButtonElement;
		const day18 = container.querySelector(
			'button[data-view="day"][data-value$="-18"]'
		) as HTMLButtonElement;

		await fireEvent.click(day12, { shiftKey: true });
		await tick();
		const selectedStart = getFilterState(container);
		expect(selectedStart?.from).toMatch(/-12$/);
		expect(selectedStart?.to).toBeNull();
		expect(container.textContent).toContain('Pick an end day');

		await fireEvent.click(day18);
		await tick();
		const selectedRange = getFilterState(container);
		expect(selectedRange?.from).toMatch(/-12$/);
		expect(selectedRange?.to).toMatch(/-18$/);
		expect(container.textContent).toContain('Range filter active');
	});

	it('cancels longpress timer if pointer leaves before 450ms', async () => {
		const { container } = render(ReminderCalendarTestWrapper, {
			props: { notes: [] }
		});

		const day15 = container.querySelector(
			'button[data-view="day"][data-value$="-15"]'
		) as HTMLButtonElement;

		await fireEvent.pointerDown(day15);
		vi.advanceTimersByTime(200);
		await fireEvent.pointerLeave(day15);
		vi.advanceTimersByTime(300);
		await tick();

		expect(getFilterState(container)).toBeNull();
	});

	it('supports Today and Clear buttons', async () => {
		const { container } = render(ReminderCalendarTestWrapper, {
			props: { notes: [] }
		});

		const todayBtn = screen.getByRole('button', { name: 'Today' });
		const clearBtn = screen.getByRole('button', { name: 'Clear' });

		await fireEvent.click(todayBtn);
		await tick();
		const selected = getFilterState(container);
		expect(selected).toBeTruthy();
		expect(selected?.from).toBe(selected?.to);
		expect(container.textContent).toContain('Day filter active');

		await fireEvent.click(clearBtn);
		await tick();
		expect(getFilterState(container)).toBeNull();
	});

	it('brings today’s month back with Today, and only there takes the filter off', async () => {
		vi.setSystemTime(new Date(2026, 10, 15, 12));
		const { container } = render(ReminderCalendarTestWrapper, { props: { notes: [] } });
		const today = screen.getByRole('button', { name: 'Today' });
		const next = () => screen.getByRole('button', { name: 'Next month' });

		await fireEvent.click(next());
		await fireEvent.click(next());
		expect(screen.getByRole('button', { name: 'January 2027' })).toBeTruthy();
		await fireEvent.click(today);
		expect(screen.getByRole('button', { name: 'November 2026' })).toBeTruthy();
		expect(getFilterState(container)?.from).toBe('2026-11-15');

		await fireEvent.click(next());
		await fireEvent.click(today);
		expect(screen.getByRole('button', { name: 'November 2026' })).toBeTruthy();
		expect(getFilterState(container)?.from).toBe('2026-11-15');

		await fireEvent.click(today);
		expect(getFilterState(container)).toBeNull();
	});

	it.each(['Enter', ' '])('filters by a day with the key %j', async (key) => {
		const { container } = render(ReminderCalendarTestWrapper, { props: { notes: [] } });
		const day = container.querySelector<HTMLElement>('button[data-value$="-15"]')!;

		await fireEvent.keyDown(day, { key });

		expect(getFilterState(container)?.from).toMatch(/-15$/);
		expect(day.getAttribute('aria-label')).not.toMatch(/^Starting range/);
	});

	it('moves focus with the arrow keys', async () => {
		vi.useRealTimers();
		const { container } = render(ReminderCalendarTestWrapper, { props: { notes: [] } });
		const today = container.querySelector<HTMLElement>('button[data-focus]')!;
		const back = new Date().getDate() > 1;
		today.focus();

		await fireEvent.keyDown(today, { key: back ? 'ArrowLeft' : 'ArrowRight' });

		await vi.waitFor(() => {
			expect(document.activeElement).not.toBe(today);
			expect(document.activeElement?.getAttribute('data-part')).toBe('table-cell-trigger');
		});
	});
});

describe('ReminderCalendar with a repeating reminder', () => {
	afterEach(() => {
		vi.useRealTimers();
		tickAppClock();
	});

	it('marks every day in view the reminder comes on', () => {
		const now = new Date();
		const first = new Date(now.getFullYear(), now.getMonth(), 1, 9).getTime();
		const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		const { container } = render(ReminderCalendarTestWrapper, {
			props: {
				notes: [
					{
						id: 'weekly',
						title: 'Bins',
						body: '',
						color: 'default',
						pinned: false,
						archived: false,
						trashed: false,
						trashedAt: null,
						createdAt: 1,
						updatedAt: 1,
						reminder: first,
						repeat: { unit: 'week', every: 1, weekdays: [1, 4], zone },
						labels: []
					}
				]
			}
		});
		const marked = [...container.querySelectorAll('button[data-view="day"]')]
			.filter((day) => day.querySelector('.reminder-dot'))
			.map((day) => new Date(`${day.getAttribute('data-value')}T12:00`).getDay());
		expect(marked.length).toBeGreaterThanOrEqual(8);
		expect(new Set(marked)).toEqual(new Set([1, 4]));
	});

	it('marks the last days of a six-week month and moves the ring at midnight', async () => {
		const now = new Date(2026, 11, 23, 23, 55).getTime();
		vi.useFakeTimers();
		vi.setSystemTime(now);
		tickAppClock(now);
		const { container } = render(ReminderCalendarTestWrapper, {
			props: {
				notes: [
					{
						id: 'daily',
						title: 'Pills',
						body: '',
						color: 'default',
						pinned: false,
						archived: false,
						trashed: false,
						trashedAt: null,
						createdAt: 1,
						updatedAt: 1,
						reminder: now,
						repeat: {
							unit: 'day',
							every: 1,
							zone: Intl.DateTimeFormat().resolvedOptions().timeZone
						},
						labels: []
					}
				]
			}
		});
		expect(container.querySelector('[data-value="2027-01-10"] .reminder-dot')).toBeTruthy();
		const ringed = () =>
			[...container.querySelectorAll('button[data-today]')].map((day) =>
				day.getAttribute('data-value')
			);
		expect(ringed()).toEqual(['2026-12-23']);

		vi.setSystemTime(now + 600_000);
		tickAppClock(now + 600_000);
		await tick();
		expect(ringed()).toEqual(['2026-12-24']);
	});

	it('marks a day red while a reminder on it is overdue', () => {
		// Mid-month so today and today+8 days both sit on the six-week grid.
		const now = new Date(2026, 10, 15, 12).getTime();
		vi.useFakeTimers();
		vi.setSystemTime(now);
		tickAppClock(now);
		const base = {
			title: '',
			body: '',
			color: 'default' as const,
			pinned: false,
			archived: false,
			trashed: false,
			trashedAt: null,
			createdAt: 1,
			updatedAt: 1,
			labels: []
		};
		const { container } = render(ReminderCalendarTestWrapper, {
			props: {
				notes: [
					{ ...base, id: 'late', reminder: now - 3_600_000 },
					{ ...base, id: 'soon', reminder: now + 8 * 86_400_000 }
				]
			}
		});
		const dots = [...container.querySelectorAll('.reminder-dot')];
		expect(dots).toHaveLength(2);
		expect(dots.filter((dot) => dot.hasAttribute('data-overdue'))).toHaveLength(1);
		// A screen reader hears what the dot means, as part of the day's name.
		const labels = [...container.querySelectorAll('button[data-view="day"]')]
			.map((day) => day.getAttribute('aria-label') ?? '')
			.filter((label) => label.includes('reminder'));
		expect(labels).toHaveLength(2);
		expect(labels.some((label) => /, 1 reminder overdue$/.test(label))).toBe(true);
		expect(labels.some((label) => /, 1 reminder coming$/.test(label))).toBe(true);
	});
});
