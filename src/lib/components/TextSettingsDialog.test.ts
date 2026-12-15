import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MARKDOWN_COLOR_DEFAULTS, MARKDOWN_KINDS, uiStore } from '#lib/stores/ui.svelte.js';
import TextSettingsDialog from './TextSettingsDialog.svelte';

afterEach(() => {
	uiStore.textSize = 14;
	uiStore.titleSize = 15;
	uiStore.codeSize = 13;
	uiStore.codeWrap = false;
	uiStore.markdownColor = true;
	for (const kind of MARKDOWN_KINDS) uiStore.setMarkdownColor(kind, MARKDOWN_COLOR_DEFAULTS[kind]);
});

function open() {
	const onClose = vi.fn();
	render(TextSettingsDialog, { props: { onClose } });
	return { onClose };
}

describe('TextSettingsDialog', () => {
	it('moves the app text a step at a time from the keyboard, marking the default', async () => {
		open();
		const slider = screen.getByRole('slider', { name: 'App text' });
		expect(slider.getAttribute('aria-valuenow')).toBe('14');
		expect(screen.getByText('14 px · Default')).toBeTruthy();

		slider.focus();
		await fireEvent.keyDown(slider, { key: 'ArrowRight' });
		await fireEvent.keyDown(slider, { key: 'ArrowRight' });

		expect(uiStore.textSize).toBe(16);
		expect(screen.getByText('16 px')).toBeTruthy();
	});

	it('sizes note titles and code on sliders of their own, leaving the app text', async () => {
		open();
		const titles = screen.getByRole('slider', { name: 'Note titles' });
		expect(titles.getAttribute('aria-valuenow')).toBe('15');
		titles.focus();
		await fireEvent.keyDown(titles, { key: 'ArrowRight' });
		expect(uiStore.titleSize).toBe(16);

		const code = screen.getByRole('slider', { name: 'Code size' });
		expect(code.getAttribute('aria-valuenow')).toBe('13');
		code.focus();
		await fireEvent.keyDown(code, { key: 'ArrowLeft' });
		expect(uiStore.codeSize).toBe(12);
		expect(uiStore.textSize).toBe(14);
	});

	it('wraps long code lines when asked', async () => {
		open();
		const wrap = screen.getByRole('checkbox', { name: 'Wrap long lines' });
		expect((wrap as HTMLInputElement).checked).toBe(false);

		await fireEvent.click(wrap);
		expect(uiStore.codeWrap).toBe(true);
	});

	it('is a dialog named by its title, closed from its close button', async () => {
		const { onClose } = open();
		expect(screen.getByRole('dialog', { name: 'Text and code' })).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
		expect(onClose).toHaveBeenCalledOnce();
	});

	it('renders the Markdown section with named colour radio groups and updates the store', async () => {
		open();
		const section = screen.getByRole('region', { name: 'Markdown' });
		expect(section.querySelector('.markdown-token-heading-2')?.textContent).toBe('Day 1');
		expect(section.querySelector('.markdown-token-strong')?.textContent).toBe('Thursday');
		expect(section.querySelector('.markdown-token-emphasis')?.textContent).toBe('last');
		expect(section.querySelector('.markdown-token-code')?.textContent).toBe('npm test');
		expect(
			within(section).getByText('Headings, emphasis and code each take the colour you pick.')
		).toBeTruthy();

		for (const name of ['Headings', 'Bold, italic, strike', 'Code']) {
			const group = within(section).getByRole('radiogroup', { name });
			const radios = within(group).getAllByRole('radio');
			expect(radios.map((radio) => radio.getAttribute('value'))).toEqual([
				'none',
				'amber',
				'blue',
				'green',
				'rose'
			]);
			for (const option of ['None', 'Amber', 'Blue', 'Green', 'Rose']) {
				expect(within(group).getByRole('radio', { name: option })).toBeTruthy();
			}
		}

		const headings = within(section).getByRole('radiogroup', { name: 'Headings' });
		await fireEvent.click(within(headings).getByRole('radio', { name: 'Green' }));
		expect(uiStore.markdownColors.heading).toBe('green');
		expect(document.documentElement.getAttribute('data-markdown-heading')).toBe('green');

		const emphasis = within(section).getByRole('radiogroup', { name: 'Bold, italic, strike' });
		await fireEvent.click(within(emphasis).getByRole('radio', { name: 'None' }));
		expect(uiStore.markdownColors.emphasis).toBe('none');
		expect(document.documentElement.getAttribute('data-markdown-emphasis')).toBe('none');
	});

	it('hides the Markdown colour rows when Colour the syntax is turned off, and brings them back', async () => {
		open();
		const toggle = screen.getByRole('checkbox', { name: 'Colour the syntax' }) as HTMLInputElement;
		expect(toggle.checked).toBe(true);

		await fireEvent.click(toggle);
		expect(uiStore.markdownColor).toBe(false);
		expect(screen.queryByRole('radiogroup', { name: 'Headings' })).toBeNull();
		expect(screen.queryByRole('radiogroup', { name: 'Bold, italic, strike' })).toBeNull();
		expect(screen.queryByRole('radiogroup', { name: 'Code' })).toBeNull();
		expect(
			screen.getByText('Marks stay grey; bold and italic show as bold and italic.')
		).toBeTruthy();

		await fireEvent.click(toggle);
		expect(uiStore.markdownColor).toBe(true);
		expect(screen.getByRole('radiogroup', { name: 'Headings' })).toBeTruthy();
		expect(screen.getByRole('radiogroup', { name: 'Bold, italic, strike' })).toBeTruthy();
		expect(screen.getByRole('radiogroup', { name: 'Code' })).toBeTruthy();
	});
});
