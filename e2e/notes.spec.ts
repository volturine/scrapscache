import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test';
import {
	DUO_COLUMN_INSETS,
	composer,
	composerPrompt,
	createNote,
	editor,
	loadView,
	noteCard,
	openEmptyApp,
	openTopbarSearch,
	openWithSideColumn,
	quickAction
} from './app';

test('a note survives a reload and an offline reload', async ({ page, context }) => {
	await openEmptyApp(page);
	await createNote(page, 'Offline note', 'Written before the network went away.');

	await loadView(page);
	await expect(noteCard(page, 'Offline note')).toBeVisible();

	// The service worker needs one controlled load before it can serve the shell offline.
	await page.evaluate(() => navigator.serviceWorker.ready);
	await page.reload();
	await context.setOffline(true);
	await page.reload();
	await expect(noteCard(page, 'Offline note')).toBeVisible();

	await noteCard(page, 'Offline note').click();
	await expect(editor(page).getByRole('textbox', { name: 'Note body' })).toContainText(
		'Written before the network went away.'
	);
	await context.setOffline(false);
});

test('a link to another note, followed while a note is being edited, saves that note and opens the other', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'First note', 'one');
	await createNote(page, 'Second note', 'two');

	// An open note's address is the link to it.
	await noteCard(page, 'Second note').click();
	await expect(page).toHaveURL(/note=/);
	const link = new URL(page.url()).hash;
	await editor(page).getByRole('button', { name: 'Close note' }).click();
	await expect(editor(page)).toBeHidden();
	await expect(page).not.toHaveURL(/note=/);

	await noteCard(page, 'First note').click();
	await editor(page).getByRole('textbox', { name: 'Note body' }).click();
	await page.keyboard.press('End');
	await page.keyboard.type(' and more');
	// What a link pasted into the tab does, and what the iPhone app does with a
	// link iOS hands it: only the fragment changes, while the edit is unsaved.
	await page.evaluate((hash) => {
		location.hash = hash;
	}, link);

	const title = editor(page).getByPlaceholder('Title', { exact: true });
	await expect(title).toHaveValue('Second note');
	await expect(noteCard(page, 'First note')).toContainText('one and more');
	// The first note's close, still saving when the link arrived, must not take
	// the second one down with it.
	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
	await expect(title).toHaveValue('Second note');

	await editor(page).getByRole('button', { name: 'Close note' }).click();
	await expect(editor(page)).toBeHidden();
	await expect(page).not.toHaveURL(/note=/);
});

test('the note sheet does not draw a browser focus ring around itself', async ({ page }) => {
	await openEmptyApp(page);
	await createNote(page, 'Focus sample');
	await noteCard(page, 'Focus sample').click();

	const dialog = editor(page);
	await expect(dialog).toBeVisible();
	await expect
		.poll(() => dialog.evaluate((element) => getComputedStyle(element).outlineStyle))
		.toBe('none');

	await page.keyboard.press('Tab');
	const closeButton = dialog.getByRole('button', { name: 'Close note' });
	await expect(closeButton).toBeFocused();
	const focusRing = await closeButton.evaluate((element) => {
		const style = getComputedStyle(element);
		return { visible: element.matches(':focus-visible'), outlineStyle: style.outlineStyle };
	});
	expect(focusRing).toMatchObject({ visible: true, outlineStyle: 'none' });
});

test('controls keep keyboard focus without drawing highlights', async ({ page }) => {
	await openEmptyApp(page);
	await page.keyboard.press('Tab');
	for (const control of [
		page.getByRole('button', { name: 'Settings', exact: true }),
		page.getByRole('button', { name: 'Notes', exact: true }),
		page.getByRole('button', { name: 'Search notes', exact: true })
	]) {
		await control.focus();
		await expect(control).toBeFocused();
		await expect(control).toHaveCSS('outline-style', 'none');
		await expect(control).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)');
	}

	const searchField = await openTopbarSearch(page);
	await expect(searchField).toHaveCSS('outline-style', 'none');
	await expect(searchField).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)');
	await page.keyboard.press('Escape');

	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	// An unchosen theme: the chosen one paints its own segment.
	const theme = page.getByRole('menuitemradio', { name: 'Dark', exact: true });
	await theme.focus();
	await expect(theme).toHaveCSS('outline-style', 'none');
	await expect(theme).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test('a new note shows its body placeholder', async ({ page }) => {
	await openEmptyApp(page);
	await composerPrompt(page).click();
	await expect(composer(page).getByPlaceholder('Title', { exact: true })).toBeFocused();
	await page.keyboard.press('Enter');
	const body = composer(page).getByRole('textbox', { name: 'Note body' });
	await expect(body).toBeFocused();

	// The empty line holds a zero-width caret holder, so the hint must not need :empty.
	const line = body.locator('[data-line-text]');
	const hint = () => line.evaluate((element) => getComputedStyle(element, '::after').content);
	await expect(line).toHaveAttribute('data-placeholder', /^Take a note/);
	expect(await hint()).toContain('Take a note');

	// The caret sits in front of the hint, at the start of the line.
	const caretX = await page.evaluate(
		() => window.getSelection()!.getRangeAt(0).getBoundingClientRect().x
	);
	const lineX = await line.evaluate((element) => element.getBoundingClientRect().x);
	expect(Math.abs(caretX - lineX)).toBeLessThanOrEqual(1);

	// Assistive technology gets the hint as a placeholder, not as body text.
	await expect(body).toHaveAttribute('aria-placeholder', /^Take a note/);
	expect(await body.ariaSnapshot()).not.toContain('Take a note');

	// While an IME composes, its text is not on the line yet, and the hint steps aside.
	await body.dispatchEvent('compositionstart');
	expect(await hint()).toBe('none');
	await body.dispatchEvent('compositionend');
	expect(await hint()).toContain('Take a note');

	// The first keystroke replaces the hint.
	await page.keyboard.type('x');
	await expect(body).toContainText('x');
	expect(await hint()).toBe('none');
	await expect(body).not.toHaveAttribute('aria-placeholder');
});

test('the composer starts a blank note at the title and leaves the caret alone once open', async ({
	page
}) => {
	await openEmptyApp(page);
	await composerPrompt(page).click();
	const title = composer(page).getByPlaceholder('Title', { exact: true });
	const body = composer(page).getByRole('textbox', { name: 'Note body' });
	await expect(title).toBeFocused();
	await page.keyboard.type('Groceries');
	await page.keyboard.press('Enter');
	await expect(body).toBeFocused();
	await page.keyboard.type('eggs');

	// The new-note shortcut finds the bar open and keeps the writer mid-sentence.
	await page.keyboard.press('ControlOrMeta+/');
	await expect(body).toBeFocused();
	await page.keyboard.type(' milk');
	await expect(body).toContainText('eggs milk');
	await expect(title).toHaveValue('Groceries');

	// So does a writer mid-word in the title.
	await title.click();
	await title.evaluate((box: HTMLTextAreaElement) => box.setSelectionRange(3, 3));
	await page.keyboard.press('ControlOrMeta+/');
	await expect(title).toBeFocused();
	await page.keyboard.type('X');
	await expect(title).toHaveValue('GroXceries');
	await expect(body).toContainText('eggs milk');

	// A checklist starts at its first row rather than the title.
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'New checklist' }).click();
	await expect(body).toBeFocused();
});

// A title longer than the sheet is wide wraps to two lines on a desktop and to more on
// a phone; the field grows to show them all rather than scrolling them inside one row.
for (const viewport of [
	{ width: 1280, height: 720 },
	{ width: 390, height: 844 }
]) {
	test(`a long title in the composer shows every line, at ${viewport.width}px`, async ({
		page
	}) => {
		await page.setViewportSize(viewport);
		await openEmptyApp(page);
		await composerPrompt(page).click();
		const bar = composer(page);
		const title = bar.getByPlaceholder('Title', { exact: true });
		const body = bar.getByRole('textbox', { name: 'Note body' });
		const titleBox = () =>
			title.evaluate((field: HTMLTextAreaElement) => {
				const style = getComputedStyle(field);
				return {
					client: field.clientHeight,
					scroll: field.scrollHeight,
					top: field.scrollTop,
					lineHeight: parseFloat(style.lineHeight),
					padding: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
				};
			});

		await title.fill(
			'A weekly plan for the allotment with every bed listed, the seed order, the rota for watering and who brings the wheelbarrow this time'
		);
		await body.click();
		await body.pressSequentially('one\ntwo');
		const long = await titleBox();
		expect(long.scroll - long.client).toBeLessThanOrEqual(1);
		expect(long.top).toBe(0);
		expect(long.client).toBeGreaterThanOrEqual(2 * long.lineHeight);

		// The title's last line sits about as far above the first body line as one body
		// line sits above the next.
		const step = await bar.evaluate((sheet) => {
			const field = sheet.querySelector<HTMLTextAreaElement>('textarea[placeholder="Title"]')!;
			const style = getComputedStyle(field);
			const titleLine =
				field.getBoundingClientRect().bottom -
				parseFloat(style.paddingBottom) -
				parseFloat(style.lineHeight) / 2;
			const [first, second] = [...sheet.querySelectorAll('[data-line-text]')].map((line) => {
				const box = line.getBoundingClientRect();
				return box.top + box.height / 2;
			});
			return { fromTitle: first - titleLine, betweenLines: second - first };
		});
		expect(Math.abs(step.fromTitle - step.betweenLines)).toBeLessThanOrEqual(2);

		// A short title takes one line again.
		await title.fill('Short');
		const short = await titleBox();
		expect(short.client).toBeLessThanOrEqual(short.lineHeight + short.padding + 1);

		// The title is one line of text: Shift+Enter leaves it for the body, as Enter does.
		await title.click();
		await page.keyboard.press('Shift+Enter');
		await expect(body).toBeFocused();
		expect(await title.inputValue()).not.toContain('\n');
	});
}

// The list at phone width puts a card's select check, which hangs off its corner, under
// the sheet's edge: the sheet must lie over that too.
for (const { layout, ...viewport } of [
	{ width: 1280, height: 720, layout: 'grid' },
	{ width: 390, height: 640, layout: 'list' }
]) {
	test(`the open composer lies over the feed and moves no card at ${viewport.width}px`, async ({
		page
	}) => {
		await page.setViewportSize(viewport);
		await page.addInitScript(
			(state) => localStorage.setItem('scrapscache-ui-state', state),
			JSON.stringify({ layout })
		);
		await openEmptyApp(page);
		await createNote(page, 'Under the bar', 'One\nTwo');
		const card = noteCard(page, 'Under the bar');
		const resting = (await card.boundingBox())!;

		await composerPrompt(page).click();
		const bar = composer(page);
		const body = bar.getByRole('textbox', { name: 'Note body' });
		await body.click();
		await body.pressSequentially('One\nTwo\nThree\nFour\nFive\nSix');
		// The check means nothing unless the sheet has grown down past the card's top.
		const sheet = (await bar.boundingBox())!;
		expect(sheet.y + sheet.height).toBeGreaterThan(resting.y);
		expect(await card.boundingBox()).toEqual(resting);

		// Where the two overlap, the sheet is what the pointer meets.
		const x = Math.max(sheet.x, resting.x) + 4;
		const y = resting.y + 4;
		expect(x).toBeLessThan(Math.min(sheet.x + sheet.width, resting.x + resting.width));
		const onSheet = await page.evaluate(
			([px, py]) => Boolean(document.elementFromPoint(px, py)?.closest('[data-note-composer]')),
			[x, y]
		);
		expect(onSheet).toBe(true);
	});
}

test('a checklist line toggles from the body', async ({ page }) => {
	await openEmptyApp(page);
	await createNote(page, 'Checklist', '[ ] milk\n[ ] eggs');

	await noteCard(page, 'Checklist').click();
	const body = editor(page).getByRole('textbox', { name: 'Note body' });
	await expect(body).toContainText('milk');
	await expect(body).toContainText('eggs');
	const toggles = editor(page).getByRole('checkbox', { name: 'Toggle item' });
	await expect(toggles).toHaveCount(2);
	await expect(toggles.first()).not.toBeChecked();
	await toggles.first().click();
	await expect(toggles.first()).toBeChecked();
	await expect(toggles.last()).not.toBeChecked();

	// The card tells assistive technology the same: each item, with its state.
	await editor(page).getByRole('button', { name: 'Close note' }).click();
	const card = noteCard(page, 'Checklist');
	await expect(card.getByRole('checkbox', { name: 'milk' })).toHaveAttribute(
		'aria-checked',
		'true'
	);
	await expect(card.getByRole('checkbox', { name: 'eggs' })).toHaveAttribute(
		'aria-checked',
		'false'
	);
});

test('a card stacks consecutive plain lines with no gap between them', async ({ page }) => {
	await openEmptyApp(page);
	await createNote(page, 'Movies', 'memento\nbasic instinct');

	const lines = noteCard(page, 'Movies').locator('[data-note-body-display] > p');
	await expect(lines).toHaveCount(2);
	const first = await lines.first().boundingBox();
	const second = await lines.last().boundingBox();
	expect(second!.y - first!.y).toBeCloseTo(first!.height, 0);
});

test('hiding a preview says what it does, and the card says the preview is hidden', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'Wi-Fi and door codes', 'Guest network: hunter2');
	await noteCard(page, 'Wi-Fi and door codes').click();
	const sheet = editor(page);
	await sheet.getByRole('button', { name: 'Hide preview' }).click();
	await expect(page.getByRole('status')).toContainText(
		'Preview hidden in lists. Anyone using this device can still open the note.'
	);
	await expect(sheet.getByRole('button', { name: 'Show preview' })).toBeVisible();
	await sheet.getByRole('button', { name: 'Close note' }).click();

	const card = noteCard(page, 'Wi-Fi and door codes');
	await expect(card).toContainText('Preview hidden');
	// The title still reads; only the body is blurred.
	await expect(card.getByText('Wi-Fi and door codes')).toBeVisible();
	await expect(card.locator('[data-secret-content]')).toHaveCSS('filter', /blur/);
});

test('a checked row dims its text and tokens, not the whole row', async ({ page }) => {
	await openEmptyApp(page);
	await createNote(page, 'Dimmed', '[ ] milk `oat`\n[ ] eggs');
	await noteCard(page, 'Dimmed').click();
	const sheet = editor(page);
	const toggle = sheet.getByRole('checkbox', { name: 'Toggle item' }).first();
	await toggle.click();
	await expect(toggle).toBeChecked();

	const colour = (target: Locator) => target.evaluate((element) => getComputedStyle(element).color);
	// A colour token as this note's surface resolves it.
	const resolve = (token: string) =>
		sheet.evaluate((element, token) => {
			const probe = document.createElement('span');
			probe.style.color = `var(${token})`;
			element.append(probe);
			const value = getComputedStyle(probe).color;
			probe.remove();
			return value;
		}, token);
	const muted = await resolve('--colors-scrapscache-text-muted');
	const lines = sheet.locator('[data-line-text]');
	await expect(lines).toHaveCount(2);
	const checked = lines.first();
	expect(await colour(checked)).toBe(muted);
	expect(await colour(checked.locator('.markdown-token-code'))).toBe(muted);
	expect(await colour(lines.last())).not.toBe(muted);
	// Opacity would also wash out a selection dragged across the row.
	await expect(checked).toHaveCSS('opacity', '1');
	await expect(checked).toHaveCSS('text-decoration-line', 'line-through');

	// The find bar's current match keeps its own colour on a checked line.
	await sheet.locator('[data-body-editor]').press('ControlOrMeta+f');
	await sheet.getByRole('textbox', { name: 'Find', exact: true }).fill('oat');
	await expect(sheet.locator('[data-editor-find-count]')).toHaveText('1 of 1');
	const currentMatch = await checked.evaluate(
		(element) => getComputedStyle(element, '::highlight(note-find-current)').backgroundColor
	);
	expect(currentMatch).toBe(await resolve('--colors-scrapscache-warning'));

	await sheet.getByRole('button', { name: 'Close note' }).click();
	const cardLine = noteCard(page, 'Dimmed').locator('[data-check-line="0"] > span').last();
	expect(await colour(cardLine)).toBe(muted);
	expect(await colour(cardLine.locator('.markdown-token-code'))).toBe(muted);
});

test('pin, archive, trash and restore move a note between views', async ({ page }) => {
	await openEmptyApp(page);
	await createNote(page, 'Travelling note');

	await quickAction(noteCard(page, 'Travelling note'), 'Pin to top');
	await expect(page.getByRole('heading', { name: 'Pinned' })).toBeVisible();

	await quickAction(noteCard(page, 'Travelling note'), 'Archive');
	await expect(page.getByRole('status')).toContainText('Note archived');
	await expect(noteCard(page, 'Travelling note')).toBeHidden();

	await loadView(page, '/archive');
	await expect(noteCard(page, 'Travelling note')).toBeVisible();
	await quickAction(noteCard(page, 'Travelling note'), 'Restore');
	await expect(page.getByRole('status')).toContainText('Note restored');
	await expect(noteCard(page, 'Travelling note')).toBeHidden();

	// Undo puts it back in the archive, the list it was taken from.
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(noteCard(page, 'Travelling note')).toBeVisible();
	await quickAction(noteCard(page, 'Travelling note'), 'Restore');
	await expect(noteCard(page, 'Travelling note')).toBeHidden();

	await loadView(page, '/');
	await quickAction(noteCard(page, 'Travelling note'), 'Move to trash');
	await expect(page.getByRole('status')).toContainText('Moved to trash');
	await expect(noteCard(page, 'Travelling note')).toBeHidden();

	await loadView(page, '/trash');
	await expect(noteCard(page, 'Travelling note')).toBeVisible();
	await quickAction(noteCard(page, 'Travelling note'), 'Restore');
	await expect(page.getByRole('status')).toContainText('Note restored');
	await expect(noteCard(page, 'Travelling note')).toBeHidden();

	await loadView(page, '/');
	await expect(noteCard(page, 'Travelling note')).toBeVisible();
});

test('picking cards turns the top bar into an action bar that works on all of them', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'First');
	await createNote(page, 'Second');
	await createNote(page, 'Third');

	// The checks stay hidden until a selection starts from a card's "…" menu.
	const title = noteCard(page, 'Third').getByRole('heading', { name: 'Third' });
	const titleBefore = await title.boundingBox();
	await expect(page.getByRole('checkbox', { name: 'Select First' })).toHaveCSS('opacity', '0');
	await quickAction(noteCard(page, 'First'), 'Select');
	const bar = page.getByRole('toolbar', { name: 'Selected notes' });
	await expect(bar).toContainText('1 selected');
	// Opening a selection moves nothing on the cards: the checks hang over their corners.
	expect(await title.boundingBox()).toEqual(titleBefore);
	await expect(page.getByRole('checkbox', { name: 'Select Third' })).toHaveCSS('opacity', '1');
	// With a selection open, a click on another card picks it rather than opening it.
	await noteCard(page, 'Second').click();
	await expect(bar).toContainText('2 selected');
	await expect(editor(page)).toBeHidden();

	await bar.getByRole('button', { name: 'Archive' }).click();
	await expect(page.getByRole('status')).toContainText('2 notes archived');
	await expect(noteCard(page, 'First')).toBeHidden();
	await expect(noteCard(page, 'Second')).toBeHidden();
	await expect(noteCard(page, 'Third')).toBeVisible();
	await expect(bar).toHaveCount(0);

	// One undo brings both back.
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(noteCard(page, 'First')).toBeVisible();
	await expect(noteCard(page, 'Second')).toBeVisible();
});

test('every action on picked cards is on screen, however narrow it is or large its text', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'First');
	const bar = page.getByRole('toolbar', { name: 'Selected notes' });
	const expectOnScreen = async () => {
		for (const [width, text] of [
			[320, ''],
			[320, '22.857px'],
			[768, '22.857px']
		] as const) {
			await page.setViewportSize({ width, height: 640 });
			await page.evaluate((size) => (document.documentElement.style.fontSize = size), text);
			for (const button of await bar.getByRole('button').all())
				await expect(button, `${width} px`).toBeInViewport({ ratio: 1 });
		}
		await page.evaluate(() => (document.documentElement.style.fontSize = ''));
	};

	await quickAction(noteCard(page, 'First'), 'Select');
	await expectOnScreen();
	await bar.getByRole('button', { name: 'Move to trash' }).click();

	await loadView(page, '/trash');
	await quickAction(noteCard(page, 'First'), 'Select');
	await bar.getByRole('button', { name: 'Delete forever' }).click();
	await expect(bar.getByRole('button', { name: 'Keep' })).toBeVisible();
	await expectOnScreen();
});

test('search narrows the feed to matching notes', async ({ page }) => {
	await openEmptyApp(page);
	await createNote(page, 'Apples', 'Fruit for the week');
	await createNote(page, 'Bolts', 'Hardware for the shelf');

	const search = await openTopbarSearch(page);
	await search.fill('shelf');
	await expect(noteCard(page, 'Bolts')).toBeVisible();
	await expect(noteCard(page, 'Apples')).toBeHidden();

	await search.fill('nothing like this');
	await expect(page.getByText('No notes match “nothing like this”', { exact: true })).toBeVisible();

	await page.getByRole('button', { name: 'Close search' }).click();
	await expect(noteCard(page, 'Apples')).toBeVisible();
	await expect(noteCard(page, 'Bolts')).toBeVisible();
	// Leaving search mode brings the note bar back and moves focus to the Search button.
	await expect(page.getByRole('button', { name: 'Search notes', exact: true })).toBeFocused();
});

test('extra cursors look like the native caret and selection', async ({ page }) => {
	await openEmptyApp(page);
	await composerPrompt(page).click();
	const body = composer(page).getByRole('textbox', { name: 'Note body' });
	await body.pressSequentially('cat cat cat');
	await page.keyboard.press('Home');
	// Mod+D selects the word, then adds the next match as an extra cursor.
	await page.keyboard.press('ControlOrMeta+d');
	await page.keyboard.press('ControlOrMeta+d');

	const caret = body.locator('..').locator('[data-extra-cursors] > span');
	await expect(caret).toHaveCount(1);
	const look = await caret.evaluate((mark) => {
		const editor = mark.closest('[data-extra-cursors]')!.previousElementSibling as HTMLElement;
		const line = editor.querySelector('[data-line-text]')!;
		const probe = document.createElement('span');
		probe.style.background = 'var(--colors-scrapscache-selection)';
		document.body.append(probe);
		const token = getComputedStyle(probe).backgroundColor;
		probe.remove();
		const style = getComputedStyle(mark);
		return {
			width: style.width,
			caret: style.backgroundColor,
			nativeCaret: getComputedStyle(editor).caretColor,
			blink: style.animationName,
			selection: getComputedStyle(line, '::selection').backgroundColor,
			token
		};
	});
	expect(look.width).toBe('1px');
	expect(look.caret).toBe(look.nativeCaret);
	expect(look.blink).toContain('caretBlink');
	expect(look.selection).toBe(look.token);
});

/** The open composer holding a paragraph, a one-line code block and a paragraph. */
async function composeCodeNote(page: Page): Promise<Locator> {
	await openEmptyApp(page);
	await composerPrompt(page).click();
	const body = composer(page).getByRole('textbox', { name: 'Note body' });
	await body.click();
	await page.keyboard.type('above');
	await page.keyboard.press('Enter');
	await page.keyboard.type('```js');
	await page.keyboard.press('Enter');
	await page.keyboard.type('const a = 1;');
	await page.keyboard.press('ControlOrMeta+Enter');
	await page.keyboard.type('below');
	return body;
}

test('a selection across a code fence boundary leaves the block whole', async ({ page }) => {
	const body = await composeCodeNote(page);
	const block = body.locator('[data-markdown-editor-code-block]');
	const code = body.locator('[data-markdown-code-line]');

	// One step right from the end of the paragraph selects only the line break before the opening fence.
	await body.getByText('above', { exact: true }).click();
	await page.keyboard.press('End');
	await page.keyboard.press('Shift+ArrowRight');
	await page.keyboard.press('Backspace');
	await expect(block).toHaveCount(1);
	await expect(code).toHaveText(['const a = 1;']);

	// And one step right from the end of the code selects only the line break before the closing fence.
	await code.click();
	await page.keyboard.press('End');
	await page.keyboard.press('Shift+ArrowRight');
	await page.keyboard.press('Backspace');
	await expect(block).toHaveCount(1);
	// The paragraph below is still a paragraph: a lost fence would have made it code.
	await expect(code).toHaveText(['const a = 1;']);
});

test('deleting the line above a code block leaves the caret on the opening fence', async ({
	page
}) => {
	const body = await composeCodeNote(page);

	await body.getByText('above', { exact: true }).click({ clickCount: 3 });
	await page.keyboard.press('Backspace');

	await expect(body.locator('[data-line-text]')).toHaveText([
		'```js',
		'const a = 1;',
		'```',
		'below'
	]);
	await expect(body.locator('[data-markdown-editor-code-block]')).toHaveCount(1);
	await expect(body.locator('[data-editor-line]:visible').filter({ hasText: '```' })).toHaveCount(
		2
	);
	await page.keyboard.press('ArrowDown');
	await page.keyboard.type('X');
	await expect(body.locator('[data-markdown-code-line]')).toHaveText(['Xconst a = 1;']);
});

test('text pasted into a composer row lands once, even when it redraws the row', async ({
	page
}) => {
	await openEmptyApp(page);
	await composerPrompt(page).click();
	const body = composer(page).getByRole('textbox', { name: 'Note body' });
	await body.click();
	await page.keyboard.type('abc');

	// Inline code turns the plain row into a Markdown row, so the row is drawn anew.
	await body.locator('[data-line-text]').evaluate((row) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', '`x`');
		row.dispatchEvent(
			new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData })
		);
	});

	await expect(body.locator('[data-line-text]')).toHaveText(['abc`x`']);
});

test('search filters narrow the feed, matches are marked, and a miss offers a new note', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'Lisbon trip', 'Tram 28 early, before the crowds');
	await createNote(page, 'Porto', 'Port wine by the river');

	const search = await openTopbarSearch(page);
	await search.fill('tram');
	await expect(noteCard(page, 'Lisbon trip')).toBeVisible();
	await expect(page.getByRole('article')).toHaveCount(1);
	// Why it matched: the query's text is marked in the card.
	await expect(noteCard(page, 'Lisbon trip').locator('mark')).toHaveText('Tram');

	// A filter that leaves nothing says so; clearing the filters brings the match back.
	const searchBox = page.locator('header').first().getByRole('search');
	await searchBox.getByRole('button', { name: 'Filters', exact: true }).click();
	const filtersPanel = page.getByRole('menu', { name: 'Filters' });
	await filtersPanel.getByRole('menuitemcheckbox', { name: 'Blue', exact: true }).click();
	await expect(filtersPanel).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(filtersPanel).toHaveCount(0);
	const activeFilters = searchBox.getByRole('button', { name: 'Filters: 1 on', exact: true });
	await expect(activeFilters).toBeVisible();
	await expect(activeFilters).toHaveAttribute('data-set', '');
	await expect(page.getByText('No notes match “tram” with these filters')).toBeVisible();
	await page.getByRole('button', { name: 'Clear filters' }).click();
	await expect(noteCard(page, 'Lisbon trip')).toBeVisible();

	// A miss offers the query as a new note's title, written in the composer.
	await search.fill('retro');
	await page.getByRole('button', { name: 'Create a note titled “retro”' }).click();
	await expect(composer(page).getByPlaceholder('Title', { exact: true })).toHaveValue('retro');
	await expect(composer(page).getByRole('textbox', { name: 'Note body' })).toBeFocused();
	await expect(search).toBeHidden();
});

test('a card shows its … on hover and no edited time', async ({ page }) => {
	await openEmptyApp(page);
	await createNote(page, 'Quiet card', 'Nothing else');
	const card = noteCard(page, 'Quiet card');
	const actions = card.getByRole('button', { name: 'Note actions' });
	await page.mouse.move(1, 1);
	await expect(actions).toHaveCSS('opacity', '0');
	await card.hover();
	await expect(actions).toHaveCSS('opacity', '1');
	// The created or edited time is the open note's, not the card's.
	await expect(card).not.toContainText(/Edited|Created/);
});

test('a click outside the … menu closes it and still opens the note under the pointer', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'Under the pointer');
	await createNote(page, 'With a menu');
	await noteCard(page, 'With a menu').click({ button: 'right' });
	await expect(page.getByRole('menu', { name: 'Note actions' })).toBeVisible();

	// A real hit test: the menu's app-wide frame must not take the click.
	await noteCard(page, 'Under the pointer').click();
	await expect(page.getByRole('menu', { name: 'Note actions' })).toHaveCount(0);
	await expect(editor(page)).toBeVisible();
	await expect(editor(page).getByPlaceholder('Title')).toHaveValue('Under the pointer');
});

test.describe('on a touch screen', () => {
	test.use({ hasTouch: true });

	test('a card always shows its … , since a touch screen has no hover', async ({ page }) => {
		await openEmptyApp(page);
		await createNote(page, 'Touch card');
		await expect(
			noteCard(page, 'Touch card').getByRole('button', { name: 'Note actions' })
		).toHaveCSS('opacity', '1');
	});

	test('the arrow replaces only the empty checkbox and keeps the text aligned after typing', async ({
		page
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await openEmptyApp(page);
		await createNote(page, 'Task levels', '[ ] Parent\nOther');
		await noteCard(page, 'Task levels').tap();
		const sheet = editor(page);
		const rows = sheet.locator('[data-task-row]');
		const parent = rows.first().locator('[data-line-text]');
		await parent.tap();
		await page.keyboard.press('End');
		await page.keyboard.press('Enter');
		const draft = rows.nth(1);
		const indent = draft.getByRole('button', { name: 'Make sub-task' });
		await expect(indent).toBeVisible();
		await expect(draft.locator('[data-placeholder]')).toHaveCount(0);
		await expect(draft.getByRole('checkbox')).toHaveCount(0);
		await indent.tap();
		const outdent = draft.getByRole('button', { name: 'Make top-level task' });
		await outdent.tap();
		await indent.tap();
		await expect(sheet.locator('[data-body-editor]')).toBeFocused();
		const before = await draft.locator('[data-line-text]').boundingBox();
		await page.keyboard.type('child');
		await expect(draft.locator('[data-line-text]')).toHaveText('child');
		await expect(draft.locator('[data-line-text]')).toHaveJSProperty('textContent', 'child');
		expect((await draft.locator('[data-line-text]').boundingBox())!.x).toBeCloseTo(before!.x, 0);
		const child = draft.getByRole('checkbox', { name: 'Toggle sub-task' });
		expect((await child.boundingBox())!.x).toBeCloseTo((await parent.boundingBox())!.x, 0);
		await page.keyboard.press('Enter');
		await expect(sheet.locator('[data-task-level]')).toHaveCount(1);
		await page.evaluate(() => document.documentElement.classList.add('keyboard-open'));
		await sheet.getByRole('button', { name: 'Hide keyboard' }).tap();
		await expect(sheet.locator('[data-task-level]')).toHaveCount(0);
		await expect(rows).toHaveCount(3);
		await rows.last().locator('[data-line-text]').tap();
		await expect(rows.last()).toHaveAttribute('data-focus-group', '');
	});

	test('swiping existing tasks works with the keyboard closed and leaves checkboxes usable', async ({
		page,
		browserName
	}) => {
		test.skip(browserName !== 'chromium', 'Touch injection uses the Chromium protocol');
		await openEmptyApp(page);
		await createNote(page, 'Task swipes', '[ ] Parent\nChild');
		await noteCard(page, 'Task swipes').tap();
		const sheet = editor(page);
		const row = sheet.locator('[data-task-row]').last();
		const touch = await page.context().newCDPSession(page);
		const swipe = async (delta: number) => {
			const box = (await row.locator('[data-line-text]').boundingBox())!;
			const at = (offset: number) => [
				{ x: box.x + box.width / 2 + offset, y: box.y + box.height / 2, id: 1 }
			];
			await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
			for (let step = 1; step <= 5; step++)
				await touch.send('Input.dispatchTouchEvent', {
					type: 'touchMove',
					touchPoints: at((delta * step) / 5)
				});
			await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		};
		await swipe(70);
		await expect(row.getByRole('checkbox')).toHaveAccessibleName('Toggle sub-task');
		await expect(sheet.locator('[data-body-editor]')).not.toBeFocused();
		await swipe(-70);
		await expect(row.getByRole('checkbox')).toHaveAccessibleName('Toggle item');
		await row.getByRole('checkbox').tap();
		await expect(row.getByRole('checkbox')).toBeChecked();
		await expect(sheet.locator('[data-body-editor]')).not.toBeFocused();
	});

	test('settings rows and segments keep their touch sizes at any width, and the popover scrolls', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1024, height: 700 });
		await openEmptyApp(page);
		await page.getByRole('button', { name: 'Settings', exact: true }).click();
		const row = page.getByRole('menuitem', { name: 'Back up notes…' });
		const segment = page.getByRole('menuitemradio', { name: 'Dark', exact: true });
		// A tablet or a phone on its side is a coarse pointer wider than a phone. The
		// half-pixel allows for rem rounding. The popover scales in as it opens, so the
		// boxes are polled until the animation has settled rather than read once.
		await expect.poll(async () => (await row.boundingBox())!.height).toBeGreaterThanOrEqual(47.5);
		await expect
			.poll(async () => (await segment.boundingBox())!.height)
			.toBeGreaterThanOrEqual(43.5);
		await page.keyboard.press('Escape');

		// A short viewport: the popover scrolls inside the frame rather than being cut by it.
		await page.setViewportSize({ width: 1024, height: 380 });
		await page.getByRole('button', { name: 'Settings', exact: true }).click();
		const last = page.getByRole('menuitem', { name: 'Support' });
		await last.scrollIntoViewIfNeeded();
		await expect(last).toBeInViewport();
	});

	test('the tap that closes the quick actions does not open the note under it', async ({
		page
	}) => {
		await openEmptyApp(page);
		await createNote(page, 'Under the finger');
		await createNote(page, 'With quick actions');
		await noteCard(page, 'With quick actions').click({ button: 'right' });
		await expect(page.getByRole('menu', { name: 'Note actions' })).toBeVisible();

		const target = await noteCard(page, 'Under the finger').boundingBox();
		const tap = () =>
			page.touchscreen.tap(target!.x + target!.width / 2, target!.y + target!.height / 2);
		await tap();
		await expect(page.getByRole('menu', { name: 'Note actions' })).toHaveCount(0);
		await expect(editor(page)).toBeHidden();

		// Only the dismissing tap is swallowed: the next one opens the note.
		await tap();
		await expect(editor(page)).toBeVisible();
	});
});

test('a search shows the same notes on every screen, under Notes, Archive and Trash', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'Other', 'River');
	await createNote(page, 'Tram day', 'Lisbon');
	await quickAction(noteCard(page, 'Tram day'), 'Add label…');
	const labels = page.getByRole('dialog').filter({ hasText: 'Labels' });
	await labels.getByPlaceholder('Search or create a label…').fill('Work');
	await labels.getByRole('button', { name: 'Create label' }).click();
	await labels.getByRole('button', { name: 'Done' }).click();
	await createNote(page, 'Old tram tickets', 'Lisbon');
	await quickAction(noteCard(page, 'Old tram tickets'), 'Archive');
	await expect(noteCard(page, 'Old tram tickets')).toBeHidden();
	await createNote(page, 'Tram strike', 'Lisbon');
	await quickAction(noteCard(page, 'Tram strike'), 'Move to trash');
	await expect(noteCard(page, 'Tram strike')).toBeHidden();

	const nav = page.getByRole('navigation', { name: 'Main navigation' });
	const bar = page.locator('header').first().getByRole('search');
	const results = page.locator('[data-search-results]');
	/** What each screen shows of its own; it goes while the search is on and comes back after. */
	const screens = {
		Notes: noteCard(page, 'Other'),
		Work: page.getByRole('heading', { level: 1, name: 'Work' }),
		Reminders: page.locator('[data-reminders-view]'),
		Kanban: page.locator('.kanban-columns'),
		Archive: noteCard(page, 'Old tram tickets'),
		Trash: page.getByRole('button', { name: 'Empty trash' })
	};
	const boxes: unknown[] = [];
	for (const [name, own] of Object.entries(screens)) {
		await (
			name === 'Work'
				? page.getByRole('region', { name: 'Labels' }).getByRole('button', { name })
				: nav.getByRole('button', { name, exact: true })
		)
			.first()
			.click();
		await expect(own).toBeVisible();
		const path = { Notes: /\/$/, Work: /\/label\// }[name] ?? `/${name.toLowerCase()}`;
		await expect(page).toHaveURL(path);
		if (['Notes', 'Work', 'Reminders'].includes(name)) await openTopbarSearch(page);
		const field = bar.getByRole('searchbox', { name: 'Search notes' });
		await field.fill('tram');
		for (const [place, title] of [
			['Notes', 'Tram day'],
			['Archive', 'Old tram tickets'],
			['Trash', 'Tram strike']
		] as const) {
			const section = results.getByRole('region', { name: place });
			await expect(section.getByRole('article')).toHaveCount(1);
			await expect(section.getByRole('article')).toContainText(title);
		}
		await expect(results.getByRole('article')).toHaveCount(3);
		if (name !== 'Archive') await expect(own).toBeHidden();
		await expect(page).toHaveURL(path);
		await page.evaluate(() =>
			Promise.allSettled(document.getAnimations().map((animation) => animation.finished))
		);
		boxes.push(
			await results
				.getByRole('article')
				.evaluateAll((cards) => cards.map((card) => JSON.stringify(card.getBoundingClientRect())))
		);

		await field.press('Escape');
		await expect(results).toHaveCount(0);
		await expect(own).toBeVisible();
	}
	for (const box of boxes) expect(box).toEqual(boxes[0]);
});

test('a search starts at its top, and the notes come back where they were scrolled', async ({
	page
}) => {
	await page.setViewportSize({ width: 800, height: 420 });
	await openEmptyApp(page);
	for (let index = 1; index <= 9; index++)
		await createNote(page, `Note ${index}`, 'one\ntwo\nthree\nfour\nfive');
	const feed = page.getByRole('main');
	await feed.evaluate((el) => el.scrollTo(0, 200));
	await expect.poll(() => feed.evaluate((el) => el.scrollTop)).toBe(200);

	for (const query of ['three', 'four']) {
		const search = await openTopbarSearch(page);
		await search.fill(query);
		await expect(page.locator('[data-search-results]')).toBeVisible();
		await expect.poll(() => feed.evaluate((el) => el.scrollTop)).toBe(0);
		await feed.evaluate((el) => el.scrollTo(0, 120));
		await expect.poll(() => feed.evaluate((el) => el.scrollTop)).toBe(120);
		// By key: the next click on Search, in the same place, would count as a double click.
		await page.getByRole('button', { name: 'Close search' }).press('Enter');
		await expect(page.locator('[data-search-results]')).toHaveCount(0);
		await expect.poll(() => feed.evaluate((el) => el.scrollTop)).toBe(200);
	}
});

test('a note started from a search takes no label or reminder from the view under it', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'Tagged note');
	await quickAction(noteCard(page, 'Tagged note'), 'Add label…');
	const labels = page.getByRole('dialog').filter({ hasText: 'Labels' });
	await labels.getByPlaceholder('Search or create a label…').fill('Work');
	await labels.getByRole('button', { name: 'Create label' }).click();
	await labels.getByRole('button', { name: 'Done' }).click();

	const places = {
		label: page.getByRole('region', { name: 'Labels' }).getByRole('button', { name: 'Work' }),
		reminders: page
			.getByRole('navigation', { name: 'Main navigation' })
			.getByRole('button', { name: 'Reminders' }),
		kanban: page
			.getByRole('navigation', { name: 'Main navigation' })
			.getByRole('button', { name: 'Kanban' })
	};
	const bar = page.locator('header').first().getByRole('search');
	for (const [view, link] of Object.entries(places)) {
		await link.first().click();
		if (view !== 'kanban') await openTopbarSearch(page);
		await bar.getByRole('searchbox').fill(`from ${view}`);
		await page.getByRole('button', { name: `Create a note titled “from ${view}”` }).click();
		await expect(page.getByPlaceholder('Title', { exact: true })).toHaveValue(`from ${view}`);
		await page.keyboard.press('Escape');
		await expect(page.getByPlaceholder('Title', { exact: true })).toHaveCount(0);
	}

	await page
		.getByRole('navigation', { name: 'Main navigation' })
		.getByRole('button', { name: 'Notes' })
		.click();
	for (const view of Object.keys(places)) {
		const card = noteCard(page, `from ${view}`);
		await expect(card).toBeVisible();
		await expect(card).not.toContainText('Work');
	}
	// None of them has a reminder.
	await places.reminders.click();
	await expect(page.getByText('Create a note, then add a reminder')).toBeVisible();
});

test('a query typed on a wide window goes when the window narrows to a phone', async ({ page }) => {
	await page.setViewportSize({ width: 1024, height: 700 });
	await openEmptyApp(page);
	await createNote(page, 'Groceries');
	await createNote(page, 'Reading list');
	const search = await openTopbarSearch(page);
	await search.fill('Groceries');
	await expect(noteCard(page, 'Reading list')).toBeHidden();

	// A phone searches in the palette: its bar has no field to show the query or clear it.
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(page.getByRole('searchbox')).toHaveCount(0);
	await expect(noteCard(page, 'Reading list')).toBeVisible();
});

test('the palette finds notes in every place, labels and actions from the keyboard', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'Tram day', 'Tram 28 early');
	await createNote(page, 'Old tram tickets', 'Lisbon');
	await quickAction(noteCard(page, 'Old tram tickets'), 'Archive');
	await expect(noteCard(page, 'Old tram tickets')).toBeHidden();

	await page.keyboard.press('ControlOrMeta+k');
	const palette = page.getByRole('dialog', { name: 'Search notes, labels and actions' });
	const field = palette.getByRole('combobox', { name: 'Search notes, labels and actions' });
	await expect(field).toBeFocused();
	await field.fill('tram');
	const notes = palette.getByRole('group', { name: 'Notes' }).getByRole('option');
	await expect(notes).toHaveCount(2);
	await expect(notes.nth(0)).toContainText('Tram day');
	await expect(notes.nth(1)).toContainText('Old tram tickets');
	await expect(notes.nth(1)).toContainText('Archived');

	// The archived note opens from here, though Notes does not list it.
	await page.keyboard.press('ArrowDown');
	await expect(notes.nth(1)).toHaveAttribute('aria-selected', 'true');
	await page.keyboard.press('Enter');
	await expect(palette).toBeHidden();
	await expect(editor(page).getByRole('textbox', { name: 'Title' })).toHaveValue(
		'Old tram tickets'
	);
	await page.keyboard.press('Escape');
	await expect(editor(page)).toBeHidden();

	// The note opened last leads the list when nothing is typed; an action goes places.
	await page.keyboard.press('ControlOrMeta+k');
	await expect(
		palette.getByRole('group', { name: 'Recent' }).getByRole('option').first()
	).toContainText('Old tram tickets');
	await field.fill('trash');
	await palette.getByRole('option', { name: /Go to Trash/ }).click();
	await expect(page).toHaveURL(/\/trash$/);
	// Views without a composer keep the plain search field without a palette button; the keyboard shortcut opens the palette.
	await expect(
		page.getByRole('search').getByRole('button', { name: 'Search notes, labels and actions' })
	).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+k');
	await expect(palette).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(palette).toBeHidden();
});

test.describe('on a phone', () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

	test('the Labels screen keeps Archive and Trash where they are when the keyboard comes', async ({
		page
	}) => {
		await openEmptyApp(page);
		await page
			.getByRole('navigation', { name: 'Main', exact: true })
			.getByRole('button', { name: 'Labels' })
			.click();
		const archive = page
			.getByRole('navigation', { name: 'Archive and Trash' })
			.getByText('Archive');
		await expect(archive).toBeVisible();
		const before = (await archive.boundingBox())!.y;
		// The keyboard, as the viewport code reports it: the room the feed keeps clear
		// for an overlaid keyboard must not lift the screen's foot.
		await page.evaluate(() =>
			document.documentElement.style.setProperty('--app-keyboard-bottom', '300px')
		);
		await page.waitForTimeout(100);
		expect((await archive.boundingBox())!.y).toBe(before);
		await page.evaluate(() =>
			document.documentElement.style.removeProperty('--app-keyboard-bottom')
		);
	});

	test('a composer taller than the room above the keyboard stays clear of it', async ({ page }) => {
		await openEmptyApp(page);
		await composerPrompt(page).click();
		const bar = composer(page);
		const body = bar.getByRole('textbox', { name: 'Note body' });
		await body.click();
		await body.pressSequentially(
			Array.from({ length: 14 }, (_, line) => `Line ${line + 1}`).join('\n')
		);
		// The keyboard, as the viewport code reports it: measured up from the feed's foot.
		await page.evaluate(() => {
			document.documentElement.classList.add('keyboard-open');
			document.documentElement.style.setProperty('--app-keyboard-bottom', '420px');
		});
		const feedBox = (await page.getByRole('main').boundingBox())!;
		const keyboardTop = feedBox.y + feedBox.height - 420;
		// The sheet ends above the keys and its text scrolls inside it: nothing to scroll clear.
		const done = (await bar.getByRole('button', { name: 'Done', exact: true }).boundingBox())!;
		expect(done.y + done.height).toBeLessThanOrEqual(keyboardTop);
	});

	test('the notes keep their scroll place across a visit to Labels', async ({ page }) => {
		await openEmptyApp(page);
		const feed = page.getByRole('main');
		const scrolls = () =>
			feed.evaluate((element) => element.scrollHeight > element.clientHeight + 200);
		for (let count = 1; count <= 16 && !(await scrolls()); count += 1) {
			await createNote(page, `Card ${count}`, 'One\nTwo\nThree\nFour\nFive');
		}
		expect(await scrolls()).toBe(true);
		await feed.evaluate((element) => element.scrollTo({ top: 200, behavior: 'instant' }));
		await expect.poll(() => feed.evaluate((element) => element.scrollTop)).toBe(200);

		const tabs = page.getByRole('navigation', { name: 'Main' });
		await tabs.getByRole('button', { name: 'Labels' }).click();
		await expect(page.locator('[data-view-title]')).toHaveText('Labels');
		await tabs.getByRole('button', { name: 'Notes' }).click();
		await expect(page.locator('[data-view-title]')).toHaveCount(0);
		await expect(composerPrompt(page)).toBeVisible();
		await expect.poll(() => feed.evaluate((element) => element.scrollTop)).toBe(200);
	});

	test('a full-page note leaves no tab bar strip under it', async ({ page }) => {
		await openEmptyApp(page);
		await createNote(page, 'Tram day', 'Tram 28 early');
		const strip = page.locator('[data-tabbar-safe-area]');
		await expect(strip).toHaveCSS('display', 'block');

		await noteCard(page, 'Tram day').click();
		await editor(page).getByRole('button', { name: 'Expand note' }).click();
		await expect(page.locator('html')).toHaveClass(/editor-expanded/);
		await expect(strip).toHaveCSS('display', 'none');

		await editor(page).getByRole('button', { name: 'Close note' }).click();
		await expect(strip).toHaveCSS('display', 'block');
	});

	test('the tab bar carries the places, Labels holds the labels with Archive and Trash, and Search opens the palette', async ({
		page
	}) => {
		await openEmptyApp(page);
		await createNote(page, 'Tram day', 'Tram 28 early');
		await createNote(page, 'Quiet', 'Nothing here');
		const tabs = page.getByRole('navigation', { name: 'Main' });
		await expect(tabs.getByRole('button')).toHaveText([
			'Notes',
			'Reminders',
			'Kanban',
			'Labels',
			'Search'
		]);
		await expect(tabs.getByRole('button', { name: 'Notes' })).toHaveAttribute(
			'aria-current',
			'page'
		);
		// The hamburger and the field are gone from the top bar; Notes puts the composer there instead of a title.
		await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toHaveCount(0);
		await expect(page.getByRole('searchbox')).toHaveCount(0);
		await expect(page.locator('[data-view-title]')).toHaveCount(0);

		// The composer lives in the top bar; there is no composer in main and no floating new-note button.
		await expect(page.locator('header [data-note-composer]')).toBeVisible();
		await expect(page.locator('main [data-note-composer]')).toHaveCount(0);
		await expect(composerPrompt(page)).toBeVisible();
		await expect(page.getByRole('button', { name: 'New note' })).toHaveCount(0);

		// The bar's surface runs the full width of the screen behind the app frame, so
		// on a phone with a side status bar (iPhone Duo folded) it reads edge to edge.
		const bleed = await page.locator('[data-tabbar-safe-area]').boundingBox();
		const barBox = await tabs.boundingBox();
		expect(bleed!.x).toBe(0);
		expect(bleed!.width).toBe(390);
		expect(Math.round(bleed!.y)).toBe(Math.round(barBox!.y));

		await tabs.getByRole('button', { name: 'Reminders' }).click();
		await expect(page).toHaveURL(/\/reminders$/);
		await expect(tabs.getByRole('button', { name: 'Reminders' })).toHaveAttribute(
			'aria-current',
			'page'
		);
		await expect(page.locator('[data-view-title]')).toHaveCount(0);
		await expect(composerPrompt(page)).toHaveText('Take a note for today…');

		await tabs.getByRole('button', { name: 'Notes' }).click();
		// With a phone keyboard up (the viewport code marks the page), the tab bar goes,
		// so an open note's layer reaches the keyboard instead of stopping a tab bar's
		// height above it. Read in one step: the viewport code recomputes the mark on
		// any focus or scroll and would clear it.
		const withKeyboard = await page.evaluate(() => {
			const root = document.documentElement;
			const tabs = document.querySelector<HTMLElement>('[data-phone-tabs]')!;
			const float = document.querySelector<HTMLElement>('[data-app-float]')!;
			const read = () => ({
				tabs: getComputedStyle(tabs).display,
				floatGap: Math.round(
					document.querySelector('.app-viewport')!.getBoundingClientRect().bottom -
						float.getBoundingClientRect().bottom
				)
			});
			root.classList.add('keyboard-open');
			const up = read();
			root.classList.remove('keyboard-open');
			return { up, down: read() };
		});
		expect(withKeyboard.up).toEqual({ tabs: 'none', floatGap: 0 });
		expect(withKeyboard.down.tabs).toBe('flex');
		expect(withKeyboard.down.floatGap).toBeGreaterThan(40);

		// Search opens the palette over the whole screen.
		await tabs.getByRole('button', { name: 'Search' }).click();
		const palette = page.getByRole('dialog', { name: 'Search notes, labels and actions' });
		const field = palette.getByRole('combobox', { name: 'Search notes, labels and actions' });
		await expect(field).toBeFocused();
		// Measured once its opening animation settles.
		await expect.poll(async () => (await palette.boundingBox())?.width).toBe(390);
		expect((await palette.boundingBox())!.y).toBe(0);
		// An overlaid keyboard, as the viewport code reports it: the sheet ends above
		// the keys, so its last rows can scroll into sight. Read in one step, as above.
		const paletteBottom = await page.evaluate(() => {
			const root = document.documentElement;
			const sheet = document.querySelector('[role="dialog"][aria-label^="Search"]')!;
			root.style.setProperty('--app-keyboard-bottom', '300px');
			const up = sheet.getBoundingClientRect().bottom;
			root.style.setProperty('--app-keyboard-bottom', '0px');
			return { up, down: sheet.getBoundingClientRect().bottom };
		});
		expect(paletteBottom).toEqual({ up: 844 - 300, down: 844 });
		await field.fill('tram');
		await expect(palette.getByRole('option')).toHaveCount(1);
		await palette.getByRole('option', { name: /Tram day/ }).click();
		await expect(palette).toBeHidden();
		await expect(editor(page).getByRole('textbox', { name: 'Title' })).toHaveValue('Tram day');
		await editor(page).getByRole('button', { name: 'Close note' }).click();
		await tabs.getByRole('button', { name: 'Search' }).click();
		await palette.getByRole('button', { name: 'Close search' }).click();
		await expect(palette).toBeHidden();
		await tabs.getByRole('button', { name: 'Notes' }).click();
		// The bar is a compact 3.5 rem.
		expect((await tabs.boundingBox())!.height).toBeLessThanOrEqual(57);

		// More keeps the settings in the top bar.
		await page.getByRole('button', { name: 'More', exact: true }).click();
		await expect(page.getByRole('menuitem').first()).toContainText('Text and code');
		await expect(page.getByRole('menuitem', { name: 'Back up notes…' })).toBeVisible();
		await page.keyboard.press('Escape');

		// Labels is a place like the others: it sits between the bars, with Archive
		// and Trash under the labels, and the tab bar stays.
		await tabs.getByRole('button', { name: 'Labels' }).click();
		await expect(page.locator('[data-view-title]')).toHaveText('Labels');
		await expect(page.locator('[data-view-title]')).not.toHaveAttribute('aria-haspopup');
		await expect(page).toHaveTitle('Labels · Scraps Cache');
		await expect(tabs.getByRole('button', { name: 'Labels' })).toHaveAttribute(
			'aria-current',
			'page'
		);
		await expect(tabs).toBeInViewport({ ratio: 1 });
		const places = page.getByRole('navigation', { name: 'Archive and Trash' });
		await expect(places.getByRole('button')).toHaveText(['Archive', 'Trash']);
		await expect(places).toBeInViewport({ ratio: 1 });
		await places.getByRole('button', { name: 'Archive' }).click();
		await expect(page).toHaveURL(/\/archive$/);
		await expect(page.locator('[data-view-title]')).toHaveText('Archive');
		// Archive is reached from Labels, so Labels stays lit.
		await expect(tabs.getByRole('button', { name: 'Labels' })).toHaveAttribute(
			'aria-current',
			'page'
		);

		await tabs.getByRole('button', { name: 'Labels' }).click();
		await expect(page.getByRole('dialog', { name: 'Sidebar' })).toBeHidden();
		const labelsList = page.getByRole('region', { name: 'Labels' });
		await labelsList.getByRole('button', { name: 'New label' }).click();
		await page.keyboard.type('Errands');
		await page.keyboard.press('Enter');
		// A new label opens its notes and puts the screen away; the bar names the label.
		await expect(labelsList).toBeHidden();
		await expect(page.locator('[data-view-title]')).toHaveCount(0);
		await expect(composerPrompt(page)).toHaveText('Take a note in Errands…');

		// Another tab leaves the Labels screen for its own place.
		await tabs.getByRole('button', { name: 'Labels' }).click();
		await tabs.getByRole('button', { name: 'Kanban' }).click();
		await expect(page).toHaveURL(/\/kanban$/);
		await expect(page.locator('[data-view-title]')).toHaveText('Kanban');
		await expect(page.getByRole('region', { name: 'Labels' })).toBeHidden();
	});
});

test('a note is centered on a tall wide window, and fills a short one with no band above it', async ({
	page
}) => {
	await page.setViewportSize({ width: 1180, height: 900 });
	await openEmptyApp(page);
	await createNote(page, 'Fold', 'Landscape');
	await noteCard(page, 'Fold').click();
	const sheet = editor(page);
	const tall = (await sheet.boundingBox())!;
	// Centered at its 72% height, with room above and below.
	expect(tall.y).toBeGreaterThan(80);
	expect(900 - (tall.y + tall.height)).toBeGreaterThan(80);

	await page.setViewportSize({ width: 1180, height: 680 });
	await expect
		.poll(async () => (await sheet.boundingBox())!.y, { message: 'the card sits at the top' })
		.toBeLessThan(80);
	const short = (await sheet.boundingBox())!;
	expect(short.y + short.height).toBeGreaterThan(680 - 40);
});

test('on a phone the composer stays under the top bar while the feed scrolls', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 640 });
	await openEmptyApp(page);
	const feed = page.getByRole('main');
	const scrolls = () => feed.evaluate((element) => element.scrollHeight > element.clientHeight);
	for (let count = 1; count <= 12 && !(await scrolls()); count += 1) {
		await createNote(page, `Card ${count}`, 'One\nTwo\nThree\nFour\nFive');
	}
	// The check means nothing unless the feed has an end to scroll to.
	expect(await scrolls()).toBe(true);

	const prompt = composerPrompt(page);
	const restingTop = (await prompt.boundingBox())!.y;
	await feed.evaluate((element) =>
		element.scrollTo({ top: element.scrollHeight, behavior: 'instant' })
	);
	expect(await feed.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
	expect((await prompt.boundingBox())!.y).toBe(restingTop);
	await expect(prompt).toBeInViewport();
});

// iPhone Duo keeps its status bar in a column down one side, folded or open. Chromium
// emulates that column through the DevTools safe-area override, which the viewport code
// reads as the real device's inset.
test.describe('in iPhone Duo’s side column', () => {
	const column = DUO_COLUMN_INSETS;
	const openWithColumn = (page: Page, side: 'left' | 'right' = 'right') =>
		openWithSideColumn(page, side);

	/**
	 * The column's stack: New note, sync and settings as circles, then the places in
	 * one pill, icons alone, gathered at the column's bottom, clear of what iOS draws at
	 * its top. Search is the bar's field, so the pill has no Search of its own, and New
	 * note stands in for the composer, which the feed does not show here.
	 */
	async function expectRailInColumn(page: Page, viewport: { width: number; height: number }) {
		const stack = page.locator('[data-column-stack]');
		const box = (await stack.boundingBox())!;
		expect(box.x).toBe(viewport.width - column.right);
		expect(box.width).toBe(column.right);
		const rail = page.getByRole('navigation', { name: 'Main', exact: true });
		await expect(rail).not.toHaveAttribute('data-phone-tabs');
		const pill = (await rail.boundingBox())!;
		expect(pill.x).toBeGreaterThanOrEqual(box.x);
		expect(pill.x + pill.width).toBeLessThanOrEqual(box.x + box.width);
		const tabs = rail.getByRole('button');
		await expect(tabs).toHaveText(['Notes', 'Reminders', 'Kanban', 'Labels']);
		for (const tab of await tabs.all())
			await expect(tab.locator('span').last()).not.toBeInViewport();
		const last = (await tabs.last().boundingBox())!;
		// The pill sits at the bottom, not against it.
		expect(last.y + last.height).toBeLessThanOrEqual(viewport.height);
		expect(last.y + last.height).toBeGreaterThan(viewport.height - 56);
		const addButton = stack.getByRole('button', { name: 'New note' });
		const add = (await addButton.boundingBox())!;
		// The icon sits in the middle of its circle.
		const icon = (await addButton.locator('svg').boundingBox())!;
		expect(Math.abs(icon.x + icon.width / 2 - (add.x + add.width / 2))).toBeLessThanOrEqual(1);
		expect(Math.abs(icon.y + icon.height / 2 - (add.y + add.height / 2))).toBeLessThanOrEqual(1);
		expect(add.x).toBeGreaterThanOrEqual(box.x);
		expect(add.x + add.width).toBeLessThanOrEqual(box.x + box.width);
		// Without the app shell's report the stylesheet's floor keeps the stack under an
		// expanded Dynamic Island and the clock; New note heads it.
		expect(add.y).toBeGreaterThan(232);
		// Sync and settings stand between New note and the pill, inside the column.
		const sync = (await stack.getByRole('button', { name: /^Sync settings/ }).boundingBox())!;
		expect(sync.x).toBeGreaterThanOrEqual(box.x);
		expect(add.y + add.height).toBeLessThanOrEqual(sync.y);
		expect(sync.y + sync.height).toBeLessThanOrEqual(pill.y);
		await expect(composer(page)).toHaveCount(0);
	}

	test.describe('folded', () => {
		const viewport = { width: 417, height: 606 };
		test.use({ viewport, hasTouch: true });

		test('the tabs stand at the bottom of the column, and the bottom bar and its strip go', async ({
			page
		}) => {
			await openWithColumn(page);
			await expectRailInColumn(page, viewport);
			await expect(page.locator('[data-tabbar-safe-area]')).toHaveCSS('display', 'none');
			// The bar: the view name, then the search field; sync and More have gone into
			// the column, More under sync.
			const header = page.locator('header').first();
			await expect(header.getByRole('button', { name: /^Sync settings/ })).toHaveCount(0);
			const stack = page.locator('[data-column-stack]');
			const more = (await stack.getByRole('button', { name: 'More' }).boundingBox())!;
			const sync = (await stack.getByRole('button', { name: /^Sync settings/ }).boundingBox())!;
			expect(sync.y).toBeLessThan(more.y);
			const title = header.locator('[data-view-title]');
			const search = header.getByRole('search');
			const searchInput = search.getByRole('searchbox', { name: 'Search notes' });
			await expect(
				header.getByRole('button', { name: 'Search notes, labels and actions' })
			).toHaveCount(0);
			const left = async (locator: Locator) => (await locator.boundingBox())!.x;
			expect(await left(title)).toBeLessThan(await left(search));
			const searchBox = (await search.boundingBox())!;
			expect(searchBox.x + searchBox.width).toBeLessThanOrEqual(viewport.width - column.right);
			await expect(search.getByRole('button', { name: 'Label', exact: true })).toBeVisible();
			await expect(search.getByRole('button', { name: 'Filters', exact: true })).toBeVisible();

			for (const noteTitle of ['Orchard list', 'Train tickets']) {
				await stack.getByRole('button', { name: 'New note' }).click();
				await expect(editor(page).getByRole('textbox', { name: 'Note body' })).toBeFocused();
				await editor(page).getByPlaceholder('Title', { exact: true }).fill(noteTitle);
				await page.keyboard.press('Escape');
				await expect(editor(page)).toHaveCount(0);
			}
			await expect(noteCard(page, 'Orchard list')).toBeVisible();
			await expect(noteCard(page, 'Train tickets')).toBeVisible();
			await searchInput.click();
			await expect(page.getByRole('dialog')).toHaveCount(0);
			await searchInput.fill('Orchard');
			await expect(noteCard(page, 'Orchard list')).toBeVisible();
			await expect(noteCard(page, 'Train tickets')).toBeHidden();
			await search.getByRole('button', { name: 'Clear search', exact: true }).click();
			await expect(noteCard(page, 'Orchard list')).toBeVisible();
			await expect(noteCard(page, 'Train tickets')).toBeVisible();

			const rail = page.getByRole('navigation', { name: 'Main', exact: true });
			await rail.getByRole('button', { name: 'Labels' }).click();
			await expect(header.locator('[data-view-title]')).toHaveText('Labels');
			await expect(header.getByRole('searchbox')).toHaveCount(0);

			// The palette has nothing in the pill, so the place stays lit under it.
			// "Go to…" from the Labels screen leaves it for the new view.
			// By selector: the open palette hides the rest of the page from role queries.
			const tab = (name: string) =>
				page.locator('[data-column-stack] nav button', { hasText: name });
			const notes = tab('Notes');
			const labels = tab('Labels');
			const bg = (locator: Locator) =>
				locator.evaluate((element) => getComputedStyle(element).backgroundColor);
			// A faded-out colour reads as rgba or oklch with a zero alpha; polled, since the
			// colours take a short transition.
			const clear = async (locator: Locator) => /(?:, | \/ )0\)$/.test(await bg(locator));
			const settled = async (locator: Locator) => {
				let last = await bg(locator);
				for (;;) {
					await page.waitForTimeout(150);
					const next = await bg(locator);
					if (next === last) return next;
					last = next;
				}
			};
			const lit = await settled(labels);
			expect(await clear(labels)).toBe(false);
			await page.keyboard.press('ControlOrMeta+k');
			await expect(
				page.getByRole('dialog', { name: 'Search notes, labels and actions' })
			).toBeVisible();
			expect(await settled(labels)).toBe(lit);
			// A phone lists the actions once something is typed.
			await page.getByRole('combobox', { name: 'Search notes, labels and actions' }).fill('kanban');
			await page.getByRole('option', { name: 'Go to Kanban' }).click();
			await expect(page.locator('[data-view-title]')).toHaveText('Kanban');
			await expect.poll(() => bg(tab('Kanban'))).toBe(lit);
			await expect.poll(() => clear(labels)).toBe(true);
			await expect.poll(() => clear(notes)).toBe(true);
		});

		test('the Kanban board comes back from a search at the column it was on', async ({ page }) => {
			await openWithSideColumn(page, 'right', '/kanban');
			await page.getByRole('button', { name: 'To-Do · In-Progress · Done' }).first().click();
			const tabs = page.locator('[data-kanban-tab]');
			const board = page.locator('.kanban-columns');
			const left = () => board.evaluate((el) => el.scrollLeft);
			await expect(tabs.nth(2)).toBeVisible();
			await tabs.nth(2).click();
			await expect(tabs.nth(2)).toHaveAttribute('aria-current', 'true');
			await expect.poll(left).toBeGreaterThan(300);
			await page.waitForTimeout(1200);
			const before = await left();

			const search = page.getByRole('searchbox');
			await search.fill('tram');
			await expect(board).toBeHidden();
			await search.press('Escape');
			await expect(board).toBeVisible();
			await expect.poll(left).toBe(before);
			await page.waitForTimeout(200);
			await expect(tabs.nth(2)).toHaveAttribute('aria-current', 'true');
		});

		test('a place answers a finger from under the palette', async ({ page }) => {
			await openWithColumn(page);
			const tab = (name: string) =>
				page.locator('[data-column-stack] nav button', { hasText: name });
			const palette = page.getByRole('dialog', { name: 'Search notes, labels and actions' });
			const openPalette = async () => {
				await page.keyboard.press('ControlOrMeta+k');
				await expect(palette).toBeVisible();
			};
			// Touch: the dialog turns the body's pointer events off; the column keeps its own.
			await openPalette();
			await tab('Reminders').tap();
			await expect(palette).toHaveCount(0);
			await expect(page.locator('[data-view-title]')).toHaveText('Reminders');
			// A mouse, the same.
			await openPalette();
			await tab('Kanban').click();
			await expect(palette).toHaveCount(0);
			await expect(page.locator('[data-view-title]')).toHaveText('Kanban');
		});

		test('New note leaves the palette and the Labels screen, and writes in the editor', async ({
			page
		}) => {
			await openWithColumn(page);
			const stack = page.locator('[data-column-stack]');
			const add = page.locator('[data-column-stack] button[aria-label="New note"]');
			const rail = page.getByRole('navigation', { name: 'Main', exact: true });
			const palette = page.getByRole('dialog', { name: 'Search notes, labels and actions' });
			// From the Labels screen, under the palette: both go, and the note opens in the
			// editor over Notes.
			await rail.getByRole('button', { name: 'Labels' }).click();
			await expect(page.locator('[data-view-title]')).toHaveText('Labels');
			await page.keyboard.press('ControlOrMeta+k');
			await expect(palette).toBeVisible();
			await add.tap();
			await expect(palette).toHaveCount(0);
			await expect(editor(page)).toBeVisible();
			await expect(page.locator('[data-view-title]')).toHaveText('Notes');
			// Typed once the new note's editor has settled, with the caret in its body.
			await expect(editor(page).getByRole('textbox', { name: 'Note body' })).toBeFocused();
			await editor(page).getByPlaceholder('Title', { exact: true }).fill('From the column');
			await page.keyboard.press('Escape');
			await expect(editor(page)).toHaveCount(0);
			await expect(noteCard(page, 'From the column')).toBeVisible();

			// The board, the same.
			await rail.getByRole('button', { name: 'Kanban' }).click();
			await expect(page.locator('[data-view-title]')).toHaveText('Kanban');
			await stack.getByRole('button', { name: 'New note' }).click();
			await expect(editor(page)).toBeVisible();
			// Typed once the new note's editor has settled, with the caret in its body.
			await expect(editor(page).getByRole('textbox', { name: 'Note body' })).toBeFocused();
			await editor(page).getByPlaceholder('Title', { exact: true }).fill('From the board');
			await page.keyboard.press('Escape');
			await expect(editor(page)).toHaveCount(0);
			await rail.getByRole('button', { name: 'Notes' }).click();
			await expect(noteCard(page, 'From the board')).toBeVisible();
		});

		test('the column stays in use beside an open note, and puts the note away', async ({
			page
		}) => {
			await openWithColumn(page);
			const stack = page.locator('[data-column-stack]');
			const rail = page.getByRole('navigation', { name: 'Main', exact: true });
			const add = stack.getByRole('button', { name: 'New note' });
			const title = () => editor(page).getByPlaceholder('Title', { exact: true });
			const viewTitle = page.locator('[data-view-title]');
			const write = async (name: string) => {
				await expect(editor(page).getByRole('textbox', { name: 'Note body' })).toBeFocused();
				await title().fill(name);
			};
			await add.click();
			await write('First');
			// The feed under the note is out of reach; the column beside it is not.
			await expect(page.locator('main')).toHaveAttribute('inert');
			await expect(stack).not.toHaveAttribute('inert');

			// New note saves the open one and starts another.
			await add.click();
			await expect(title()).toHaveValue('');
			await write('Second');

			// A place saves the note and is gone to; Back does not bring the note up again.
			await rail.getByRole('button', { name: 'Reminders' }).click();
			await expect(editor(page)).toHaveCount(0);
			await expect(viewTitle).toHaveText('Reminders');
			await expect(page).toHaveURL(/\/reminders$/);
			await expect(rail.getByRole('button', { name: 'Reminders' })).toHaveAttribute(
				'aria-current',
				'page'
			);
			await page.goBack();
			await expect(viewTitle).toHaveText('Notes');
			await expect(editor(page)).toHaveCount(0);
			await expect(noteCard(page, 'First')).toBeVisible();
			await expect(noteCard(page, 'Second')).toBeVisible();

			// Labels, the same, from a note opened off its card.
			await noteCard(page, 'First').click();
			await expect(editor(page)).toBeVisible();
			await rail.getByRole('button', { name: 'Labels' }).click();
			await expect(editor(page)).toHaveCount(0);
			await expect(viewTitle).toHaveText('Labels');
			await rail.getByRole('button', { name: 'Notes' }).click();

			// Sync opens over the feed, the note put away under it.
			await noteCard(page, 'Second').click();
			await expect(editor(page)).toBeVisible();
			await stack.getByRole('button', { name: /^Sync settings/ }).tap();
			await expect(page.getByRole('dialog', { name: /sync/i })).toBeVisible();
			await expect(editor(page)).toHaveCount(0);
			await page.keyboard.press('Escape');

			// Settings, the same.
			await noteCard(page, 'First').click();
			await expect(editor(page)).toBeVisible();
			await stack.getByRole('button', { name: 'More' }).tap();
			await expect(page.getByRole('menu')).toBeVisible();
			await expect(editor(page)).toHaveCount(0);
			await page.keyboard.press('Escape');
			await expect(page.getByRole('menu')).toHaveCount(0);

			// Opened by a key, which the menu takes without a click, the same.
			await noteCard(page, 'First').click();
			await expect(editor(page)).toBeVisible();
			await stack.getByRole('button', { name: 'More' }).focus();
			await page.keyboard.press('Enter');
			await expect(page.getByRole('menu')).toBeVisible();
			await expect(editor(page)).toHaveCount(0);
		});

		test('settings opened from the column keep their place when the keyboard comes up', async ({
			page
		}) => {
			await openWithColumn(page);
			const stack = page.locator('[data-column-stack]');
			const more = stack.getByRole('button', { name: 'More' });
			await more.click();
			const menu = page.getByRole('menu');
			await expect(menu).toBeVisible();
			// Measured once the menu's opening animation, which scales it, has run.
			const settled = async () => {
				await menu.evaluate((element) =>
					Promise.all(element.getAnimations({ subtree: true }).map((run) => run.finished))
				);
				return (await menu.boundingBox())!;
			};
			const before = await settled();
			expect(before.x + before.width).toBeLessThanOrEqual((await more.boundingBox())!.x);

			// What the app does when the keys come up (see attachAppViewport): the column
			// goes from sight, and the menu stays by it rather than at the screen's corner.
			await page.evaluate(() => document.documentElement.classList.add('keyboard-open'));
			await expect(stack).toBeHidden();
			await page.waitForTimeout(150);
			const after = await settled();
			expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
			expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
		});

		test('on its side, the short column still shows New note, sync, More and all four tabs, as icons', async ({
			page
		}) => {
			await page.setViewportSize({ width: 678, height: 466 });
			await openWithColumn(page, 'left');
			// What the app shell reports on the phone turned this way (see
			// reservedRegions.test.ts): the island at the column's bottom, the top free.
			// Without that report the stylesheet's floor assumes an island at the top, and
			// the stack's head goes under it.
			await page.evaluate(() => {
				document.documentElement.style.setProperty('--app-rail-top', '8px');
				document.documentElement.style.setProperty('--app-rail-bottom', '90px');
			});
			const rail = page.getByRole('navigation', { name: 'Main', exact: true });
			const box = (await rail.boundingBox())!;
			const tabs = rail.getByRole('button');
			await expect(tabs).toHaveCount(4);
			// Everything in the stack shows, New note first, inside the stack, which ends
			// above the island.
			const stack = page.locator('[data-column-stack]');
			const frame = (await stack.boundingBox())!;
			const add = (await stack.getByRole('button', { name: 'New note' }).boundingBox())!;
			const sync = (await stack.getByRole('button', { name: /^Sync settings/ }).boundingBox())!;
			const more = (await stack.getByRole('button', { name: 'More' }).boundingBox())!;
			expect(add.y).toBeGreaterThanOrEqual(frame.y);
			expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height);
			expect(frame.y + frame.height).toBeLessThanOrEqual(466 - 90);
			expect(add.y + add.height).toBeLessThanOrEqual(sync.y);
			expect(sync.y + sync.height).toBeLessThanOrEqual(more.y);
			expect(more.y + more.height).toBeLessThanOrEqual(box.y);
			expect(box.y + box.height).toBeLessThanOrEqual(466);
			for (const tab of await tabs.all()) {
				const t = (await tab.boundingBox())!;
				expect(t.y).toBeGreaterThanOrEqual(box.y);
				expect(t.y + t.height).toBeLessThanOrEqual(box.y + box.height + 1);
			}
		});

		test('on its side with no report from the shell, New note still shows and answers, and the rest scrolls into reach', async ({
			page
		}) => {
			await page.setViewportSize({ width: 678, height: 466 });
			await openWithColumn(page, 'left');
			const stack = page.locator('[data-column-stack]');
			const frame = (await stack.boundingBox())!;
			const add = stack.getByRole('button', { name: 'New note' });
			const box = (await add.boundingBox())!;
			expect(box.y).toBeGreaterThanOrEqual(frame.y);
			expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height);
			// What a finger at its middle reaches is the button itself.
			const hit = await add.evaluate((button) => {
				const r = button.getBoundingClientRect();
				const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
				return !!at && button.contains(at);
			});
			expect(hit).toBe(true);
			// The places below the fold of the column are scrolled to, not cut off.
			const rail = page.getByRole('navigation', { name: 'Main', exact: true });
			await rail.getByRole('button', { name: 'Labels' }).click();
			await expect(page.locator('[data-view-title]')).toHaveText('Labels');
			await stack.evaluate((element) => element.scrollTo({ top: 0 }));
			await add.click();
			await expect(editor(page)).toBeVisible();
		});

		test('a column down the left puts the rail there', async ({ page }) => {
			await openWithColumn(page, 'left');
			const stack = (await page.locator('[data-column-stack]').boundingBox())!;
			expect(stack.x).toBe(0);
			expect(stack.width).toBe(column.right);
			const pill = (await page
				.getByRole('navigation', { name: 'Main', exact: true })
				.boundingBox())!;
			expect(pill.x).toBeGreaterThanOrEqual(0);
			expect(pill.x + pill.width).toBeLessThanOrEqual(column.right);
			const frame = (await page.getByRole('main').boundingBox())!;
			expect(frame.x).toBeGreaterThanOrEqual(column.right);
		});

		// Dialogs, menus and the undo bar are rendered into the overlay host, whose box is
		// the frame. Laid out from the screen instead, they ran under the column: the Sync
		// dialog and a card's menu and pickers on the right, the undo bar on the left.
		for (const side of ['right', 'left'] as const) {
			test(`with the column down the ${side}, the Sync dialog, a card’s menu and pickers and the undo bar keep to the frame`, async ({
				page
			}) => {
				await openWithColumn(page, side);
				const stack = page.locator('[data-column-stack]');
				const frame = {
					left: side === 'left' ? column.right : 0,
					right: side === 'left' ? viewport.width : viewport.width - column.right
				};
				const expectInFrame = async (locator: Locator) => {
					await expect(locator).toBeVisible();
					const box = (await locator.boundingBox())!;
					expect(box.x).toBeGreaterThanOrEqual(frame.left);
					expect(box.x + box.width).toBeLessThanOrEqual(frame.right);
				};
				for (const title of ['First', 'Second']) {
					await stack.getByRole('button', { name: 'New note' }).click();
					await expect(editor(page).getByRole('textbox', { name: 'Note body' })).toBeFocused();
					await editor(page).getByPlaceholder('Title', { exact: true }).fill(title);
					await page.keyboard.press('Escape');
					await expect(editor(page)).toHaveCount(0);
				}

				await stack.getByRole('button', { name: /^Sync settings/ }).click();
				const sync = page.getByRole('dialog', { name: /sync/i });
				await expectInFrame(sync);
				// Its backdrop dims the column too, and a press there closes it.
				const rail = (await stack.boundingBox())!;
				await page.mouse.click(rail.x + rail.width / 2, 40);
				await expect(sync).toHaveCount(0);

				// The card nearest each edge: the menu opens toward the other one.
				for (const title of ['First', 'Second']) {
					await noteCard(page, title).getByRole('button', { name: 'Note actions' }).click();
					await expectInFrame(page.getByRole('menu', { name: 'Note actions' }));
					await page.keyboard.press('Escape');
				}
				const picker = page.getByRole('dialog').locator(':scope > *');
				await quickAction(noteCard(page, 'First'), 'Add label…');
				await expectInFrame(picker);
				// A label whose name is wider than the frame, for the selection bar's menu below.
				const longLabel = 'Waiting for suppliers to confirm the delivery date';
				await picker.getByPlaceholder('Search or create a label…').fill(longLabel);
				await picker.getByRole('button', { name: 'Create label' }).click();
				await picker.getByRole('button', { name: 'Done' }).click();
				await expect(picker).toHaveCount(0);
				// The reminder picker is taller than the folded phone: it shows from its head,
				// where its field is, and the rest scrolls into reach.
				await quickAction(noteCard(page, 'First'), 'Remind me…');
				await expectInFrame(picker);
				expect((await picker.boundingBox())!.y).toBeGreaterThanOrEqual(0);
				const cancel = picker.getByRole('button', { name: 'Cancel' });
				await expect(cancel).not.toBeInViewport({ ratio: 1 });
				await cancel.scrollIntoViewIfNeeded();
				await expect(cancel).toBeInViewport({ ratio: 1 });
				await page.keyboard.press('Escape');
				await expect(picker).toHaveCount(0);

				await quickAction(noteCard(page, 'First'), 'Select');
				const selection = page.getByRole('toolbar', { name: 'Selected notes' });
				await selection.getByRole('button', { name: 'Labels' }).click();
				const labels = page.getByRole('menu', { name: 'Labels' });
				await expect(labels.getByRole('menuitemcheckbox', { name: longLabel })).toBeVisible();
				await expectInFrame(labels);
				await page.keyboard.press('Escape');
				await selection.getByRole('button', { name: 'Clear selection' }).click();

				await quickAction(noteCard(page, 'Second'), 'Archive');
				await expectInFrame(page.locator('[data-undo-bar]'));
			});
		}
	});

	test.describe('folded, then opened upright', () => {
		test.use({ viewport: { width: 466, height: 678 }, hasTouch: true });

		test('the bar keeps its title, sync and More when the column goes', async ({ page }) => {
			await openWithColumn(page);
			await expect(page.locator('[data-column-stack]')).toBeVisible();
			const session = await page.context().newCDPSession(page);
			await session.send('Emulation.setSafeAreaInsetsOverride', {
				insets: { top: 59, right: 0, bottom: 34, left: 0 }
			});
			await page.setViewportSize({ width: 669, height: 951 });
			await expect(page.locator('html')).not.toHaveAttribute('data-side-column', /./);
			await expect(page.locator('[data-column-stack]')).toHaveCount(0);
			const header = page.locator('header').first();
			await expect(header.locator('[data-view-title]')).toHaveCount(0);
			await expect(header.locator('[data-note-composer]')).toBeVisible();
			await expect(header.getByRole('button', { name: /^Sync settings/ })).toBeVisible();
			await expect(header.getByRole('button', { name: 'More' })).toBeVisible();
			await expect(page.locator('[data-phone-tabs]')).toBeVisible();
			// Without the column, the top bar has its composer again.
			await expect(composerPrompt(page)).toBeVisible();

			// The board on this wide phone: lanes at a lane's width, not one huge column,
			// and the add button ahead of the chips rather than over them.
			await page.locator('[data-phone-tabs]').getByRole('button', { name: 'Kanban' }).click();
			await expect(header.locator('[data-view-title]')).toHaveText('Kanban');
			const lane = page.locator('section[data-kanban-column]').first();
			await expect(lane).toBeVisible();
			expect((await lane.boundingBox())!.width).toBeLessThanOrEqual(26 * 16);
			const add = (await page.getByRole('button', { name: 'Add a label column' }).boundingBox())!;
			const chip = (await page.locator('[data-kanban-tab]').first().boundingBox())!;
			expect(add.x + add.width).toBeLessThanOrEqual(chip.x);
		});
	});

	test.describe('opened upright, then folded', () => {
		test.use({ viewport: { width: 669, height: 951 }, hasTouch: true });

		const upright = { top: 59, right: 0, bottom: 34, left: 0 };

		async function fold(page: Page, session: CDPSession) {
			await session.send('Emulation.setSafeAreaInsetsOverride', { insets: column });
			await page.setViewportSize({ width: 466, height: 678 });
			await expect(page.locator('html')).toHaveAttribute('data-side-column', 'right');
		}

		test('a bar open when the phone folds stays, with its note, until it is put away', async ({
			page
		}) => {
			const session = await page.context().newCDPSession(page);
			await session.send('Emulation.setSafeAreaInsetsOverride', { insets: upright });
			await openEmptyApp(page);
			await composerPrompt(page).click();
			const bar = composer(page);
			await bar.getByPlaceholder('Title', { exact: true }).fill('Written before the fold');
			await bar.getByRole('textbox', { name: 'Note body' }).click();
			await bar.getByRole('textbox', { name: 'Note body' }).pressSequentially('and its body');

			await fold(page, session);
			await expect(bar.getByPlaceholder('Title', { exact: true })).toHaveValue(
				'Written before the fold'
			);
			// Put away by a tap on the feed below the sheet, the bar goes, as the column
			// has none, and the note is a card.
			const feedBox = (await page.getByRole('main').boundingBox())!;
			await page.mouse.click(feedBox.x + feedBox.width / 2, feedBox.y + feedBox.height - 40);
			await expect(composer(page)).toHaveCount(0);
			const card = noteCard(page, 'Written before the fold');
			await expect(card).toBeVisible();
			await expect(card).toContainText('and its body');

			// Opened again, the bar is back, closed and empty, and the note stays a card.
			await session.send('Emulation.setSafeAreaInsetsOverride', { insets: upright });
			await page.setViewportSize({ width: 669, height: 951 });
			await expect(composerPrompt(page)).toBeVisible();
			await expect(noteCard(page, 'Written before the fold')).toBeVisible();
		});

		test('a file still coming into the bar when the phone folds is kept with its note', async ({
			page
		}) => {
			// A slow read, so the fold lands while the file is still on its way in.
			await page.addInitScript(() => {
				const read = FileReader.prototype.readAsDataURL;
				FileReader.prototype.readAsDataURL = function (this: FileReader, blob: Blob) {
					setTimeout(() => read.call(this, blob), 1500);
				};
			});
			const session = await page.context().newCDPSession(page);
			await session.send('Emulation.setSafeAreaInsetsOverride', { insets: upright });
			await openEmptyApp(page);
			await composerPrompt(page).click();
			const bar = composer(page);
			await bar.getByPlaceholder('Title', { exact: true }).fill('With a file');
			const chooser = page.waitForEvent('filechooser');
			await bar.getByRole('button', { name: 'Attach', exact: true }).click();
			await (
				await chooser
			).setFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }]);
			await fold(page, session);
			await expect(bar.getByRole('button', { name: 'Open notes.txt' })).toBeVisible();
			const feedBox = (await page.getByRole('main').boundingBox())!;
			await page.mouse.click(feedBox.x + feedBox.width / 2, feedBox.y + feedBox.height - 40);
			await expect(composer(page)).toHaveCount(0);
			await expect(noteCard(page, 'With a file')).toContainText('notes.txt');
		});
	});

	test.describe('open', () => {
		const viewport = { width: 1050, height: 739 };
		test.use({ viewport, hasTouch: true });

		test('the same rail stands in the column, with no sidebar beside it, and Labels opens the Labels screen', async ({
			page
		}) => {
			await openWithColumn(page);
			await expectRailInColumn(page, viewport);
			// The rail is the navigation: no sidebar, and nothing to toggle one with. Sync
			// and Settings stand in the column; the bar keeps the search field.
			await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0);
			await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toHaveCount(0);
			const header = page.locator('header').first();
			await expect(header.getByRole('searchbox')).toBeVisible();
			await expect(header.locator('[data-view-title]')).toHaveCount(0);
			await expect(header.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);
			const stack = page.locator('[data-column-stack]');
			await expect(stack.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
			// The frame and its top bar end where the column begins, so the stack covers nothing.
			const frame = (await page.locator('.app-viewport').boundingBox())!;
			expect(frame.x + frame.width).toBeLessThanOrEqual(viewport.width - column.right);

			const rail = page.getByRole('navigation', { name: 'Main', exact: true });
			const labels = rail.getByRole('button', { name: 'Labels' });
			await labels.click();
			await expect(header.getByRole('searchbox')).toHaveCount(0);
			await expect(header.locator('[data-view-title]')).toHaveText('Labels');
			await expect(
				page.getByText('Swipe a label to the left to rename or delete it.')
			).toBeVisible();
			await expect(labels).toHaveAttribute('aria-current', 'page');
			await rail.getByRole('button', { name: 'Notes' }).click();
			await expect(page.getByText('Swipe a label to the left to rename or delete it.')).toHaveCount(
				0
			);
			await expect(header.getByRole('searchbox')).toBeVisible();
			await expect(header.locator('[data-view-title]')).toHaveCount(0);
		});
	});
});

for (const { name, width, height } of [
	{ name: 'a phone', width: 390, height: 844 },
	{ name: 'a short wide screen', width: 1000, height: 703 }
]) {
	test(`on ${name} an open note starts below the search bar and stays card-wide`, async ({
		page
	}) => {
		await page.setViewportSize({ width, height });
		await openEmptyApp(page);
		await createNote(page, 'Packing list');
		await noteCard(page, 'Packing list').click();
		await expect(editor(page)).toBeVisible();
		// The top bar (the page's first header): under the open note it is out of the
		// accessibility tree.
		const bar = (await page.locator('header').first().boundingBox())!;
		expect(bar.height).toBe(width < 640 ? 56 : 64);
		const sheet = (await editor(page).boundingBox())!;
		expect(sheet.y).toBeGreaterThanOrEqual(bar.y + bar.height);
		// Never wider than a card sheet (2xl), however short the screen.
		expect(sheet.width).toBeLessThanOrEqual(672);
	});
}
