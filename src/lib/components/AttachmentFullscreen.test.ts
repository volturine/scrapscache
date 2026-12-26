import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AttachmentFullscreen from './AttachmentFullscreen.svelte';
import type { NoteImage } from '#lib/types.js';

const files = vi.hoisted(() => ({ openAttachment: vi.fn(), saveAttachment: vi.fn() }));
vi.mock('#lib/noteImages.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/noteImages.js')>()),
	...files
}));

function pdfAttachment(partial: Partial<NoteImage> = {}): NoteImage {
	return {
		id: 'pdf-1',
		mime: 'application/pdf',
		name: 'doc.pdf',
		dataUrl: `data:application/pdf;base64,${btoa('%PDF-1.4')}`,
		createdAt: 1,
		...partial
	};
}

describe('AttachmentFullscreen text viewer', () => {
	it('shows the text exactly as it is in the file', async () => {
		render(AttachmentFullscreen, {
			props: {
				attachment: pdfAttachment({
					mime: 'text/csv',
					name: 'list.csv',
					dataUrl: `data:text/csv;base64,${btoa('name,count\n  tea,2\n')}`
				}),
				onClose: () => {}
			}
		});
		await waitFor(() =>
			expect(document.body.querySelector('pre')?.textContent).toBe('name,count\n  tea,2\n')
		);
	});
});

describe('AttachmentFullscreen PDF viewer', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('offers to open the PDF where a frame would stay blank', async () => {
		vi.stubGlobal('GestureEvent', class {});
		render(AttachmentFullscreen, {
			props: { attachment: pdfAttachment(), onClose: () => {} }
		});
		await waitFor(() =>
			expect(document.body.querySelector('button:not([aria-label])')?.textContent).toContain(
				'Open PDF'
			)
		);
		expect(document.body.querySelector('iframe')).toBeNull();
	});

	it('renders a PDF blob in an unsandboxed iframe', async () => {
		render(AttachmentFullscreen, {
			props: {
				attachment: pdfAttachment(),
				onClose: () => {}
			}
		});

		const iframe = await waitFor(() => {
			const node = document.body.querySelector('iframe');
			expect(node).toBeTruthy();
			return node as HTMLIFrameElement;
		});

		expect(iframe.getAttribute('sandbox')).toBeNull();
		expect(iframe.getAttribute('src')).toMatch(/^blob:/);
		expect(iframe.getAttribute('title')).toBe('doc.pdf');
	});

	it('shows an error when the PDF bytes are missing', async () => {
		render(AttachmentFullscreen, {
			props: {
				attachment: pdfAttachment({ dataUrl: '' }),
				onClose: () => {}
			}
		});

		await waitFor(() => {
			expect(document.body.textContent).toContain('Could not open this attachment.');
		});
		expect(document.body.querySelector('iframe')).toBeNull();
	});
});

it.each([
	['Download file', files.saveAttachment],
	['Open PDF', files.openAttachment]
])('says so when %s fails', async (name, action) => {
	vi.stubGlobal('GestureEvent', class {});
	action.mockRejectedValueOnce(new Error('No space left.'));
	try {
		render(AttachmentFullscreen, { props: { attachment: pdfAttachment(), onClose: () => {} } });
		await fireEvent.click(await screen.findByRole('button', { name }));
		expect((await screen.findByRole('alert')).textContent).toContain('No space left.');
	} finally {
		vi.unstubAllGlobals();
	}
});

it('opens in the layer that stays clear of the notch and the home indicator', () => {
	const overlay = document.createElement('div');
	overlay.setAttribute('data-app-overlay', '');
	document.body.append(overlay);
	try {
		render(AttachmentFullscreen, { props: { attachment: pdfAttachment(), onClose: () => {} } });
		expect(overlay.querySelector('[role="dialog"]')).toBeTruthy();
	} finally {
		overlay.remove();
	}
});
