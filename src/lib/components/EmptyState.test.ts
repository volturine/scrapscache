import { fireEvent, render, screen } from '@testing-library/svelte';
import { StickyNote } from '@lucide/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notesStore } from '#lib/stores/notes.svelte.js';
import EmptyState from './EmptyState.svelte';

beforeEach(() => {
	notesStore.loaded = true;
});

afterEach(() => {
	notesStore.loading = false;
	notesStore.loaded = false;
});

describe('EmptyState', () => {
	it('does not take notes that could not be read for none', async () => {
		notesStore.notes = [];
		notesStore.deviceReadFailed = true;
		render(EmptyState, { props: { icon: StickyNote, description: 'Start with a note.' } });
		expect(screen.queryByText('Start with a note.')).toBeNull();

		notesStore.deviceReadFailed = false;
		await tick();
		expect(screen.getByText('Start with a note.')).toBeTruthy();
	});

	it('offers a button action when one is available', async () => {
		const onAction = vi.fn();
		render(EmptyState, {
			props: {
				icon: StickyNote,
				description: 'Start with a note.',
				actionLabel: 'Create note',
				onAction
			}
		});

		const action = screen.getByRole('button', { name: 'Create note' });
		expect(action).toBeTruthy();
		await fireEvent.click(action);
		expect(onAction).toHaveBeenCalledTimes(1);
	});

	it('uses a link for navigation actions', () => {
		render(EmptyState, {
			props: {
				icon: StickyNote,
				description: 'This label is gone.',
				actionLabel: 'Go to Notes',
				href: '/' as const
			}
		});

		expect(screen.getByRole('link', { name: 'Go to Notes' }).getAttribute('href')).toBe('/');
	});

	it('shows nothing before the notes have been read, also before loading starts', async () => {
		notesStore.loaded = false;
		render(EmptyState, {
			props: {
				icon: StickyNote,
				description: 'Start with a note.',
				actionLabel: 'Create note',
				onAction: vi.fn()
			}
		});

		expect(screen.queryByText('Start with a note.')).toBeNull();

		notesStore.loading = true;
		await tick();
		expect(screen.queryByText('Start with a note.')).toBeNull();

		notesStore.loading = false;
		notesStore.loaded = true;
		await tick();

		expect(screen.getByText('Start with a note.')).toBeTruthy();
	});
});
