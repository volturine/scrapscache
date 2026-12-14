import { expect, test, type Locator, type Page } from '@playwright/test';
import { composer, composerPrompt, createNote, editor, noteCard, openEmptyApp } from './app';

test('the text size scales the app, and it and code wrapping stay after a reload', async ({
	page
}) => {
	await openEmptyApp(page);
	const rootSize = () =>
		page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
	await expect.poll(rootSize).toBe(16);

	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Text and code' }).click();
	const dialog = page.getByRole('dialog', { name: 'Text and code' });
	const slider = dialog.getByRole('slider', { name: 'App text' });
	await slider.focus();
	for (let step = 0; step < 4; step++) await page.keyboard.press('ArrowRight');
	await expect(slider).toHaveAttribute('aria-valuenow', '18');
	await dialog.getByText('Wrap long lines').click();

	// 18 px body text is 18/14 of the default, so the 16 px root grows with it.
	await expect.poll(rootSize).toBeCloseTo((16 * 18) / 14, 3);
	await expect(page.locator('html')).toHaveAttribute('data-code-wrap', '');

	await page.reload();
	await expect.poll(rootSize).toBeCloseTo((16 * 18) / 14, 3);
	await expect(page.locator('html')).toHaveAttribute('data-code-wrap', '');
});

test('a size slider rings its thumb for the keyboard, not after a press', async ({ page }) => {
	await openEmptyApp(page);
	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Text and code' }).click();
	const dialog = page.getByRole('dialog', { name: 'Text and code' });
	const thumb = dialog.getByRole('slider', { name: 'App text' });
	const ring = () => thumb.evaluate((element) => getComputedStyle(element).boxShadow);

	await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(thumb).toBeFocused();
	await expect.poll(ring).toContain('0px 0px 0px 3px');

	const track = await dialog
		.locator('[data-scope=slider][data-part=control]')
		.first()
		.boundingBox();
	await page.mouse.click(track!.x + track!.width * 0.8, track!.y + track!.height / 2);
	await expect(thumb).toBeFocused();
	await expect.poll(ring).not.toContain('0px 0px 0px 3px');
});

test('note titles keep their own size while the app text moves', async ({ page }) => {
	await openEmptyApp(page);
	await createNote(page, 'Groceries list');
	const fontSize = (locator: ReturnType<typeof page.locator>) =>
		locator.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
	// Not by role: the open dialog hides the page behind it from the accessibility tree.
	const cardTitle = page.locator('article h3', { hasText: /^Groceries list$/ });
	await expect.poll(() => fontSize(cardTitle)).toBe(15);

	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Text and code' }).click();
	const dialog = page.getByRole('dialog', { name: 'Text and code' });
	const text = dialog.getByRole('slider', { name: 'App text' });
	await text.focus();
	for (let step = 0; step < 4; step++) await page.keyboard.press('ArrowLeft');
	await expect(text).toHaveAttribute('aria-valuenow', '10');
	await expect.poll(() => fontSize(cardTitle)).toBe(15);

	const titles = dialog.getByRole('slider', { name: 'Note titles' });
	await titles.focus();
	for (let step = 0; step < 3; step++) await page.keyboard.press('ArrowRight');
	await expect(titles).toHaveAttribute('aria-valuenow', '18');
	await expect.poll(() => fontSize(cardTitle)).toBe(18);
	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(dialog).toBeHidden();

	// An open note's title keeps its 20:15 share over the card's.
	await noteCard(page, 'Groceries list').click();
	await expect
		.poll(() => fontSize(editor(page).getByPlaceholder('Title', { exact: true })))
		.toBe(24);
});

async function openTextSettings(page: Page) {
	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Text and code' }).click();
	return page.getByRole('dialog', { name: 'Text and code' });
}

async function pasteNote(page: Page, title: string, source: string) {
	await composerPrompt(page).click();
	const bar = composer(page);
	const titleBox = bar.getByPlaceholder('Title', { exact: true });
	await expect(titleBox).toBeFocused();
	await titleBox.fill(title);
	await titleBox.press('Enter');
	const body = bar.locator('[data-body-editor]');
	await expect(body).toBeFocused();
	await body.evaluate((element, text) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', text);
		element.dispatchEvent(
			new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData })
		);
	}, source);
	await bar.getByRole('button', { name: 'Done' }).click();
	await expect(body).toBeHidden();
	await expect(noteCard(page, title)).toBeVisible();
}

test('Markdown syntax colours follow each pick, survive a reload, and keep checked rows dimmed', async ({
	page
}) => {
	await openEmptyApp(page);
	await pasteNote(
		page,
		'Syntax',
		'## Heading\n**bold** _em_ ~~strike~~ `inline`\n[x] **checked** `code`'
	);

	const css = (
		scope: Locator,
		selector: string,
		prop: 'color' | 'fontWeight' | 'fontStyle' | 'textDecorationLine',
		which: 'first' | 'last' = 'first'
	) =>
		scope
			.locator(selector)
			[which]()
			.evaluate((el, p) => getComputedStyle(el)[p], prop);

	const card = noteCard(page, 'Syntax');
	const plain = await card
		.locator('.markdown-token-heading-2')
		.evaluate((el) => getComputedStyle(el.parentElement!).color);
	const defaultHeading = await css(card, '.markdown-token-heading-2', 'color');
	const defaultEmphasis = await css(card, '.markdown-token-strong', 'color');
	const defaultMuted = await css(card, '.markdown-token-strong', 'color', 'last');
	expect(defaultHeading).not.toBe(plain);
	expect(defaultEmphasis).not.toBe(plain);
	expect(defaultMuted).not.toBe(defaultEmphasis);
	expect(await css(card, '.markdown-token-code', 'color', 'last')).toBe(defaultMuted);

	// 1. Pick Green for Headings: heading and its mark change together on card and editor; bold stays.
	let dialog = await openTextSettings(page);
	const headingsGroup = dialog.getByRole('radiogroup', { name: 'Headings' });
	await headingsGroup.getByTitle('Green').click();
	await expect(headingsGroup.getByRole('radio', { name: 'Green' })).toBeChecked();
	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(dialog).toBeHidden();

	const greenHeading = await css(card, '.markdown-token-heading-2', 'color');
	expect(greenHeading).not.toBe(defaultHeading);
	expect(greenHeading).not.toBe(plain);
	expect(await css(card, '.markdown-token-marker-heading', 'color')).toBe(greenHeading);
	expect(await css(card, '.markdown-token-strong', 'color')).toBe(defaultEmphasis);
	expect(await css(card, '.markdown-token-strong', 'color', 'last')).toBe(defaultMuted);
	expect(await css(card, '.markdown-token-code', 'color', 'last')).toBe(defaultMuted);

	await card.click();
	const body = editor(page).locator('[data-body-editor]');
	await expect(body).toBeVisible();
	expect(await css(body, '.markdown-token-heading-2', 'color')).toBe(greenHeading);
	expect(await css(body, '.markdown-token-marker-heading', 'color')).toBe(greenHeading);
	expect(await css(body, '.markdown-token-strong', 'color')).toBe(defaultEmphasis);
	expect(await css(body, '.markdown-token-strong', 'color', 'last')).toBe(defaultMuted);
	expect(await css(body, '.markdown-token-code', 'color', 'last')).toBe(defaultMuted);

	// Choice survives a reload (the open editor stays open across the reload).
	await page.reload();
	const reloadedBody = editor(page).locator('[data-body-editor]');
	await expect(reloadedBody).toBeVisible();
	expect(await css(reloadedBody, '.markdown-token-heading-2', 'color')).toBe(greenHeading);
	expect(await css(reloadedBody, '.markdown-token-marker-heading', 'color')).toBe(greenHeading);
	await editor(page).getByRole('button', { name: 'Close note' }).click();
	await expect(reloadedBody).toBeHidden();
	const reloadedCard = noteCard(page, 'Syntax');
	await expect(reloadedCard).toBeVisible();
	expect(await css(reloadedCard, '.markdown-token-heading-2', 'color')).toBe(greenHeading);
	expect(await css(reloadedCard, '.markdown-token-marker-heading', 'color')).toBe(greenHeading);

	// 2. Pick None for Bold, italic, strike: quiet formatting for emphasis, heading stays green.
	dialog = await openTextSettings(page);
	const emphasisGroup = dialog.getByRole('radiogroup', { name: 'Bold, italic, strike' });
	await emphasisGroup.getByTitle('None').click();
	await expect(emphasisGroup.getByRole('radio', { name: 'None' })).toBeChecked();
	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(dialog).toBeHidden();

	for (const openEditor of [false, true]) {
		const scope = openEditor ? editor(page).locator('[data-body-editor]') : reloadedCard;
		if (openEditor) {
			await reloadedCard.click();
			await expect(scope).toBeVisible();
		}
		expect(await css(scope, '.markdown-token-strong', 'fontWeight')).toBe('700');
		expect(await css(scope, '.markdown-token-strong', 'color')).toBe(plain);
		expect(await css(scope, '.markdown-token-emphasis', 'fontStyle')).toBe('italic');
		expect(await css(scope, '.markdown-token-emphasis', 'color')).toBe(plain);
		expect(await css(scope, '.markdown-token-strikethrough', 'textDecorationLine')).toBe(
			'line-through'
		);
		expect(await css(scope, '.markdown-token-marker-strong', 'color')).toBe(defaultMuted);
		expect(await css(scope, '.markdown-token-heading-2', 'color')).toBe(greenHeading);
		expect(await css(scope, '.markdown-token-strong', 'color', 'last')).toBe(defaultMuted);
		expect(await css(scope, '.markdown-token-code', 'color', 'last')).toBe(defaultMuted);
		if (openEditor) {
			await editor(page).getByRole('button', { name: 'Close note' }).click();
			await expect(scope).toBeHidden();
		}
	}

	// 3. Switch off Colour the syntax: heading becomes bold in plain text colour; checked row stays dimmed.
	dialog = await openTextSettings(page);
	await dialog.getByText('Colour the syntax').click();
	await expect(dialog.getByRole('radiogroup', { name: 'Headings' })).toBeHidden();
	await dialog.getByRole('button', { name: 'Close' }).click();
	await expect(dialog).toBeHidden();

	for (const openEditor of [false, true]) {
		const scope = openEditor ? editor(page).locator('[data-body-editor]') : reloadedCard;
		if (openEditor) {
			await reloadedCard.click();
			await expect(scope).toBeVisible();
		}
		expect(await css(scope, '.markdown-token-heading-2', 'fontWeight')).toBe('700');
		expect(await css(scope, '.markdown-token-heading-2', 'color')).toBe(plain);
		expect(await css(scope, '.markdown-token-marker-heading', 'color')).toBe(defaultMuted);
		expect(await css(scope, '.markdown-token-code', 'color')).toBe(plain);
		expect(await css(scope, '.markdown-token-marker-code', 'color')).toBe(defaultMuted);
		expect(await css(scope, '.markdown-token-strong', 'color', 'last')).toBe(defaultMuted);
		expect(await css(scope, '.markdown-token-code', 'color', 'last')).toBe(defaultMuted);
		if (openEditor) {
			await editor(page).getByRole('button', { name: 'Close note' }).click();
			await expect(scope).toBeHidden();
		}
	}
});

test('Markdown colour rows move with arrow keys and fit a 320 px phone without wrapping under swatches', async ({
	page
}) => {
	await page.setViewportSize({ width: 320, height: 640 });
	await openEmptyApp(page);
	await page.getByRole('button', { name: 'More', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Text and code' }).click();
	const dialog = page.getByRole('dialog', { name: 'Text and code' });

	const headings = dialog.getByRole('radiogroup', { name: 'Headings' });
	await headings.scrollIntoViewIfNeeded();
	const amber = headings.getByRole('radio', { name: 'Amber' });
	await amber.focus();
	await page.keyboard.press('ArrowRight');
	await expect(headings.getByRole('radio', { name: 'Blue' })).toBeChecked();
	await expect(page.locator('html')).toHaveAttribute('data-markdown-heading', 'blue');

	for (const name of ['Headings', 'Bold, italic, strike', 'Code']) {
		const group = dialog.getByRole('radiogroup', { name });
		const rowBox = await group.boundingBox();
		expect(rowBox!.height).toBeGreaterThanOrEqual(44);
		const labelBox = await group.locator('[data-part="label"]').boundingBox();
		const firstSwatch = await group.getByTitle('None').boundingBox();
		const lastSwatch = await group.getByTitle('Rose').boundingBox();
		expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual(firstSwatch!.x + 1);
		expect(lastSwatch!.x + lastSwatch!.width).toBeLessThanOrEqual(rowBox!.x + rowBox!.width + 1);
	}
});
