import { expect, test, type Page } from '@playwright/test';
import { composer, composerPrompt, createNote, editor, noteCard, openEmptyApp } from './app';

/**
 * Emulate a software keyboard of `keyboardHeight` px without relying on an OS IME.
 * Sets `html.keyboard-open` and `--app-keyboard-bottom` and guards against
 * appViewport clearing them on focus/scroll during the assertion.
 */
async function emulateKeyboard(page: Page, keyboardHeight: number): Promise<void> {
	await page.evaluate((kb) => {
		const root = document.documentElement;
		const apply = () => {
			root.classList.add('keyboard-open');
			root.style.setProperty('--app-keyboard-bottom', `${kb}px`);
		};
		apply();
		const observer = new MutationObserver(() => {
			if (!root.classList.contains('keyboard-open')) apply();
			if (root.style.getPropertyValue('--app-keyboard-bottom') !== `${kb}px`) apply();
		});
		observer.observe(root, { attributes: true, attributeFilter: ['class', 'style'] });
		(window as unknown as Record<string, () => void>).__stopEmulatedKeyboard = () => {
			observer.disconnect();
			root.classList.remove('keyboard-open');
			root.style.removeProperty('--app-keyboard-bottom');
		};
	}, keyboardHeight);
}

test.describe('C4: open composer fits above the keyboard at every width', () => {
	const cases = [
		{ name: 'phone portrait 393×852 (336 px keyboard)', width: 393, height: 852, keyboard: 336 },
		{
			name: 'iPhone 15 portrait 393×659 (336 px keyboard)',
			width: 393,
			height: 659,
			keyboard: 336
		},
		{ name: 'phone landscape 734×343 (190 px keyboard)', width: 734, height: 343, keyboard: 190 },
		{
			name: 'iPad Pro 11 landscape 1194×834 (400 px keyboard)',
			width: 1194,
			height: 834,
			keyboard: 400
		}
	] as const;

	for (const { name, width, height, keyboard } of cases) {
		test(name, async ({ browser }) => {
			const context = await browser.newContext({
				viewport: { width, height },
				hasTouch: true
			});
			const page = await context.newPage();
			try {
				await openEmptyApp(page);
				// Populate a few cards so the feed is real, not empty.
				for (let i = 1; i <= 4; i += 1) {
					await createNote(page, `Seed ${i}`, 'Alpha\nBeta\nGamma');
				}

				const checklistBtn = composer(page).getByRole('button', { name: 'New checklist' });
				await checklistBtn.click();

				const bar = composer(page);
				const body = bar.getByRole('textbox', { name: 'Note body' });
				await expect(body).toBeVisible();
				await expect(body).toBeFocused();

				await emulateKeyboard(page, keyboard);

				for (let row = 1; row <= 14; row += 1) {
					await page.keyboard.type(`Item ${row}`);
					if (row < 14) await page.keyboard.press('Enter');
				}

				const keyboardTop = height - keyboard;
				const done = bar.getByRole('button', { name: 'Done', exact: true });
				await expect(done).toBeVisible();

				// Wait a frame for the caret reveal rAF to settle.
				await page.waitForTimeout(80);

				const doneBox = (await done.boundingBox())!;
				expect(doneBox.y + doneBox.height).toBeLessThanOrEqual(keyboardTop + 1);

				// The last checklist row (caret row) must be visible inside the composer's
				// scroller and cleanly above the Done footer row / keyboard top.
				const lastRow = bar.locator('[data-editor-line]').last();
				const lastRowBox = (await lastRow.boundingBox())!;
				const scrollerBox = (await bar.locator('.scrollable').first().boundingBox())!;
				expect(lastRowBox.y).toBeGreaterThanOrEqual(scrollerBox.y - 2);
				expect(lastRowBox.y + lastRowBox.height).toBeLessThanOrEqual(
					Math.min(doneBox.y, keyboardTop) + 2
				);
			} finally {
				await context.close();
			}
		});
	}
});

test('C8: tapping a card while the composer is open closes the composer without opening the card', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'Existing card', 'Do not open me');

	await composerPrompt(page).click();
	const bar = composer(page);
	await bar.getByPlaceholder('Title', { exact: true }).fill('Quick thought');

	// Click directly on the card underneath while the composer is open.
	await noteCard(page, 'Existing card').click();

	await expect(composerPrompt(page)).toBeVisible();
	await expect(editor(page)).toBeHidden();
	await expect(noteCard(page, 'Quick thought')).toBeVisible();
});

test('C15: untouched Reminders composer and empty checklist hand-over leave no ghost notes', async ({
	page
}) => {
	await openEmptyApp(page, '/reminders');
	await composerPrompt(page).click();
	const bar = composer(page);
	await bar.getByRole('button', { name: 'Color' }).click();
	await page.getByRole('radio', { name: 'Set color blue' }).click();
	await bar.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(composerPrompt(page)).toBeVisible();
	await expect(page.getByRole('article')).toHaveCount(0);

	// Blank checklist handed over to the full editor and closed untouched leaves no ghost.
	await page.goto('/');
	await expect(composerPrompt(page)).toBeVisible();
	await composer(page).getByRole('button', { name: 'New checklist' }).click();
	await composer(page).getByRole('button', { name: 'Open in the editor' }).click();
	await expect(editor(page)).toBeVisible();
	await editor(page).getByRole('button', { name: 'Close note' }).click();
	await expect(editor(page)).toBeHidden();
	await expect(page.getByRole('article')).toHaveCount(0);
});

test('C16: Open in the editor preserves the caret offset and does not flash a card while open', async ({
	page
}) => {
	await openEmptyApp(page);
	await composerPrompt(page).click();
	const bar = composer(page);
	await bar.getByPlaceholder('Title', { exact: true }).fill('Hand-off');
	const body = bar.getByRole('textbox', { name: 'Note body' });
	await body.click();
	await page.keyboard.type('Hello world');
	// Move caret left 6 chars -> right after "Hello" (offset 5).
	for (let i = 0; i < 6; i += 1) await page.keyboard.press('ArrowLeft');

	await bar.getByRole('button', { name: 'Open in the editor' }).click();
	await expect(editor(page)).toBeVisible();
	// No card with that title should appear in the feed while the editor is open.
	await expect(noteCard(page, 'Hand-off')).toHaveCount(0);

	// Typing immediately inserts at the preserved offset 5 inside the editor body.
	await page.keyboard.type(' there');
	await expect(editor(page).getByRole('textbox', { name: 'Note body' })).toContainText(
		'Hello there world'
	);

	await editor(page).getByRole('button', { name: 'Close note' }).click();
	await expect(editor(page)).toBeHidden();
	await expect(noteCard(page, 'Hand-off')).toBeVisible();
	await expect(noteCard(page, 'Hand-off')).toContainText('Hello there world');
});

test('F1: composer preview pill stays unclipped and Done stays visible with previews on SE portrait and landscape with keyboard up', async ({
	browser
}) => {
	const viewports = [
		{ name: 'iPhone SE portrait', width: 375, height: 667, keyboard: 260 },
		{ name: 'iPhone SE landscape', width: 667, height: 375, keyboard: 180 }
	] as const;

	for (const vp of viewports) {
		const context = await browser.newContext({
			viewport: { width: vp.width, height: vp.height },
			hasTouch: true
		});
		const page = await context.newPage();
		try {
			await openEmptyApp(page);
			await composerPrompt(page).click();
			const bar = composer(page);
			const body = bar.getByRole('textbox', { name: 'Note body' });
			await body.click();
			await page.keyboard.type(
				[
					'https://example.com/1',
					'https://example.com/2',
					'https://example.com/3',
					'https://example.com/4',
					'https://example.com/5'
				].join('\n')
			);
			await emulateKeyboard(page, vp.keyboard);

			const keyboardTop = vp.height - vp.keyboard;
			const pill = bar.getByRole('button', { name: 'Show previews' });
			const done = bar.getByRole('button', { name: 'Done', exact: true });
			await expect(pill).toBeVisible();
			await expect(done).toBeVisible();

			// Collapsed pill must not be clipped by [data-preview-dock] (full ~24px height visible).
			const pillBox = (await pill.boundingBox())!;
			const dockBox = (await bar.locator('[data-preview-dock]').boundingBox())!;
			expect(pillBox.height).toBeGreaterThanOrEqual(20);
			const dockOverflowY = await bar
				.locator('[data-preview-dock]')
				.evaluate((el) => getComputedStyle(el).overflowY);
			expect(dockOverflowY).toBe('visible');
			expect(pillBox.y + pillBox.height).toBeLessThanOrEqual(keyboardTop + 1);
			expect(dockBox.width).toBeGreaterThan(0);

			// Expanded previews stay capped so Done stays cleanly above the keyboard.
			await pill.click();
			const panel = bar.locator('[data-preview-panel]');
			await expect(panel).toBeVisible();
			const doneBox = (await done.boundingBox())!;
			expect(doneBox.y + doneBox.height).toBeLessThanOrEqual(keyboardTop + 1);
		} finally {
			await context.close();
		}
	}
});

test('F4: composer sheet max-height accounts for the sync attention banner above the feed', async ({
	browser
}) => {
	const context = await browser.newContext({
		viewport: { width: 393, height: 852 },
		hasTouch: true
	});
	const page = await context.newPage();
	try {
		await openEmptyApp(page);
		// Force a realistic flow-height sync attention banner in the banner region above .app-canvas.
		await page.evaluate(() => {
			const region = document.querySelector<HTMLElement>('[data-sync-attention-region]')!;
			const banner = document.createElement('div');
			banner.setAttribute('data-sync-attention', 'error');
			banner.style.height = '72px';
			banner.textContent = 'Sync stopped';
			region.append(banner);
		});

		await composer(page).getByRole('button', { name: 'New checklist' }).click();
		const bar = composer(page);
		await emulateKeyboard(page, 336);

		for (let row = 1; row <= 14; row += 1) {
			await page.keyboard.type(`Banner item ${row}`);
			if (row < 14) await page.keyboard.press('Enter');
		}

		const done = bar.getByRole('button', { name: 'Done', exact: true });
		await expect(done).toBeVisible();
		const doneBox = (await done.boundingBox())!;
		expect(doneBox.y + doneBox.height).toBeLessThanOrEqual(852 - 336 + 1);
	} finally {
		await context.close();
	}
});

test('L1: 4 s of continuous typing without an 800 ms pause survives reload', async ({ page }) => {
	await openEmptyApp(page);
	await composerPrompt(page).click();
	const bar = composer(page);
	const titleBox = bar.getByPlaceholder('Title', { exact: true });
	await titleBox.click();

	// Type continuously every 250 ms for ~4 s (never pausing 800 ms), then reload immediately.
	const chunks = Array.from({ length: 16 }, (_, i) => String.fromCharCode(65 + i));
	for (const ch of chunks) {
		await page.keyboard.type(ch);
		await page.waitForTimeout(250);
	}
	await page.reload();
	await expect(composerPrompt(page)).toBeVisible();
	await expect(noteCard(page, chunks.join(''))).toBeVisible();
});
