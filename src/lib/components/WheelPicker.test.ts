import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WheelPicker from './WheelPicker.svelte';
import WheelPickerHost from '../../tests/WheelPickerHost.svelte';

const testItems = [
	{ value: 0, label: '00' },
	{ value: 1, label: '01' },
	{ value: 2, label: '02' },
	{ value: 3, label: '03' },
	{ value: 4, label: '04' }
];

describe('WheelPicker', () => {
	it('renders primary options and marks the active descendant for current value', () => {
		render(WheelPicker, {
			props: {
				items: testItems,
				value: 2,
				onChange: () => {},
				ariaLabel: 'Test Picker'
			}
		});

		const listbox = screen.getByRole('listbox', { name: 'Test Picker' });
		expect(listbox).toBeTruthy();

		const options = listbox.querySelectorAll('[role="option"]');
		expect(options).toHaveLength(5);
		expect(options[2].getAttribute('aria-selected')).toBe('true');
		expect(listbox.getAttribute('aria-activedescendant')).toBe(options[2].id);
	});

	it('navigates with keyboard ArrowDown and ArrowUp', async () => {
		const onChange = vi.fn();
		render(WheelPicker, {
			props: {
				items: testItems,
				value: 2,
				onChange,
				ariaLabel: 'Test Picker'
			}
		});

		const listbox = screen.getByRole('listbox', { name: 'Test Picker' });
		await fireEvent.keyDown(listbox, { key: 'ArrowDown' });
		expect(onChange).toHaveBeenCalledWith(3);

		await fireEvent.keyDown(listbox, { key: 'ArrowUp' });
		expect(onChange).toHaveBeenCalledWith(1);
	});

	it('selects option on click', async () => {
		const onChange = vi.fn();
		render(WheelPicker, {
			props: {
				items: testItems,
				value: 2,
				onChange,
				ariaLabel: 'Test Picker'
			}
		});

		const option = screen.getByRole('option', { name: '04' });
		await fireEvent.click(option);
		expect(onChange).toHaveBeenCalledWith(4);
	});
});

describe('WheelPicker turned by hand', () => {
	const ROW = 36;
	const wheel = () => screen.getByRole('listbox', { name: 'Hour' });
	const selected = () =>
		wheel().querySelector('[role="option"][aria-selected="true"]')?.textContent;
	/** The row in the middle, by how far the wheel is turned: it may not be the one selected. */
	const shown = () => {
		const track = wheel().firstElementChild as HTMLElement;
		const offset = -Number(/translate3d\([^,]+, (-?[\d.]+)px/.exec(track.style.transform)![1]);
		return String((Math.round(offset / ROW) + 2) % 24);
	};

	/** Turn the wheel up by `rows`, `ms` apart in moves of a row, and leave the pointer down. */
	async function drag(rows: number, ms = 200) {
		await fireEvent.pointerDown(wheel(), { pointerId: 1, button: 0, clientY: 200 });
		for (let row = 1; row <= rows; row += 1) {
			vi.advanceTimersByTime(ms);
			await fireEvent.pointerMove(wheel(), { pointerId: 1, clientY: 200 - row * ROW });
		}
	}

	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('goes on following the value after it was dragged', async () => {
		const { rerender } = render(WheelPickerHost, { props: { value: 12 } });
		await drag(3);
		vi.advanceTimersByTime(500);
		await fireEvent.pointerUp(wheel(), { pointerId: 1 });
		await vi.advanceTimersByTimeAsync(2_000);
		expect(selected()).toBe('15');

		await rerender({ value: 9 });
		expect(selected()).toBe('9');
		expect(shown()).toBe('9');
	});

	it('takes the row a flick will land on as soon as it is let go', async () => {
		render(WheelPickerHost, { props: { value: 12 } });
		await drag(2, 30);
		await fireEvent.pointerUp(wheel(), { pointerId: 1 });

		const landing = selected();
		expect(['12', '13', '14']).not.toContain(landing);
		// Still turning, and not there yet.
		await vi.advanceTimersByTimeAsync(32);
		expect(shown()).not.toBe(landing);

		await vi.advanceTimersByTimeAsync(3_000);
		expect(shown()).toBe(landing);
		expect(selected()).toBe(landing);
	});

	it('takes each row a mouse wheel turns to', async () => {
		render(WheelPickerHost, { props: { value: 12 } });
		await fireEvent.wheel(wheel(), { deltaY: ROW * 2 });
		expect(selected()).toBe('14');
	});

	it('stays on the row it was held on', async () => {
		render(WheelPickerHost, { props: { value: 12 } });
		await drag(2, 30);
		vi.advanceTimersByTime(1_000);
		await fireEvent.pointerUp(wheel(), { pointerId: 1 });
		await vi.advanceTimersByTimeAsync(3_000);
		expect(selected()).toBe('14');
	});

	it('leaves the pointer to the row until it is dragged, so a click reaches it', async () => {
		const capture = vi.spyOn(Element.prototype, 'setPointerCapture');
		render(WheelPickerHost, { props: { value: 12 } });
		await fireEvent.pointerDown(wheel(), { pointerId: 1, button: 0, clientY: 200 });
		await fireEvent.pointerMove(wheel(), { pointerId: 1, clientY: 198 });
		expect(capture).not.toHaveBeenCalled();
		await fireEvent.pointerMove(wheel(), { pointerId: 1, clientY: 180 });
		expect(capture).toHaveBeenCalledOnce();
		capture.mockRestore();
	});

	it('shows what was set when that is not what was asked for', async () => {
		// Clocks go forward: 2:00 does not exist that day and becomes 3:00.
		render(WheelPickerHost, {
			props: { value: 3, accept: (hour: number) => (hour === 2 ? 3 : hour) }
		});
		await fireEvent.keyDown(wheel(), { key: 'ArrowUp' });
		expect(selected()).toBe('3');
		expect(shown()).toBe('3');
	});
});
