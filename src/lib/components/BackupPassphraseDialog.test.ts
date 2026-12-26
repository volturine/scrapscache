import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import BackupPassphraseDialog from './BackupPassphraseDialog.svelte';

function dispatchPointerDown(target: Element): MouseEvent {
	const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
	target.dispatchEvent(event);
	return event;
}

describe('BackupPassphraseDialog', () => {
	it('leaves passphrase pointer focus and caret placement to the browser', () => {
		render(BackupPassphraseDialog, {
			props: {
				mode: 'import',
				onSubmit: vi.fn(),
				onClose: vi.fn()
			}
		});
		const input = document.body.querySelector('input[type="password"]') as HTMLInputElement;
		const pointerDown = dispatchPointerDown(input);

		expect(pointerDown.defaultPrevented).toBe(false);
		expect(input.classList.contains('bg-transparent')).toBe(false);
		const overlay = input.closest('[role="presentation"]') as HTMLElement;
		expect(overlay.className).toContain(
			'scrapscache-dialog-recipe__portal--presentation_appOverlay'
		);
		expect(overlay.classList.contains('pos_fixed')).toBe(false);
	});

	it('sets aria-invalid on passphrase input when error is provided', () => {
		const { unmount } = render(BackupPassphraseDialog, {
			props: {
				mode: 'import',
				error: 'Wrong passphrase',
				onSubmit: vi.fn(),
				onClose: vi.fn()
			}
		});
		const input = document.body.querySelector('input[type="password"]') as HTMLInputElement;
		expect(input.getAttribute('aria-invalid')).toBe('true');
		unmount();

		render(BackupPassphraseDialog, {
			props: {
				mode: 'import',
				onSubmit: vi.fn(),
				onClose: vi.fn()
			}
		});
		const cleanInput = document.body.querySelector('input[type="password"]') as HTMLInputElement;
		expect(cleanInput.getAttribute('aria-invalid')).toBe('false');
	});

	it('asks for a long passphrase only when making a backup, as an old one may be shorter', async () => {
		const onSubmit = vi.fn();
		const { rerender } = render(BackupPassphraseDialog, {
			props: { mode: 'import', onSubmit, onClose: vi.fn() }
		});
		const field = screen.getByLabelText('Backup passphrase');
		await fireEvent.submit(field.closest('form')!);
		expect(screen.getByRole('alert').textContent?.trim()).toBe('Enter the passphrase.');
		await fireEvent.input(field, { target: { value: 'short' } });
		await fireEvent.submit(field.closest('form')!);
		expect(onSubmit).toHaveBeenCalledExactlyOnceWith('short');

		await rerender({ mode: 'export' });
		await fireEvent.submit(field.closest('form')!);
		expect(screen.getByRole('alert').textContent?.trim()).toBe('Use at least 12 characters.');
		expect(onSubmit).toHaveBeenCalledOnce();
	});

	it('forgets what was typed once it closes', async () => {
		const props = { mode: 'export' as const, onSubmit: vi.fn(), onClose: vi.fn() };
		const { rerender } = render(BackupPassphraseDialog, { props });
		await fireEvent.input(screen.getByLabelText('Backup passphrase'), {
			target: { value: 'a long passphrase' }
		});
		await fireEvent.input(screen.getByLabelText('Confirm passphrase'), {
			target: { value: 'another one' }
		});
		await fireEvent.submit(screen.getByLabelText('Backup passphrase').closest('form')!);
		expect(screen.getByRole('alert').textContent?.trim()).toBe('The passphrases do not match.');

		await rerender({ ...props, open: false });
		await rerender({ ...props, open: true });
		expect(screen.getByLabelText<HTMLInputElement>('Backup passphrase').value).toBe('');
		expect(screen.getByLabelText<HTMLInputElement>('Confirm passphrase').value).toBe('');
		expect(screen.queryByRole('alert')).toBeNull();
	});
});
