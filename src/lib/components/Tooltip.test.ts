import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import Tooltip from './Tooltip.svelte';

const children = createRawSnippet(() => ({ render: () => '<button>Archive</button>' }));

describe('Tooltip', () => {
	it('renders children with tooltip trigger', () => {
		const { container } = render(Tooltip, {
			props: {
				content: 'Helpful description',
				children: (() => {}) as any
			}
		});
		expect(container).toBeTruthy();
	});

	it('goes with Escape and leaves the key to the layer under it', async () => {
		const underneath = vi.fn();
		window.addEventListener('keydown', underneath);
		try {
			render(Tooltip, { props: { content: 'Archive the note', openDelay: 0, children } });
			const button = screen.getByRole('button', { name: 'Archive' });
			await fireEvent.pointerMove(button.parentElement!, { pointerType: 'mouse' });
			const tip = await screen.findByRole('tooltip');
			await waitFor(() => expect(tip.dataset.state).toBe('open'));

			await fireEvent.keyDown(button, { key: 'Escape' });
			expect(underneath).toHaveBeenCalledOnce();
			await waitFor(() => expect(tip.dataset.state).toBe('closed'));
		} finally {
			window.removeEventListener('keydown', underneath);
		}
	});
});
