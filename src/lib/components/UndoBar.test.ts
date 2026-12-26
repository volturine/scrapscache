import { render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
import UndoBar from './UndoBar.svelte';

afterEach(() => {
	actionUndo.clear();
});

describe('UndoBar', () => {
	it('keeps its live region mounted, so a new message is announced', async () => {
		render(UndoBar);
		const status = screen.getByRole('status');
		expect(status.textContent?.trim()).toBe('');

		actionUndo.push({ message: 'Moved to Doing', noteIds: [], undo() {}, redo() {} });
		await tick();

		expect(screen.getByRole('status')).toBe(status);
		expect(status.textContent).toContain('Moved to Doing');
		expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
	});

	it('hands the keyboard to the card that comes back', async () => {
		render(UndoBar);
		let card: HTMLElement | undefined;
		actionUndo.push({
			message: 'Moved to trash',
			noteIds: ['b'],
			undo() {
				document.body.insertAdjacentHTML(
					'beforeend',
					'<main><button data-note-open="a"></button><button data-note-open="b"></button></main>'
				);
				card = document.querySelector<HTMLElement>('[data-note-open=b]')!;
			},
			redo() {}
		});
		await tick();

		screen.getByRole('button', { name: 'Undo' }).focus();
		screen.getByRole('button', { name: 'Undo' }).click();

		await vi.waitFor(() => expect(document.activeElement).toBe(card));
		document.querySelector('main')!.remove();
	});

	it('offers no Undo for something that only finished', async () => {
		render(UndoBar);
		actionUndo.push({ message: 'Moved to Doing', noteIds: [], undo() {}, redo() {} });
		actionUndo.announce('Notes imported');
		await tick();

		expect(screen.getByRole('status').textContent?.trim()).toBe('Notes imported');
		expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
	});
});
