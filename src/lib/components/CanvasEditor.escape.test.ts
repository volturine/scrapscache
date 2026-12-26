import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CanvasEditor from './CanvasEditor.svelte';

const host = vi.hoisted(() => ({ wantsEscape: vi.fn(() => false) }));
const drawing = vi.hoisted(() => ({ change: (_differs: boolean) => {} }));
/** Excalidraw's part: a surface whose keys its own document listener stops. */
vi.mock('#lib/excalidrawHost.js', () => ({
	mountExcalidraw: vi.fn(
		async (node: HTMLElement, options: { onDrawingChange(differs: boolean): void }) => {
			drawing.change = options.onDrawingChange;
			const surface = node.appendChild(document.createElement('div'));
			surface.dataset.testid = 'surface';
			const stop = (event: Event) => event.stopPropagation();
			document.addEventListener('keydown', stop);
			return {
				...host,
				destroy: () => document.removeEventListener('keydown', stop),
				showLibrary: () => {},
				snapshot: () => ({ elements: [], appState: {}, files: {} })
			};
		}
	)
}));

const onClose = vi.fn();
const outer = vi.fn();
let confirm: ReturnType<typeof vi.spyOn>;

async function openCanvas(props: { readOnly?: boolean } = {}) {
	render(CanvasEditor, { props: { onClose, ...props } });
	return screen.findByTestId('surface');
}

beforeEach(() => {
	confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
	window.addEventListener('keydown', outer);
});
afterEach(() => {
	window.removeEventListener('keydown', outer);
	host.wantsEscape.mockReturnValue(false);
	vi.restoreAllMocks();
	onClose.mockClear();
	outer.mockClear();
});

describe('Escape on a canvas', () => {
	it.each([{ readOnly: true }, {}])(
		'closes an untouched one without asking (%o)',
		async (props) => {
			const surface = await openCanvas(props);
			await fireEvent.keyDown(surface, { key: 'Shift' });
			await fireEvent.keyDown(surface, { key: 'Escape' });
			expect(onClose).toHaveBeenCalledOnce();
			expect(confirm).not.toHaveBeenCalled();
			expect(outer).not.toHaveBeenCalled();
		}
	);

	it('asks before it throws a changed drawing away', async () => {
		const surface = await openCanvas();
		drawing.change(true);
		await fireEvent.keyDown(surface, { key: 'Escape' });
		expect(confirm).toHaveBeenCalledOnce();
		expect(onClose).not.toHaveBeenCalled();
	});

	it('is left to the drawing while that has something to put down', async () => {
		host.wantsEscape.mockReturnValue(true);
		const surface = await openCanvas();
		await fireEvent.keyDown(surface, { key: 'Escape' });
		expect(onClose).not.toHaveBeenCalled();
		expect(confirm).not.toHaveBeenCalled();

		// Put down, it leaves the canvas as it was: not changed.
		host.wantsEscape.mockReturnValue(false);
		await fireEvent.keyDown(surface, { key: 'Escape' });
		expect(onClose).toHaveBeenCalledOnce();
	});
});
