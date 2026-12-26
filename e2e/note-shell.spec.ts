import { expect, test, type Locator, type Page } from '@playwright/test';
import { composer, composerPrompt, createNote, editor, noteCard, openEmptyApp } from './app';

async function waitForAnimations(locator: Locator): Promise<void> {
	await locator.evaluate((el) =>
		Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished))
	);
}

/**
 * Emulate an overlaid software keyboard the way attachAppViewport publishes it:
 * `keyboard-open` on <html> and `--app-keyboard-bottom` set to the keyboard height.
 */
async function setEmulatedKeyboard(page: Page, heightPx: number): Promise<void> {
	await page.evaluate((height) => {
		const root = document.documentElement;
		if (height > 0) {
			root.classList.add('keyboard-open');
			root.style.setProperty('--app-keyboard-bottom', `${height}px`);
		} else {
			root.classList.remove('keyboard-open');
			root.style.setProperty('--app-keyboard-bottom', '0px');
		}
	}, heightPx);
}

/** Measure the left edges of the title text, meta line, and first plain body line. */
async function measureLeftEdges(sheet: Locator) {
	return sheet.evaluate((dialog) => {
		const title = dialog.querySelector<HTMLTextAreaElement>('[data-note-title]')!;
		const meta = dialog.querySelector<HTMLElement>('[data-note-meta]')!;
		const line = dialog.querySelector<HTMLElement>('[data-body-editor] [data-line-text]')!;
		const titleStyle = getComputedStyle(title);
		const titleRect = title.getBoundingClientRect();
		const metaRect = meta.getBoundingClientRect();
		const lineRect = line.getBoundingClientRect();
		return {
			titleTextLeft: titleRect.left + parseFloat(titleStyle.paddingLeft),
			titleWidth: titleRect.width,
			metaLeft: metaRect.left,
			bodyLeft: lineRect.left,
			bodyWidth: lineRect.width
		};
	});
}

test.describe('open note shell on touch devices', () => {
	test.use({ hasTouch: true });

	test('at 393×852 with emulated keyboard the sheet is flush, hides meta, keeps text aligned, and holds #473 without keyboard', async ({
		page
	}) => {
		await page.setViewportSize({ width: 393, height: 852 });
		await openEmptyApp(page);
		await createNote(page, 'Morning notes', 'Plain line of text');
		await noteCard(page, 'Morning notes').click();
		const sheet = editor(page);
		await expect(sheet).toBeVisible();
		await waitForAnimations(sheet);

		// Keyboard down: #473 holds (below 56px top bar, card-wide with side gutters, meta visible).
		const topBar = (await page.locator('header').first().boundingBox())!;
		expect(topBar.height).toBe(56);
		const resting = (await sheet.boundingBox())!;
		expect(resting.y).toBeGreaterThanOrEqual(topBar.y + topBar.height);
		expect(resting.x).toBeGreaterThan(0);
		expect(resting.width).toBeLessThanOrEqual(672);
		await expect(sheet.locator('[data-note-meta]')).toBeVisible();

		// One left edge at 393px wide.
		const edgesDown = await measureLeftEdges(sheet);
		expect(Math.abs(edgesDown.titleTextLeft - edgesDown.metaLeft)).toBeLessThanOrEqual(1);
		expect(Math.abs(edgesDown.titleTextLeft - edgesDown.bodyLeft)).toBeLessThanOrEqual(1);

		// Keyboard up (336px): fills the frame flush on all four sides with square corners,
		// meta hidden, scroller ≥ 250px, and text left edge does not shift horizontally.
		await setEmulatedKeyboard(page, 336);
		const up = (await sheet.boundingBox())!;
		expect(Math.abs(up.x)).toBeLessThanOrEqual(1);
		expect(Math.abs(up.x + up.width - 393)).toBeLessThanOrEqual(1);
		expect(Math.abs(up.y)).toBeLessThanOrEqual(1);
		expect(Math.abs(up.y + up.height - (852 - 336))).toBeLessThanOrEqual(1);

		const radii = await sheet.evaluate((el) => {
			const style = getComputedStyle(el);
			return {
				topLeft: parseFloat(style.borderTopLeftRadius),
				topRight: parseFloat(style.borderTopRightRadius),
				bottomLeft: parseFloat(style.borderBottomLeftRadius),
				bottomRight: parseFloat(style.borderBottomRightRadius)
			};
		});
		expect(radii.topLeft).toBe(0);
		expect(radii.topRight).toBe(0);
		expect(radii.bottomLeft).toBe(0);
		expect(radii.bottomRight).toBe(0);

		await expect(sheet.locator('[data-note-meta]')).toBeHidden();
		const scrollerMetrics = await sheet
			.locator('.scrollable')
			.first()
			.evaluate((el) => {
				const style = getComputedStyle(el);
				return {
					height: el.getBoundingClientRect().height,
					paddingLeft: parseFloat(style.paddingLeft),
					paddingRight: parseFloat(style.paddingRight)
				};
			});
		expect(scrollerMetrics.height).toBeGreaterThanOrEqual(250);
		// Symmetric horizontal padding (no wasted 60px history-rail room when no history exists).
		expect(
			Math.abs(scrollerMetrics.paddingLeft - scrollerMetrics.paddingRight)
		).toBeLessThanOrEqual(1);

		const edgesUp = await sheet.evaluate((dialog) => {
			const title = dialog.querySelector<HTMLTextAreaElement>('[data-note-title]')!;
			const line = dialog.querySelector<HTMLElement>('[data-body-editor] [data-line-text]')!;
			const titleStyle = getComputedStyle(title);
			return {
				titleTextLeft: title.getBoundingClientRect().left + parseFloat(titleStyle.paddingLeft),
				bodyLeft: line.getBoundingClientRect().left
			};
		});
		expect(Math.abs(edgesUp.titleTextLeft - edgesDown.titleTextLeft)).toBeLessThanOrEqual(1);
		expect(Math.abs(edgesUp.bodyLeft - edgesDown.bodyLeft)).toBeLessThanOrEqual(1);

		await setEmulatedKeyboard(page, 0);
		await expect(sheet.locator('[data-note-meta]')).toBeVisible();
	});

	test('on a phone with emulated keyboard the note fills the frame with square corners and paints the outside bands', async ({
		page
	}) => {
		await page.setViewportSize({ width: 393, height: 852 });
		await openEmptyApp(page);
		await createNote(page, 'Filled sheet', 'Typing fills the display');
		await noteCard(page, 'Filled sheet').click();
		const sheet = editor(page);
		await expect(sheet).toBeVisible();
		await waitForAnimations(sheet);

		// Give the note a colour distinct from the app background so band matching is unambiguous.
		await sheet.getByRole('button', { name: 'Colour' }).click();
		await page.getByRole('radio', { name: 'Blue', exact: true }).click();

		const readChrome = () =>
			page.evaluate(() => {
				const root = document.documentElement;
				const overlay = document.querySelector<HTMLElement>('[data-editor-overlay]')!;
				const dialog = document.querySelector<HTMLElement>(
					'[role="dialog"][aria-label="Note editor"]'
				)!;
				const sheetBox = dialog.parentElement!;
				const sample = document.querySelector<HTMLElement>('[data-status-sample]')!;
				const dialogStyle = getComputedStyle(dialog);
				const boxStyle = getComputedStyle(sheetBox);
				return {
					filled: root.classList.contains('editor-filled'),
					expanded: root.classList.contains('editor-expanded'),
					pageBgVar: root.style.getPropertyValue('--editor-page-bg'),
					frame: overlay.getBoundingClientRect().toJSON() as {
						x: number;
						y: number;
						width: number;
						height: number;
					},
					sheet: dialog.getBoundingClientRect().toJSON() as {
						x: number;
						y: number;
						width: number;
						height: number;
					},
					topLeft: dialogStyle.borderTopLeftRadius,
					topRight: dialogStyle.borderTopRightRadius,
					bottomLeft: dialogStyle.borderBottomLeftRadius,
					bottomRight: dialogStyle.borderBottomRightRadius,
					boxShadow: boxStyle.boxShadow,
					dialogBg: dialogStyle.backgroundColor,
					htmlBg: getComputedStyle(root).backgroundColor,
					bodyBg: getComputedStyle(document.body).backgroundColor,
					sampleBg: getComputedStyle(sample).backgroundColor,
					bodyBeforeShadow: getComputedStyle(document.body, '::before').boxShadow
				};
			});

		// Resting state: rounded card, dimmed bands.
		const before = await readChrome();
		expect(before.filled).toBe(false);
		expect(before.expanded).toBe(false);
		expect(parseFloat(before.topLeft)).toBeGreaterThan(0);
		expect(before.sampleBg).not.toBe(before.dialogBg);
		expect(before.bodyBeforeShadow).not.toBe('none');

		// Focus the body as while typing, then emulate the phone keyboard:
		// flush to frame top & edges, square corners, note-coloured bands.
		const body = sheet.getByRole('textbox', { name: 'Note body' });
		await body.focus();
		await expect(body).toBeFocused();
		await setEmulatedKeyboard(page, 336);
		await expect(page.locator('html')).toHaveClass(/editor-filled/);
		const typing = await readChrome();
		expect(typing.filled).toBe(true);
		expect(typing.expanded).toBe(false);
		expect(Math.abs(typing.sheet.y - typing.frame.y)).toBeLessThanOrEqual(1);
		expect(Math.abs(typing.sheet.x - typing.frame.x)).toBeLessThanOrEqual(1);
		expect(Math.abs(typing.sheet.width - typing.frame.width)).toBeLessThanOrEqual(1);
		expect(Math.abs(typing.sheet.height - typing.frame.height)).toBeLessThanOrEqual(1);
		expect(typing.topLeft).toBe('0px');
		expect(typing.topRight).toBe('0px');
		expect(typing.bottomLeft).toBe('0px');
		expect(typing.bottomRight).toBe('0px');
		expect(typing.boxShadow).toBe('none');
		expect(typing.sampleBg).toBe(typing.dialogBg);
		expect(typing.htmlBg).toBe(typing.dialogBg);
		expect(typing.bodyBg).toBe(typing.dialogBg);
		expect(typing.bodyBeforeShadow).toBe('none');

		// Opening a picker over the filled note keeps the keyboard/filled state,
		// shades the bands once (over the note colour), and picking a new colour updates them.
		await sheet.getByRole('button', { name: 'Colour' }).tap();
		await expect(page.getByRole('radio', { name: 'Green', exact: true })).toBeVisible();
		const withPopup = await readChrome();
		expect(withPopup.filled).toBe(true);
		expect(withPopup.bodyBeforeShadow).not.toBe('none');
		expect(withPopup.sampleBg).not.toBe(withPopup.dialogBg);
		expect(withPopup.sampleBg).not.toBe(before.sampleBg);

		await page.getByRole('radio', { name: 'Green', exact: true }).tap();
		await expect(page.getByRole('radio', { name: 'Green', exact: true })).toBeHidden();
		const recoloured = await readChrome();
		expect(recoloured.filled).toBe(true);
		expect(recoloured.dialogBg).not.toBe(typing.dialogBg);
		expect(recoloured.sampleBg).toBe(recoloured.dialogBg);
		expect(recoloured.htmlBg).toBe(recoloured.dialogBg);
		expect(recoloured.bodyBeforeShadow).toBe('none');

		// Removing keyboard-open restores rounded corners and dimmed bands cleanly.
		await setEmulatedKeyboard(page, 0);
		await expect(page.locator('html')).not.toHaveClass(/editor-filled/);
		const after = await readChrome();
		expect(after.filled).toBe(false);
		expect(after.pageBgVar).toBe('');
		expect(parseFloat(after.topLeft)).toBeGreaterThan(0);
		expect(parseFloat(after.topRight)).toBeGreaterThan(0);
		expect(after.sampleBg).not.toBe(after.dialogBg);
		expect(after.bodyBeforeShadow).not.toBe('none');
	});

	for (const target of [
		{
			name: 'iPhone 15 portrait (393×659, 336px keyboard)',
			width: 393,
			height: 659,
			keyboard: 336,
			minScroller: 250,
			footerHidden: false
		},
		{
			name: 'iPhone SE portrait (320×568, 336px keyboard)',
			width: 320,
			height: 568,
			keyboard: 336,
			minScroller: 160,
			footerHidden: true
		},
		{
			name: 'iPhone 15 landscape (734×343, 190px keyboard)',
			width: 734,
			height: 343,
			keyboard: 190,
			minScroller: 95,
			footerHidden: true
		}
	]) {
		test(`keyboard-up text room meets target on ${target.name}`, async ({ page }) => {
			await page.setViewportSize({ width: target.width, height: target.height });
			await openEmptyApp(page);
			await createNote(page, 'Draft', 'Line one\nLine two');
			await noteCard(page, 'Draft').click();
			const sheet = editor(page);
			await expect(sheet).toBeVisible();
			await waitForAnimations(sheet);

			await setEmulatedKeyboard(page, target.keyboard);
			const box = (await sheet.boundingBox())!;
			expect(Math.abs(box.x)).toBeLessThanOrEqual(1);
			expect(Math.abs(box.x + box.width - target.width)).toBeLessThanOrEqual(1);
			expect(Math.abs(box.y + box.height - (target.height - target.keyboard))).toBeLessThanOrEqual(
				1
			);
			await expect(sheet.locator('[data-note-meta]')).toBeHidden();
			await expect(sheet.getByRole('button', { name: 'Hide keyboard' })).toBeVisible();

			const footer = sheet.locator('footer');
			if (target.footerHidden) {
				await expect(footer).toBeHidden();
			} else {
				await expect(footer).toBeVisible();
			}

			const scrollerHeight = await sheet
				.locator('.scrollable')
				.first()
				.evaluate((el) => el.getBoundingClientRect().height);
			expect(scrollerHeight).toBeGreaterThanOrEqual(target.minScroller);

			// Dismissing the keyboard brings the footer back.
			await setEmulatedKeyboard(page, 0);
			await expect(footer).toBeVisible();
		});
	}

	for (const tablet of [
		{ name: 'iPad mini portrait', width: 768, height: 1024, keyboard: 320, metaHidden: false },
		{ name: 'iPad Pro landscape', width: 1366, height: 1024, keyboard: 420, metaHidden: false },
		{ name: 'iPad mini landscape (F6)', width: 1133, height: 744, keyboard: 400, metaHidden: true }
	]) {
		test(`${tablet.name} keeps a centred card-wide sheet above the keyboard`, async ({ page }) => {
			await page.setViewportSize({ width: tablet.width, height: tablet.height });
			await openEmptyApp(page);
			await createNote(page, 'Tablet note', 'Body text');
			await noteCard(page, 'Tablet note').click();
			const sheet = editor(page);
			await expect(sheet).toBeVisible();
			await waitForAnimations(sheet);

			await setEmulatedKeyboard(page, tablet.keyboard);
			const box = (await sheet.boundingBox())!;
			expect(box.x).toBeGreaterThan(0);
			expect(box.width).toBeLessThanOrEqual(672);
			const rightGap = tablet.width - (box.x + box.width);
			expect(Math.abs(box.x - rightGap)).toBeLessThanOrEqual(2);
			expect(box.y + box.height).toBeLessThanOrEqual(tablet.height - tablet.keyboard + 1);
			// Wide touch frames stay a centred card with rounded top corners and dimmed bands.
			await expect(page.locator('html')).not.toHaveClass(/editor-filled/);
			const topRadius = await sheet.evaluate((el) =>
				parseFloat(getComputedStyle(el).borderTopLeftRadius)
			);
			expect(topRadius).toBeGreaterThan(0);
			await expect(sheet.locator('footer')).toBeVisible();
			if (tablet.metaHidden) {
				await expect(sheet.locator('[data-note-meta]')).toBeHidden();
			} else {
				await expect(sheet.locator('[data-note-meta]')).toBeVisible();
			}
		});
	}

	test('F20: Android resizing keyboard keeps html.keyboard-open and phone tabs hidden when moving focus between fields', async ({
		page
	}) => {
		await page.setViewportSize({ width: 412, height: 915 });
		await openEmptyApp(page);
		await composerPrompt(page).click();
		const bar = composer(page);
		const titleBox = bar.getByPlaceholder('Title', { exact: true });
		await expect(titleBox).toBeFocused();

		// Shrink the viewport by 320 px (Chrome Android interactive-widget=resizes-content).
		await page.setViewportSize({ width: 412, height: 595 });
		await expect(page.locator('html')).toHaveClass(/keyboard-open/);
		await expect(page.locator('[data-phone-tabs]')).toBeHidden();

		// Move focus from title to body while the resized keyboard is up.
		const body = bar.getByRole('textbox', { name: 'Note body' });
		await body.tap();
		await expect(body).toBeFocused();
		await expect(page.locator('html')).toHaveClass(/keyboard-open/);
		await expect(page.locator('[data-phone-tabs]')).toBeHidden();
	});

	test('touch targets do not overlap between Archive and Delete and previewToggle expands to 44px', async ({
		page
	}) => {
		await page.setViewportSize({ width: 393, height: 852 });
		await openEmptyApp(page);
		await createNote(page, 'Links', 'See https://example.com/one');
		await noteCard(page, 'Links').click();
		const sheet = editor(page);
		await expect(sheet).toBeVisible();
		await waitForAnimations(sheet);

		const hitBoxes = await sheet.evaluate((dialog) => {
			const rectWithBefore = (el: HTMLElement) => {
				const r = el.getBoundingClientRect();
				const before = getComputedStyle(el, '::before');
				const left = parseFloat(before.left) || 0;
				const right = parseFloat(before.right) || 0;
				const top = parseFloat(before.top) || 0;
				const bottom = parseFloat(before.bottom) || 0;
				return {
					left: r.left + left,
					right: r.right - right,
					width: r.width - left - right,
					height: r.height - top - bottom
				};
			};
			const archive = dialog.querySelector<HTMLElement>('footer button[aria-label="Archive"]')!;
			const del = dialog.querySelector<HTMLElement>('footer button[aria-label="Move to trash"]')!;
			const toggle = dialog.querySelector<HTMLElement>(
				'[data-preview-dock] button[aria-label="Show previews"]'
			)!;
			return {
				archive: rectWithBefore(archive),
				del: rectWithBefore(del),
				toggle: rectWithBefore(toggle)
			};
		});

		expect(hitBoxes.archive.right).toBeLessThanOrEqual(hitBoxes.del.left + 0.5);
		expect(hitBoxes.toggle.height).toBeGreaterThanOrEqual(43.5);
		expect(hitBoxes.toggle.width).toBeGreaterThanOrEqual(43.5);
	});

	test('preview panel stays inside the sheet below header on a short keyboard-up sheet and scrolls', async ({
		page
	}) => {
		await page.setViewportSize({ width: 393, height: 659 });
		await openEmptyApp(page);
		await createNote(
			page,
			'Many links',
			[
				'https://example.com/1',
				'https://example.com/2',
				'https://example.com/3',
				'https://example.com/4',
				'https://example.com/5',
				'https://example.com/6',
				'https://example.com/7',
				'https://example.com/8'
			].join('\n')
		);
		await noteCard(page, 'Many links').click();
		const sheet = editor(page);
		await expect(sheet).toBeVisible();
		await waitForAnimations(sheet);

		await setEmulatedKeyboard(page, 336);
		await sheet.getByRole('button', { name: 'Show previews' }).tap();
		const panel = sheet.locator('[data-preview-panel]');
		await expect(panel).toBeVisible();
		await waitForAnimations(panel);

		const layout = await sheet.evaluate((dialog) => {
			const header = dialog.querySelector(':scope > header')!.getBoundingClientRect();
			const panelRect = dialog.querySelector('[data-preview-panel]')!.getBoundingClientRect();
			const list = dialog.querySelector('[data-preview-panel] ul')!;
			return {
				headerBottom: header.bottom,
				panelTop: panelRect.top,
				scrollHeight: list.scrollHeight,
				clientHeight: list.clientHeight
			};
		});
		expect(layout.panelTop).toBeGreaterThanOrEqual(layout.headerBottom - 1);
		expect(layout.scrollHeight).toBeGreaterThan(layout.clientHeight);
	});

	test('closing LabelMenu after focusing its search input with keyboard up restores note focus', async ({
		page
	}) => {
		await page.setViewportSize({ width: 393, height: 852 });
		await openEmptyApp(page);
		await createNote(page, 'Tagged note', 'Writing here');
		await noteCard(page, 'Tagged note').click();
		const sheet = editor(page);
		await expect(sheet).toBeVisible();
		await waitForAnimations(sheet);

		const body = sheet.getByRole('textbox', { name: 'Note body' });
		await body.focus();
		await expect(body).toBeFocused();
		await setEmulatedKeyboard(page, 336);

		await sheet.getByRole('button', { name: 'Labels' }).tap();
		const search = page.getByRole('textbox', { name: 'Search labels' });
		await expect(search).toBeVisible();
		await search.tap();
		await expect(search).toBeFocused();
		await page.getByRole('button', { name: 'Done' }).tap();
		await expect(search).toBeHidden();
		await expect(body).toBeFocused();
	});

	test('header and footer fit a 320px phone with a reminder set, up to the largest App text', async ({
		page
	}) => {
		await page.setViewportSize({ width: 320, height: 640 });
		await openEmptyApp(page);
		await createNote(page, 'Reminded', 'Plain line');
		await noteCard(page, 'Reminded').click();
		const sheet = editor(page);
		await sheet.getByRole('button', { name: 'Reminder', exact: true }).tap();
		await page.getByPlaceholder(/Type a time/).fill('every monday and wednesday 9:30am');
		await page.getByRole('button', { name: 'Save' }).tap();
		await expect(sheet.getByRole('button', { name: /^Repeating reminder/ })).toBeVisible();

		// App text 14 (the default) and 20.
		for (const root of ['', '22.857px']) {
			await page.evaluate((size) => (document.documentElement.style.fontSize = size), root);
			await waitForAnimations(sheet);
			const bars = await sheet.evaluate((dialog) => {
				const box = dialog.getBoundingClientRect();
				return ['header', 'footer'].map((name) => {
					const buttons = [...dialog.querySelectorAll<HTMLElement>(`:scope > ${name} button`)]
						.filter((button) => button.offsetWidth > 0)
						.map((button) => button.getBoundingClientRect());
					return {
						inside: buttons.every((r) => r.left >= box.left && r.right <= box.right + 0.5),
						narrowest: Math.min(...buttons.map((r) => r.width))
					};
				});
			});
			for (const bar of bars) {
				expect(bar.inside).toBe(true);
				expect(bar.narrowest).toBeGreaterThanOrEqual(31.5);
			}
		}
	});

	test('a synced note keeps room for its history rail, before the relay answers and while typing', async ({
		page
	}) => {
		// The workspace registers, and the relay answers nothing after that.
		await page.route(/\/api\/sync\//, () => undefined);
		await page.route(/\/api\/sync\/register/, (route) =>
			route.fulfill({
				json:
					route.request().method() === 'GET'
						? { turnstileOrigin: null }
						: { accountId: route.request().postDataJSON().accountId }
			})
		);
		await openEmptyApp(page);
		await createNote(page, 'Synced note', 'A line of text');
		await page.getByRole('button', { name: /^Sync settings/ }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByRole('button', { name: /^Expand / }).click();
		await dialog.getByRole('button', { name: /^Sync this workspace/ }).click();
		// By key: a click this soon, where the button before it stood, counts as a double click.
		await dialog.getByRole('button', { name: 'Start sync' }).press('Enter');
		await expect(dialog.getByRole('button', { name: 'Connect another device' })).toBeVisible();
		await dialog.getByRole('button', { name: 'Close' }).click();

		await page.setViewportSize({ width: 393, height: 852 });
		await noteCard(page, 'Synced note').click();
		const scroller = editor(page).locator('.scrollable:has([data-note-title])');
		const room = () => scroller.evaluate((el) => parseFloat(getComputedStyle(el).paddingRight));
		const before = await room();
		expect(before).toBeGreaterThan(35);
		await setEmulatedKeyboard(page, 336);
		expect(await room()).toBe(before);
	});

	test('the header leaves a landscape phone the lines being typed when the keyboard takes the rest', async ({
		page
	}) => {
		await page.setViewportSize({ width: 863, height: 360 });
		await openEmptyApp(page);
		await createNote(page, 'Landscape', 'First\nSecond\nThird');
		await noteCard(page, 'Landscape').click();
		const sheet = editor(page);
		await sheet.getByRole('textbox', { name: 'Note body' }).focus();
		await expect(sheet.locator('header').first()).toBeVisible();

		await setEmulatedKeyboard(page, 300);
		await page.setViewportSize({ width: 863, height: 60 });
		await expect(sheet.locator('header').first()).toBeHidden();
	});
});

test.describe('open note shell on desktop', () => {
	test('a link to another note opens it while a popup of the open note is up', async ({ page }) => {
		await openEmptyApp(page);
		await createNote(page, 'First', 'one');
		await createNote(page, 'Second', 'two');
		await noteCard(page, 'Second').click();
		await expect(editor(page)).toBeVisible();
		const second = await page.evaluate(() => location.hash);
		await page.keyboard.press('Escape');
		await expect(editor(page)).toBeHidden();

		await noteCard(page, 'First').click();
		await editor(page).getByRole('button', { name: 'Colour', exact: true }).click();
		await expect(page.getByRole('dialog', { name: 'Colour' })).toBeVisible();
		await page.evaluate((hash) => (location.hash = hash), second);
		await expect(page.getByRole('dialog', { name: 'Colour' })).toBeHidden();
		await expect(editor(page).locator('[data-note-title]')).toHaveValue('Second');
	});

	test('at 1440×900 expanded, content column is ≤ 46rem and centred with one left edge while header/footer stay full width', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await openEmptyApp(page);
		await createNote(
			page,
			'Release checklist',
			'Ship on Thursday after the review so every line aligns on one left edge.'
		);
		await noteCard(page, 'Release checklist').click();
		const sheet = editor(page);
		await expect(sheet).toBeVisible();
		await waitForAnimations(sheet);

		// Also verify one left edge in non-expanded card mode.
		const cardEdges = await measureLeftEdges(sheet);
		expect(Math.abs(cardEdges.titleTextLeft - cardEdges.metaLeft)).toBeLessThanOrEqual(1);
		expect(Math.abs(cardEdges.titleTextLeft - cardEdges.bodyLeft)).toBeLessThanOrEqual(1);

		await sheet.getByRole('button', { name: 'Expand note' }).click();
		await expect(page.locator('html')).toHaveClass(/editor-expanded/);

		const expandedEdges = await measureLeftEdges(sheet);
		expect(Math.abs(expandedEdges.titleTextLeft - expandedEdges.metaLeft)).toBeLessThanOrEqual(1);
		expect(Math.abs(expandedEdges.titleTextLeft - expandedEdges.bodyLeft)).toBeLessThanOrEqual(1);
		// 46rem = 736px at 16px root font-size.
		expect(expandedEdges.titleWidth).toBeLessThanOrEqual(736.5);
		expect(expandedEdges.bodyWidth).toBeLessThanOrEqual(736.5);
		const rightGap = 1440 - (expandedEdges.bodyLeft + expandedEdges.bodyWidth);
		expect(Math.abs(expandedEdges.bodyLeft - rightGap)).toBeLessThanOrEqual(2);

		const chrome = await sheet.evaluate((dialog) => ({
			headerWidth: dialog.querySelector(':scope > header')!.getBoundingClientRect().width,
			footerWidth: dialog.querySelector(':scope > footer')!.getBoundingClientRect().width
		}));
		expect(Math.abs(chrome.headerWidth - 1440)).toBeLessThanOrEqual(1);
		expect(Math.abs(chrome.footerWidth - 1440)).toBeLessThanOrEqual(1);
	});

	test('long wrapped title re-measures when expanding and shrinking the sheet', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await openEmptyApp(page);
		const longTitle =
			'A very long weekly planning title that wraps cleanly across several lines when the note sheet shrinks back down';
		await createNote(page, longTitle, 'Body line');
		await noteCard(page, longTitle).click();
		const sheet = editor(page);
		await expect(sheet).toBeVisible();
		await waitForAnimations(sheet);

		await sheet.getByRole('button', { name: 'Expand note' }).click();
		await expect(page.locator('html')).toHaveClass(/editor-expanded/);
		await sheet.getByRole('button', { name: 'Shrink note' }).click();
		await expect(page.locator('html')).not.toHaveClass(/editor-expanded/);

		await expect
			.poll(() =>
				sheet.locator('[data-note-title]').evaluate((el: HTMLTextAreaElement) => ({
					overflow: el.scrollHeight - el.clientHeight
				}))
			)
			.toEqual({ overflow: 0 });
	});

	test('footer buttons have no duplicate native title tooltips, attachError is a dismissible alert, and ColorPalette closes on active swatch tap', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await openEmptyApp(page);
		await createNote(page, 'Palette check', 'See https://example.com');
		await noteCard(page, 'Palette check').click();
		const sheet = editor(page);
		await expect(sheet).toBeVisible();
		await waitForAnimations(sheet);

		const titleCount = await sheet.evaluate(
			(dialog) =>
				dialog.querySelectorAll('footer [title], [data-preview-dock] button[title]').length
		);
		expect(titleCount).toBe(0);

		// Oversized file triggers an accessible, dismissible alert.
		const chooser = page.waitForEvent('filechooser');
		await sheet.getByRole('button', { name: 'Attach', exact: true }).click();
		await (
			await chooser
		).setFiles([
			{
				name: 'huge.bin',
				mimeType: 'application/octet-stream',
				buffer: Buffer.alloc(9 * 1024 * 1024)
			}
		]);
		const alert = sheet.getByRole('alert');
		await expect(alert).toBeVisible();
		await expect(alert).toContainText('huge.bin');
		await sheet.getByRole('button', { name: 'Dismiss error' }).click();
		await expect(alert).toHaveCount(0);

		// Tapping the active swatch keeps the color and closes the palette.
		await sheet.getByRole('button', { name: 'Colour' }).click();
		const activeSwatch = page.getByRole('radio', { name: 'Default', exact: true });
		await expect(activeSwatch).toBeVisible();
		await activeSwatch.click();
		await expect(activeSwatch).toBeHidden();
	});

	test('opening motion runs once without replaying on expand/shrink and is off under reduced motion', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await openEmptyApp(page);
		await createNote(page, 'Motion note', 'Check motion');
		await noteCard(page, 'Motion note').click();
		const sheet = editor(page);
		await expect(sheet).toBeVisible();

		const normalNames = await page.evaluate(() => ({
			overlay: getComputedStyle(document.querySelector('[data-editor-overlay]')!).animationName,
			sheet: getComputedStyle(document.querySelector('[role="dialog"][aria-label="Note editor"]')!)
				.animationName
		}));
		expect(normalNames).toEqual({ overlay: 'fadeIn', sheet: 'swapIn' });
		await waitForAnimations(sheet);

		// Expanding and shrinking must not replay the opening animation.
		await sheet.getByRole('button', { name: 'Expand note' }).click();
		await expect(page.locator('html')).toHaveClass(/editor-expanded/);
		const runningOnExpand = await sheet.evaluate(
			(el) => el.getAnimations().filter((a) => a.playState === 'running').length
		);
		expect(runningOnExpand).toBe(0);
		await sheet.getByRole('button', { name: 'Close note' }).click();
		await expect(sheet).toBeHidden();

		// With reduced motion emulated there is no animation on the sheet or overlay.
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await noteCard(page, 'Motion note').click();
		await expect(sheet).toBeVisible();
		const reducedNames = await page.evaluate(() => ({
			overlay: getComputedStyle(document.querySelector('[data-editor-overlay]')!).animationName,
			sheet: getComputedStyle(document.querySelector('[role="dialog"][aria-label="Note editor"]')!)
				.animationName
		}));
		expect(reducedNames).toEqual({ overlay: 'none', sheet: 'none' });
	});
});

test('a double-click that opens or closes a note does only that', async ({ page }) => {
	await openEmptyApp(page);
	for (const title of ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'])
		await createNote(page, title);

	// The second click lands on what the note put over the card, which closes it.
	const box = (await noteCard(page, 'Eight').boundingBox())!;
	const at = [box.x + 12, box.y + box.height / 2] as const;
	await page.mouse.dblclick(...at);
	await expect(editor(page)).toBeVisible();
	await page.waitForTimeout(400);
	await expect(editor(page).getByPlaceholder('Title', { exact: true })).toHaveValue('Eight');

	// Beside the note, over that same card: the first click closes, the second opens nothing.
	await page.mouse.dblclick(...at);
	await expect(editor(page)).toBeHidden();
	await page.waitForTimeout(400);
	await expect(editor(page)).toBeHidden();
});
