import { expect, test, type Page } from '@playwright/test';
import {
	composer,
	composerPrompt,
	createNote,
	editor,
	noteCard,
	openEmptyApp,
	openTopbarSearch,
	quickAction
} from './app';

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

test('every button of the open bar is inside it, however narrow it is or large its text', async ({
	page
}) => {
	await openEmptyApp(page);
	for (const { width, text } of [
		{ width: 320, text: '' },
		{ width: 393, text: '22px' },
		{ width: 768, text: '' },
		{ width: 820, text: '20px' }
	]) {
		await page.setViewportSize({ width, height: 900 });
		await page.reload();
		await page.evaluate((size) => (document.documentElement.style.fontSize = size), text);
		await composerPrompt(page).click();
		const bar = (await composer(page).boundingBox())!;
		for (const button of await composer(page).locator('footer').getByRole('button').all()) {
			const box = (await button.boundingBox())!;
			expect(box.x, `${width} px`).toBeGreaterThanOrEqual(bar.x);
			expect(box.x + box.width, `${width} px`).toBeLessThanOrEqual(bar.x + bar.width);
		}
		await composer(page).getByRole('button', { name: 'Done', exact: true }).click();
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

test('a note is saved once when the bar is put away with the caret still in the text', async ({
	page
}) => {
	await openEmptyApp(page);
	await composerPrompt(page).click();
	const body = composer(page).getByRole('textbox', { name: 'Note body' });
	await body.click();
	await page.keyboard.type('Written once');
	await page.keyboard.press('Escape');
	await expect(body).toHaveCount(0);
	// Chromium blurs the body as it is removed; a save armed by that wrote a second note
	// a moment later, which the feed hid as an open draft until the next start.
	await page.waitForTimeout(1200);
	await page.reload();
	await expect(page.getByRole('main').getByText('Written once').first()).toBeVisible();
	await expect(page.getByRole('main').getByText('Written once')).toHaveCount(1);
});

test('C15: untouched Reminders composer and empty checklist hand-over leave no ghost notes', async ({
	page
}) => {
	await openEmptyApp(page, '/reminders');
	await composerPrompt(page).click();
	const bar = composer(page);
	await bar.getByRole('button', { name: 'Colour' }).click();
	await page.getByRole('radio', { name: 'Blue', exact: true }).click();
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

test('F4: open composer paints over the sync attention banner and stays clear of the keyboard', async ({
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

test('L1: 4 s of continuous typing without a pause survives reload', async ({ page }) => {
	await openEmptyApp(page);
	await composerPrompt(page).click();
	const bar = composer(page);
	const titleBox = bar.getByPlaceholder('Title', { exact: true });
	await titleBox.click();

	// Type continuously every 250 ms for ~4 s (never pausing), then reload immediately.
	const chunks = Array.from({ length: 16 }, (_, i) => String.fromCharCode(65 + i));
	for (const ch of chunks) {
		await page.keyboard.type(ch);
		await page.waitForTimeout(250);
	}
	await page.reload();
	await expect(composerPrompt(page)).toBeVisible();
	await expect(noteCard(page, chunks.join(''))).toBeVisible();
});

test.describe('composer in the top bar', () => {
	test('desktop: composer lives in header, not main, moves nothing on open, supports popups, and caps long notes inside a short viewport', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1085, height: 500 });
		await openEmptyApp(page);
		await createNote(page, 'First card', 'Stays completely still');

		const header = page.locator('header').first();
		await expect(header.locator('[data-note-composer]')).toBeVisible();
		await expect(page.locator('main [data-note-composer]')).toHaveCount(0);

		const toggleBtn = header.getByRole('button', { name: 'Toggle sidebar', exact: true });
		const searchBtn = header.getByRole('button', { name: 'Search notes', exact: true });
		const syncBtn = header.getByRole('button', { name: /^Sync settings/ });
		const settingsBtn = header.getByRole('button', { name: 'Settings', exact: true });
		const card = noteCard(page, 'First card');

		const beforeCard = (await card.boundingBox())!;
		const beforeToggle = (await toggleBtn.boundingBox())!;
		const beforeSearch = (await searchBtn.boundingBox())!;
		const beforeSync = (await syncBtn.boundingBox())!;
		const beforeSettings = (await settingsBtn.boundingBox())!;
		const closedBar = (await composer(page).boundingBox())!;
		expect(Math.round(closedBar.height)).toBe(48);

		await composerPrompt(page).click();
		const bar = composer(page);
		const title = bar.getByPlaceholder('Title', { exact: true });
		const body = bar.getByRole('textbox', { name: 'Note body' });
		await expect(title).toBeFocused();

		// Opening the bar must not move the first card or any neighbour in the row.
		expect(await card.boundingBox()).toEqual(beforeCard);
		expect(await toggleBtn.boundingBox()).toEqual(beforeToggle);
		expect(await searchBtn.boundingBox()).toEqual(beforeSearch);
		expect(await syncBtn.boundingBox()).toEqual(beforeSync);
		expect(await settingsBtn.boundingBox()).toEqual(beforeSettings);

		// Open sheet aligns horizontally with the closed bar and starts at its top edge.
		const openSheet = (await bar.boundingBox())!;
		expect(Math.abs(openSheet.x - closedBar.x)).toBeLessThanOrEqual(1);
		expect(Math.abs(openSheet.width - closedBar.width)).toBeLessThanOrEqual(1);
		expect(Math.abs(openSheet.y - closedBar.y)).toBeLessThanOrEqual(1);

		// Opening and closing an empty composer leaves the first card and row buttons stationary.
		await bar.getByRole('button', { name: 'Done', exact: true }).click();
		await expect(composerPrompt(page)).toBeVisible();
		expect(await card.boundingBox()).toEqual(beforeCard);
		expect(await toggleBtn.boundingBox()).toEqual(beforeToggle);
		expect(await searchBtn.boundingBox()).toEqual(beforeSearch);
		expect(await syncBtn.boundingBox()).toEqual(beforeSync);
		expect(await settingsBtn.boundingBox()).toEqual(beforeSettings);

		// Re-open: pressing inside the sheet and opening its popups must not close it.
		await composerPrompt(page).click();
		await title.fill('Long desktop draft');
		await bar.getByRole('button', { name: 'Colour' }).click();
		await page.getByRole('radio', { name: 'Yellow', exact: true }).click();
		await expect(title).toHaveValue('Long desktop draft');

		// 45 lines in a 1085x500 window: sheet stays inside viewport, body scrolls, Done stays visible.
		await body.click();
		const lines = Array.from({ length: 45 }, (_, i) => `L${i + 1}`).join('\n');
		await body.pressSequentially(lines);

		const done = bar.getByRole('button', { name: 'Done', exact: true });
		await expect(done).toBeVisible();
		const tallSheet = (await bar.boundingBox())!;
		const doneBox = (await done.boundingBox())!;
		expect(tallSheet.y + tallSheet.height).toBeLessThanOrEqual(500);
		expect(doneBox.y + doneBox.height).toBeLessThanOrEqual(500);
		const scrollsInside = await bar
			.locator('.scrollable')
			.first()
			.evaluate((el) => el.scrollHeight > el.clientHeight);
		expect(scrollsInside).toBe(true);

		// Starting search while writing saves the draft first so it appears as a card.
		await searchBtn.click();
		await expect(page.getByRole('searchbox', { name: 'Search notes', exact: true })).toBeFocused();
		await expect(noteCard(page, 'Long desktop draft')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(composerPrompt(page)).toBeVisible();
	});

	test('desktop: search mode toggle, in-row filters, X/Escape/blur rules, and plain field on Archive', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1280, height: 720 });
		await openEmptyApp(page);
		await createNote(page, 'Apples', 'Fruit');
		await createNote(page, 'Bolts', 'Hardware');

		const header = page.locator('header').first();
		const searchBtn = header.getByRole('button', { name: 'Search notes', exact: true });
		const syncBtn = header.getByRole('button', { name: /^Sync settings/ });
		const settingsBtn = header.getByRole('button', { name: 'Settings', exact: true });
		const beforeSync = (await syncBtn.boundingBox())!;
		const beforeSettings = (await settingsBtn.boundingBox())!;
		const frame = (element: Element) => {
			const style = getComputedStyle(element);
			return [
				style.borderRadius,
				style.borderWidth,
				style.borderColor,
				style.backgroundColor,
				style.boxShadow
			];
		};
		const barBox = (await composer(page).boundingBox())!;
		const barFrame = await header.locator('[data-note-composer] > div').evaluate(frame);
		const promptX = (await composer(page).getByRole('button').first().boundingBox())!.x;
		const firstBtnBox = (await composer(page)
			.getByRole('button', { name: 'New checklist' })
			.boundingBox())!;
		const secondBtnBox = (await composer(page)
			.getByRole('button', { name: 'New drawing' })
			.boundingBox())!;
		const lastIconBox = (await composer(page)
			.getByRole('button', { name: 'New photo note' })
			.locator('svg')
			.boundingBox())!;
		const searchBtnBox = (await searchBtn.boundingBox())!;

		// Click Search -> field focused, composer and Search button hidden, sync & settings stationary.
		const field = await openTopbarSearch(page);
		// The bar turns into the field in place: the same box and the same frame, and the
		// close button stands exactly where the Search button was.
		expect(await header.getByRole('search').boundingBox()).toEqual(barBox);
		expect(await header.getByRole('search').evaluate(frame)).toEqual(barFrame);
		// It keeps the bar's order too: the words start where the bar's did, Label and Filters
		// stand where the first two buttons were, and the magnifier stands where the last was.
		expect((await field.boundingBox())!.x).toBe(promptX);
		expect(
			await header
				.getByRole('search')
				.getByRole('button', { name: 'Label', exact: true })
				.boundingBox()
		).toEqual(firstBtnBox);
		expect(
			await header
				.getByRole('search')
				.getByRole('button', { name: 'Filters', exact: true })
				.boundingBox()
		).toEqual(secondBtnBox);
		const magnifier = header.getByRole('search').locator('[data-search-mark] svg');
		expect(await magnifier.boundingBox()).toEqual(lastIconBox);
		// A press on the magnifier leaves the empty search open, with the cursor in the field.
		await magnifier.click();
		await expect(field).toBeFocused();
		expect(
			await header.getByRole('button', { name: 'Close search', exact: true }).boundingBox()
		).toEqual(searchBtnBox);
		await expect(header.locator('[data-note-composer]')).toHaveCount(0);
		await expect(searchBtn).toHaveCount(0);
		await expect(
			header.getByRole('button', { name: 'Search notes, labels and actions' })
		).toHaveCount(0);
		expect(await syncBtn.boundingBox()).toEqual(beforeSync);
		expect(await settingsBtn.boundingBox()).toEqual(beforeSettings);

		// Type -> results & in-row filters; pick a filter in the Filters panel -> panel stays open, stays in search mode.
		await field.fill('Fruit');
		await expect(noteCard(page, 'Apples')).toBeVisible();
		await expect(noteCard(page, 'Bolts')).toBeHidden();
		await header.getByRole('search').getByRole('button', { name: 'Filters', exact: true }).click();
		const filtersPanel = page.getByRole('menu', { name: 'Filters' });
		const yellowSwatch = filtersPanel.getByRole('menuitemcheckbox', {
			name: 'Yellow',
			exact: true
		});
		await yellowSwatch.click();
		await expect(filtersPanel).toBeVisible();
		await expect(yellowSwatch).toHaveAttribute('aria-checked', 'true');
		await expect(yellowSwatch).toHaveAttribute('data-state', 'checked');
		await page.keyboard.press('Escape');
		await expect(filtersPanel).toHaveCount(0);
		const activeFilters = header
			.getByRole('search')
			.getByRole('button', { name: 'Filters: 1 on', exact: true });
		await expect(activeFilters).toBeVisible();
		await expect(activeFilters).toHaveAttribute('data-set', '');
		await expect(field).toBeVisible();

		// Click X (Close search) -> clears query, returns note bar, focuses Search button.
		await header.getByRole('button', { name: 'Close search', exact: true }).click();
		await expect(header.getByRole('search')).toHaveCount(0);
		await expect(composerPrompt(page)).toBeVisible();
		await expect(searchBtn).toBeFocused();
		await expect(noteCard(page, 'Bolts')).toBeVisible();

		// The pointer that pressed the close button now rests on the Search button. No
		// tooltip opens there either, so a note started from the keyboard closes on the
		// first Escape.
		await page.waitForTimeout(900);
		await expect(page.getByRole('tooltip')).toHaveCount(0);
		await page.keyboard.press('Control+/');
		await expect(header.locator('[data-note-composer][data-open]')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(composerPrompt(page)).toBeVisible();

		// Escape does the same.
		const field2 = await openTopbarSearch(page);
		await field2.fill('Hardware');
		await expect(noteCard(page, 'Bolts')).toBeVisible();
		// The pointer that pressed Search now rests on the close button. Nothing may open
		// there that takes the key: one Escape closes, however long the pointer has rested.
		await header.getByRole('button', { name: 'Close search', exact: true }).hover();
		await page.waitForTimeout(900);
		await expect(page.getByRole('tooltip')).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(header.getByRole('search')).toHaveCount(0);
		await expect(composerPrompt(page)).toBeVisible();
		await expect(searchBtn).toBeFocused();

		// Blur with empty query -> leaves search mode without moving focus to Search button.
		await openTopbarSearch(page);
		await page.getByRole('button', { name: 'Archive', exact: true }).focus();
		await expect(header.getByRole('search')).toHaveCount(0);
		await expect(composerPrompt(page)).toBeVisible();
		await expect(page.getByRole('button', { name: 'Archive', exact: true })).toBeFocused();

		// Navigating to a view without a composer shows the plain search field without a palette button.
		await page.getByRole('button', { name: 'Archive', exact: true }).click();
		await expect(page).toHaveURL(/\/archive$/);
		await expect(header.locator('[data-note-composer]')).toHaveCount(0);
		await expect(
			header.getByRole('search').getByRole('searchbox', { name: 'Search notes' })
		).toBeVisible();
		await expect(
			header.getByRole('search').getByRole('button', { name: 'Search notes, labels and actions' })
		).toHaveCount(0);
	});

	test('desktop & 768px tablet: single Filters panel, toggle-to-clear, multi-filter visit, scope/Archive/Label, keyboard/blur, bounds/scroll, and light/dark', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1280, height: 720 });
		await openEmptyApp(page);
		await createNote(page, 'Green note', '[ ] Mint tea');
		await createNote(page, 'Plain note', 'Water');
		await createNote(page, 'Archived green', 'Old mint');

		// Colour Green note and Archived green as Green; label Green note as Tea; give Green note a reminder; archive Archived green.
		for (const title of ['Green note', 'Archived green']) {
			await noteCard(page, title).getByRole('button', { name: 'Note actions' }).click();
			await page
				.getByRole('menu', { name: 'Note actions' })
				.getByRole('menuitemradio', { name: 'Green', exact: true })
				.click();
			await page.keyboard.press('Escape');
		}
		await quickAction(noteCard(page, 'Green note'), 'Add label…');
		const labelsDialog = page.getByRole('dialog').filter({ hasText: 'Labels' });
		await labelsDialog.getByPlaceholder('Search or create a label…').fill('Tea');
		await labelsDialog.getByRole('button', { name: 'Create label' }).click();
		await labelsDialog.getByRole('button', { name: 'Done' }).click();
		await quickAction(noteCard(page, 'Green note'), 'Remind me…');
		await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
		await quickAction(noteCard(page, 'Archived green'), 'Archive');
		await expect(noteCard(page, 'Archived green')).toBeHidden();

		const header = page.locator('header').first();
		const searchBox = header.getByRole('search');
		const searchBtn = header.getByRole('button', { name: 'Search notes', exact: true });

		// Edge case 1: Empty search -> Filters -> Green: narrows feed, panel stays open, Green chosen,
		// Filters button is accent "Filters: 1 on", Clear appears in heading with zero row movement;
		// pressing Green again clears it, restores every note, removes Clear, and keeps rows stationary.
		const field = await openTopbarSearch(page);
		const mutedColor = await searchBox
			.getByRole('button', { name: 'Filters', exact: true })
			.evaluate((el) => getComputedStyle(el).color);
		await searchBox.getByRole('button', { name: 'Filters', exact: true }).click();
		const panel = page.getByRole('menu', { name: 'Filters' });
		const waitForPopover = async () => {
			await expect(panel).toBeVisible();
			await expect
				.poll(() =>
					panel.evaluate((el) => Boolean(el.parentElement?.style.getPropertyValue('--y')))
				)
				.toBe(true);
			await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
		};
		await waitForPopover();
		await expect(panel.getByRole('menuitem', { name: 'Clear filters', exact: true })).toHaveCount(
			0
		);

		const typeGroup = panel.getByRole('group', { name: 'Type' });
		const typeBoxBefore = (await typeGroup.boundingBox())!;
		const greenSwatch = panel.getByRole('menuitemcheckbox', { name: 'Green', exact: true });
		await greenSwatch.click();

		await expect(panel).toBeVisible();
		await expect(greenSwatch).toHaveAttribute('aria-checked', 'true');
		await expect(greenSwatch).toHaveAttribute('data-state', 'checked');
		await expect(noteCard(page, 'Green note')).toBeVisible();
		await expect(noteCard(page, 'Plain note')).toBeHidden();
		const activeFilters1 = searchBox.getByRole('button', { name: 'Filters: 1 on', exact: true });
		await expect(activeFilters1).toHaveAttribute('data-set', '');
		await expect(activeFilters1).not.toHaveCSS('color', mutedColor);
		await expect(field).toBeVisible();
		await expect(field).toHaveValue('');
		const clearItem = panel.getByRole('menuitem', { name: 'Clear filters', exact: true });
		await expect(clearItem).toBeVisible();
		await expect(clearItem).toHaveText('Clear');
		// Heading height stays identical with Clear shown: Type row has not moved.
		expect(await typeGroup.boundingBox()).toEqual(typeBoxBefore);

		// Left edges (heading, first swatch, row names) and right edges (Clear, last swatch, segments, switch) align.
		const edges = await panel.evaluate((el) => {
			const rect = (node: Element | null) => node!.getBoundingClientRect();
			const firstSwatch = el.querySelector('[aria-label="Default"]');
			const lastSwatch = el.querySelector('[aria-label="Grey"]');
			const clear = el.querySelector('[aria-label="Clear filters"]');
			const typeSeg = el.querySelector('[role="group"][aria-labelledby]');
			const reminderSwitch = [...el.querySelectorAll('[role="menuitemcheckbox"]')].find((n) =>
				/Has a reminder/.test(n.textContent ?? '')
			);
			const reminderTrack = reminderSwitch?.lastElementChild ?? null;
			return {
				firstSwatchLeft: rect(firstSwatch).left,
				reminderLeft: rect(reminderSwitch?.firstElementChild ?? null).left,
				lastSwatchRight: rect(lastSwatch).right,
				clearRight: rect(clear).right,
				typeRight: rect(typeSeg).right,
				switchRight: rect(reminderTrack).right
			};
		});
		expect(Math.abs(edges.firstSwatchLeft - edges.reminderLeft)).toBeLessThanOrEqual(1);
		expect(Math.abs(edges.lastSwatchRight - edges.clearRight)).toBeLessThanOrEqual(1);
		expect(Math.abs(edges.lastSwatchRight - edges.typeRight)).toBeLessThanOrEqual(1);
		expect(Math.abs(edges.lastSwatchRight - edges.switchRight)).toBeLessThanOrEqual(1);

		// Press Green again: cleared, every note back, button back to Filters, Clear gone, row still stationary.
		await greenSwatch.click();
		await expect(panel).toBeVisible();
		await expect(greenSwatch).toHaveAttribute('aria-checked', 'false');
		await expect(greenSwatch).toHaveAttribute('data-state', 'unchecked');
		await expect(noteCard(page, 'Plain note')).toBeVisible();
		await expect(searchBox.getByRole('button', { name: 'Filters', exact: true })).toBeVisible();
		await expect(clearItem).toHaveCount(0);
		expect(await typeGroup.boundingBox()).toEqual(typeBoxBefore);

		// Edge case 2: One visit: Type -> Checklist, Edited -> Week, Has a reminder on -> Filters: 3 on.
		const checklistSeg = panel.getByRole('menuitemcheckbox', { name: 'Checklist', exact: true });
		const weekSeg = panel.getByRole('menuitemcheckbox', { name: 'Past week', exact: true });
		const reminderSwitch = panel.getByRole('menuitemcheckbox', {
			name: 'Has a reminder',
			exact: true
		});
		await checklistSeg.click();
		await expect(panel).toBeVisible();
		await expect(checklistSeg).toHaveAttribute('data-state', 'checked');
		await expect(
			searchBox.getByRole('button', { name: 'Filters: 1 on', exact: true })
		).toBeVisible();
		await expect(noteCard(page, 'Green note')).toBeVisible();
		await expect(noteCard(page, 'Plain note')).toBeHidden();

		await expect(weekSeg).toHaveText('Week');
		await weekSeg.click();
		await expect(panel).toBeVisible();
		await expect(weekSeg).toHaveAttribute('data-state', 'checked');
		await expect(
			searchBox.getByRole('button', { name: 'Filters: 2 on', exact: true })
		).toBeVisible();

		await reminderSwitch.click();
		await expect(panel).toBeVisible();
		await expect(reminderSwitch).toHaveAttribute('data-state', 'checked');
		await expect(
			searchBox.getByRole('button', { name: 'Filters: 3 on', exact: true })
		).toBeVisible();
		await expect(noteCard(page, 'Green note')).toBeVisible();

		// Blur with filter on and no text -> search stays; Close search clears filter and restores note bar.
		await page.keyboard.press('Escape');
		await expect(panel).toHaveCount(0);
		await page.locator('main').click({ position: { x: 10, y: 10 } });
		await expect(searchBox).toBeVisible();
		await expect(noteCard(page, 'Plain note')).toBeHidden();
		await header.getByRole('button', { name: 'Close search', exact: true }).click();
		await expect(searchBox).toHaveCount(0);
		await expect(composerPrompt(page)).toBeVisible();
		await expect(searchBtn).toBeFocused();
		await expect(noteCard(page, 'Plain note')).toBeVisible();

		// Edge case 4: Clear with a Label filter also on clears everything, keeps panel open, removes Clear,
		// and keyboard navigation continues cleanly after the highlighted item leaves.
		// By key: a click this soon, where Close search was pressed, counts as a double click.
		await searchBtn.press('Enter');
		await expect(field).toBeFocused();
		await searchBox.getByRole('button', { name: 'Label', exact: true }).click();
		await page.getByRole('menuitemradio', { name: 'Tea', exact: true }).click();
		await expect(searchBox.getByRole('button', { name: 'Label: Tea', exact: true })).toBeVisible();
		await expect(noteCard(page, 'Plain note')).toBeHidden();

		const filtersBtn = searchBox.getByRole('button', { name: 'Filters', exact: true });
		await filtersBtn.focus();
		await page.keyboard.press('ArrowDown');
		await expect(panel).toBeVisible();
		await expect(clearItem).toHaveAttribute('data-highlighted', '');
		await page.keyboard.press('Enter');
		await expect(panel).toBeVisible();
		await expect(clearItem).toHaveCount(0);
		await expect(searchBox.getByRole('button', { name: 'Label', exact: true })).toBeVisible();
		await expect(noteCard(page, 'Plain note')).toBeVisible();
		// Keyboard still works in the panel after Clear left.
		await page.keyboard.press('ArrowDown');
		await expect(
			panel.getByRole('menuitemcheckbox', { name: 'Default', exact: true })
		).toHaveAttribute('data-highlighted', '');
		await page.keyboard.press('Escape');
		await expect(panel).toHaveCount(0);

		// Edge cases 6 & 7: Pressing anywhere inside the panel with empty search does not close search;
		// keyboard opens with Enter/Space/ArrowDown, arrows reach swatches/segments/switches, Enter/Space chooses,
		// Escape closes panel, Escape again closes search.
		await searchBox.getByRole('button', { name: 'Label', exact: true }).click();
		await expect(page.getByRole('menu', { name: 'Filter by label' })).toBeVisible();
		await expect(searchBox).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('menu', { name: 'Filter by label' })).toHaveCount(0);
		await expect(searchBox).toBeVisible();

		await filtersBtn.click();
		await expect(panel).toBeVisible();
		await panel.getByText('Filters', { exact: true }).click();
		await expect(searchBox).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(panel).toHaveCount(0);
		await expect(filtersBtn).toBeFocused();

		await page.keyboard.press('Enter');
		await expect(panel).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(panel).toHaveCount(0);
		await page.keyboard.press('Space');
		await expect(panel).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(panel).toHaveCount(0);
		await page.keyboard.press('ArrowDown');
		await expect(panel).toBeVisible();
		await expect(panel).toBeFocused();
		await expect(
			panel.getByRole('menuitemcheckbox', { name: 'Default', exact: true })
		).toHaveAttribute('data-highlighted', '');
		// Arrow across all 12 swatches to Type -> Checklist, then Space chooses it.
		for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowDown');
		await expect(checklistSeg).toHaveAttribute('data-highlighted', '');
		await page.keyboard.press('Space');
		await expect(checklistSeg).toHaveAttribute('aria-checked', 'true');
		await page.keyboard.press('Space');
		await expect(checklistSeg).toHaveAttribute('aria-checked', 'false');
		await page.keyboard.press('Escape');
		await expect(panel).toHaveCount(0);
		await expect(searchBox).toBeVisible();
		await expect(filtersBtn).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(searchBox).toHaveCount(0);
		await expect(composerPrompt(page)).toBeVisible();
		await expect(searchBtn).toBeFocused();

		// Edge case 3: a filter finds archived notes too, with nothing to choose where to look.
		await openTopbarSearch(page);
		await filtersBtn.click();
		await expect(panel.getByRole('group', { name: 'Search in' })).toHaveCount(0);
		await greenSwatch.click();
		await expect(noteCard(page, 'Archived green')).toBeVisible();
		await expect(panel).toBeVisible();
		await expect(
			searchBox.getByRole('button', { name: 'Filters: 1 on', exact: true })
		).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(panel).toHaveCount(0);

		// Clear search drops the filter, and the notes come back.
		const clearSearch = searchBox.getByRole('button', { name: 'Clear search', exact: true });
		await clearSearch.click();
		await expect(clearSearch).toHaveCount(0);
		await expect(searchBox.getByRole('button', { name: 'Filters', exact: true })).toBeVisible();
		await expect(noteCard(page, 'Archived green')).toBeHidden();
		await expect(noteCard(page, 'Plain note')).toBeVisible();
		await page.getByRole('button', { name: 'Archive', exact: true }).click();
		await expect(page).toHaveURL(/\/archive$/);

		// Archive plain field: nothing on shows Label, Filters, magnifier (no palette button); typing replaces magnifier with Clear search ✕ with zero layout shift.
		const archiveField = searchBox.getByRole('searchbox', { name: 'Search notes', exact: true });
		const archiveLabel = searchBox.getByRole('button', { name: 'Label', exact: true });
		const archiveFilters = searchBox.getByRole('button', { name: 'Filters', exact: true });
		const archiveMark = searchBox.locator('[data-search-mark]');
		await expect(
			searchBox.getByRole('button', { name: 'Search notes, labels and actions' })
		).toHaveCount(0);
		const labelBoxBefore = (await archiveLabel.boundingBox())!;
		const filtersBoxBefore = (await archiveFilters.boundingBox())!;
		const markBoxBefore = (await archiveMark.boundingBox())!;
		await archiveField.fill('mint');
		await expect(clearSearch).toBeVisible();
		expect(await archiveLabel.boundingBox()).toEqual(labelBoxBefore);
		expect(await archiveFilters.boundingBox()).toEqual(filtersBoxBefore);
		expect(await clearSearch.boundingBox()).toEqual(markBoxBefore);
		await clearSearch.click();
		await expect(clearSearch).toHaveCount(0);
		await expect(archiveField).toHaveValue('');
		await expect(archiveField).toBeFocused();
		expect(await archiveMark.boundingBox()).toEqual(markBoxBefore);

		// A label's view leaves for Notes from the sidebar.
		await page
			.getByRole('region', { name: 'Labels' })
			.getByRole('button', { name: 'Tea', exact: true })
			.click();
		await expect(page).toHaveURL(/\/label\//);

		// Edge case 8: 768px (iPad mini portrait, sidebar open) — no overflow, nothing wraps, panel inside window.
		await page.getByRole('button', { name: 'Notes', exact: true }).click();
		await expect(page).toHaveURL(/\/$/);
		await page.setViewportSize({ width: 768, height: 1024 });
		const field768 = await openTopbarSearch(page);
		const rootRem = await page.evaluate(() =>
			parseFloat(getComputedStyle(document.documentElement).fontSize)
		);
		const headerBox = (await header.boundingBox())!;
		const rowBox = (await searchBox.boundingBox())!;
		const inputBox = (await field768.boundingBox())!;
		const overflows = await searchBox.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
		expect(overflows).toBe(false);
		expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(headerBox.x + headerBox.width + 1);
		expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(768);
		expect(inputBox.width).toBeGreaterThanOrEqual(6 * rootRem - 4);
		const childRects = await searchBox.evaluate((el) =>
			[...el.querySelectorAll('input, button, [data-search-mark]')].map((child) => {
				const r = child.getBoundingClientRect();
				return { top: r.top, bottom: r.bottom, right: r.right };
			})
		);
		for (const rect of childRects) {
			expect(rect.top).toBeGreaterThanOrEqual(rowBox.y - 1);
			expect(rect.bottom).toBeLessThanOrEqual(rowBox.y + rowBox.height + 1);
			expect(rect.right).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1);
		}
		await searchBox.getByRole('button', { name: 'Filters', exact: true }).click();
		await waitForPopover();
		const panelBox768 = (await panel.boundingBox())!;
		expect(panelBox768.x).toBeGreaterThanOrEqual(0);
		expect(panelBox768.y).toBeGreaterThanOrEqual(0);
		expect(panelBox768.x + panelBox768.width).toBeLessThanOrEqual(768);
		expect(panelBox768.y + panelBox768.height).toBeLessThanOrEqual(1024);
		await page.keyboard.press('Escape');

		// Short window (1085x500): panel stays inside the window and last row is reachable.
		// Pressing the last row, a switch, keeps the panel open.
		const lastRow = panel.getByRole('menuitemcheckbox', { name: 'Has a reminder', exact: true });
		await page.setViewportSize({ width: 1085, height: 500 });
		await searchBox.getByRole('button', { name: 'Filters', exact: true }).click();
		await waitForPopover();
		const panelBox500 = (await panel.boundingBox())!;
		expect(panelBox500.x).toBeGreaterThanOrEqual(0);
		expect(panelBox500.y).toBeGreaterThanOrEqual(0);
		expect(panelBox500.x + panelBox500.width).toBeLessThanOrEqual(1085);
		expect(panelBox500.y + panelBox500.height).toBeLessThanOrEqual(500);
		await lastRow.scrollIntoViewIfNeeded();
		await lastRow.click();
		await expect(lastRow).toHaveAttribute('aria-checked', 'true');
		await lastRow.click();
		await expect(lastRow).toHaveAttribute('aria-checked', 'false');
		await expect(panel).toBeVisible();
		await page.keyboard.press('Escape');

		// Very short window (1085x220): panel caps to available height, scrolls inside itself, and reaches the last row.
		await page.setViewportSize({ width: 1085, height: 220 });
		await searchBox.getByRole('button', { name: 'Filters', exact: true }).click();
		await waitForPopover();
		const panelBox220 = (await panel.boundingBox())!;
		expect(panelBox220.y + panelBox220.height).toBeLessThanOrEqual(220);
		const scrollStats = await panel.evaluate((el) => ({
			scrollHeight: el.scrollHeight,
			clientHeight: el.clientHeight,
			overflowY: getComputedStyle(el).overflowY
		}));
		expect(scrollStats.overflowY).toBe('auto');
		expect(scrollStats.scrollHeight).toBeGreaterThan(scrollStats.clientHeight);
		await lastRow.scrollIntoViewIfNeeded();
		await lastRow.click();
		await expect(lastRow).toHaveAttribute('aria-checked', 'true');
		await lastRow.click();
		await expect(lastRow).toHaveAttribute('aria-checked', 'false');
		await expect(panel).toBeVisible();
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');

		// Edge case 9: Light and dark theme surface tokens update cleanly on the panel.
		await page.setViewportSize({ width: 1280, height: 720 });
		await openTopbarSearch(page);
		await searchBox.getByRole('button', { name: 'Filters', exact: true }).click();
		const lightBg = await panel.evaluate((el) => getComputedStyle(el).backgroundColor);
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');
		await header.getByRole('button', { name: 'Settings', exact: true }).click();
		await page.getByRole('menuitemradio', { name: 'Dark', exact: true }).click();
		await page.keyboard.press('Escape');
		await openTopbarSearch(page);
		await searchBox.getByRole('button', { name: 'Filters', exact: true }).click();
		const darkBg = await panel.evaluate((el) => getComputedStyle(el).backgroundColor);
		expect(darkBg).not.toBe(lightBg);
	});

	test('phone: bar beside sync in header, title absent on Notes and present on Archive, card stationary, long note capped, and 320px fits cleanly', async ({
		browser
	}) => {
		const context = await browser.newContext({
			viewport: { width: 390, height: 664 },
			hasTouch: true
		});
		const page = await context.newPage();
		try {
			await openEmptyApp(page);
			await createNote(page, 'Phone card', 'Line one\nLine two');

			const header = page.locator('header').first();
			const bar = composer(page);
			const syncBtn = header.getByRole('button', { name: /^Sync settings/ });
			const moreBtn = header.getByRole('button', { name: 'More', exact: true });
			const card = noteCard(page, 'Phone card');

			await expect(header.locator('[data-note-composer]')).toBeVisible();
			await expect(page.locator('main [data-note-composer]')).toHaveCount(0);
			await expect(header.locator('[data-view-title]')).toHaveCount(0);

			const barBox = (await bar.boundingBox())!;
			const syncBox = (await syncBtn.boundingBox())!;
			const moreBox = (await moreBtn.boundingBox())!;
			expect(Math.round(barBox.height)).toBe(44);
			// The bar starts and the open sheet spans where the cards do.
			const feedBox = (await page.locator('main').boundingBox())!;
			const cardLeft = (await card.boundingBox())!.x;
			expect(barBox.x).toBe(cardLeft);
			expect(barBox.x + barBox.width).toBeLessThanOrEqual(syncBox.x);
			expect(syncBox.x + syncBox.width).toBeLessThanOrEqual(moreBox.x);

			// Opening the composer leaves the first card stationary and spans the row over sync/More.
			const beforeCard = (await card.boundingBox())!;
			await composerPrompt(page).click();
			const openBox = (await bar.boundingBox())!;
			expect(await card.boundingBox()).toEqual(beforeCard);
			expect(openBox.x).toBe(barBox.x);
			expect(openBox.x + openBox.width).toBe(feedBox.x + feedBox.width - cardLeft);
			expect(openBox.x + openBox.width).toBeGreaterThan(syncBox.x);

			// 45 lines on 390x664 phone: sheet stays above the phone tab bar and scrolls inside.
			const body = bar.getByRole('textbox', { name: 'Note body' });
			await body.click();
			const lines = Array.from({ length: 45 }, (_, i) => `P${i + 1}`).join('\n');
			await body.pressSequentially(lines);

			const tabsBox = (await page.locator('[data-phone-tabs]').boundingBox())!;
			const tallSheet = (await bar.boundingBox())!;
			const done = bar.getByRole('button', { name: 'Done', exact: true });
			const doneBox = (await done.boundingBox())!;
			expect(tallSheet.y + tallSheet.height).toBeLessThanOrEqual(tabsBox.y);
			expect(doneBox.y + doneBox.height).toBeLessThanOrEqual(tabsBox.y);
			const scrollsInside = await bar
				.locator('.scrollable')
				.first()
				.evaluate((el) => el.scrollHeight > el.clientHeight);
			expect(scrollsInside).toBe(true);

			await done.click();
			await expect(composerPrompt(page)).toBeVisible();

			// Archive on a phone still shows its title and no composer.
			const tabs = page.getByRole('navigation', { name: 'Main' });
			await tabs.getByRole('button', { name: 'Labels' }).click();
			await page
				.getByRole('navigation', { name: 'Archive and Trash' })
				.getByRole('button', { name: 'Archive' })
				.click();
			await expect(header.locator('[data-view-title]')).toHaveText('Archive');
			await expect(header.locator('[data-note-composer]')).toHaveCount(0);

			// 320px (iPhone SE): nothing overflows or wraps in the top row.
			await tabs.getByRole('button', { name: 'Notes' }).click();
			await page.setViewportSize({ width: 320, height: 568 });
			await expect(composerPrompt(page)).toBeVisible();
			const seMetrics = await header.evaluate((el) => {
				const h = el.getBoundingClientRect();
				const buttons = [...el.querySelectorAll('button')].map((b) => b.getBoundingClientRect());
				return {
					overflow: el.scrollWidth > el.clientWidth,
					maxRight: Math.max(...buttons.map((b) => b.right)),
					headerRight: h.right,
					headerHeight: h.height
				};
			});
			expect(seMetrics.overflow).toBe(false);
			expect(seMetrics.maxRight).toBeLessThanOrEqual(seMetrics.headerRight + 1);
			expect(Math.round(seMetrics.headerHeight)).toBe(56);
		} finally {
			await context.close();
		}
	});
});
