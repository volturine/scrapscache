import { expect, test, type Locator, type Page } from '@playwright/test';
import { composer, composerPrompt, createNote, editor, noteCard, openEmptyApp } from './app';

async function draft(page: Page) {
	await openEmptyApp(page);
	await composerPrompt(page).click();
	const title = composer(page).getByPlaceholder('Title', { exact: true });
	await expect(title).toBeFocused();
	await title.fill('Writing');
	await title.press('Enter');
	const body = composer(page).locator('[data-body-editor]');
	await expect(body).toBeFocused();
	return body;
}

async function paste(target: Locator, text: string) {
	await target.evaluate((element, source) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', source);
		element.dispatchEvent(
			new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData })
		);
	}, text);
}

test('one press on Done keeps the footer still and leaves the empty draft task out of the note', async ({
	page
}) => {
	const body = await draft(page);
	await body.pressSequentially('[ ] milk\n');
	await expect(body.locator('[data-task-row]')).toHaveCount(2);
	const done = composer(page).getByRole('button', { name: 'Done' });
	await done.hover();
	const box = await done.boundingBox();
	await page.mouse.down();
	await page.evaluate(() => new Promise(requestAnimationFrame));
	expect((await done.boundingBox())!.y).toBeCloseTo(box!.y, 0);
	await page.mouse.up();
	await expect(body).toBeHidden();
	await noteCard(page, 'Writing').click();
	await expect(editor(page).locator('[data-line-text]')).toHaveText(['milk']);
});

for (const position of ['middle', 'last']) {
	test(`Enter replaces a fully selected ${position} row without joining its neighbours`, async ({
		page
	}) => {
		const body = await draft(page);
		const tail = position === 'middle' ? ['Below'] : [];
		await paste(body, ['Keep', 'Remove', ...tail].join('\n'));
		if (tail.length) {
			await page.keyboard.press('ArrowUp');
			await page.keyboard.press('End');
		}
		await page.keyboard.press('Shift+Home');
		await page.keyboard.press('Enter');
		await page.keyboard.type('Next');
		await expect(body.locator('[data-line-text]')).toHaveText(['Keep', '\u200b', 'Next', ...tail]);
	});
}

test('Backspace over just the selected newline joins the paragraphs at the caret', async ({
	page
}) => {
	const body = await draft(page);
	await paste(body, 'one\ntwo');
	await page.keyboard.press('Home');
	await page.keyboard.press('Shift+ArrowLeft');
	await page.keyboard.press('Backspace');
	await page.keyboard.type('!');
	await expect(body.locator('[data-line-text]')).toHaveText(['one!two']);
});

test('Delete above a completed task preserves its checkbox and state', async ({ page }) => {
	const body = await draft(page);
	await paste(body, '\n[x] Paid');
	await page.keyboard.press('ArrowUp');
	await page.keyboard.press('Delete');
	await expect(body.locator('[data-line-text]')).toHaveText(['Paid']);
	await expect(body.getByRole('checkbox')).toBeChecked();
});

for (const key of ['Backspace', 'Delete', 'x']) {
	test(`${key} over the selected break above a completed task keeps its checkmark`, async ({
		page
	}) => {
		const body = await draft(page);
		await paste(body, '\n[x] Paid');
		await page.keyboard.press('Home');
		await page.keyboard.press('Shift+ArrowLeft');
		await expect
			.poll(() =>
				page.evaluate(() => {
					const node = window.getSelection()?.focusNode;
					const element = node instanceof Element ? node : node?.parentElement;
					return element?.closest('[data-editor-line]')?.getAttribute('data-editor-line');
				})
			)
			.toBe('0');
		await page.keyboard.press(key);
		await expect(body.locator('[data-line-text]')).toHaveText([key === 'x' ? 'xPaid' : 'Paid']);
		await expect(body.getByRole('checkbox')).toBeChecked();
	});
}

test('a heading and blank row end the preceding checklist', async ({ page }) => {
	const body = await draft(page);
	await paste(body, '[ ] Tickets\n\n## Work\n[ ] Invoice');
	await page.keyboard.press('Home');
	await page.keyboard.press('Tab');
	await expect(body.getByRole('checkbox', { name: 'Toggle item' })).toHaveCount(2);
	await body.getByRole('checkbox').first().click();
	await expect(body.getByRole('checkbox').last()).not.toBeChecked();
});

for (const prefix of ['[x] ', '- ']) {
	test(`Backspace at the first ${prefix}item removes only its formatting`, async ({ page }) => {
		const body = await draft(page);
		await paste(body, prefix + 'Milk');
		await page.keyboard.press('Home');
		await page.keyboard.press('Backspace');
		await page.keyboard.type('Oat ');
		await expect(body.locator('[data-task-row], [data-bullet-row]')).toHaveCount(0);
		await expect(body.locator('[data-line-text]')).toHaveText(['Oat Milk']);
	});
}

test('typing after paste has its own undo step', async ({ page }) => {
	const body = await draft(page);
	await page.keyboard.type('a');
	await paste(body, 'b');
	await page.keyboard.type('c');
	await page.keyboard.press('ControlOrMeta+z');
	await expect(body.locator('[data-line-text]')).toHaveText('ab');
	await page.keyboard.press('ControlOrMeta+z');
	await expect(body.locator('[data-line-text]')).toHaveText('a');
});

test('a no-op outdent, blocked Delete and cancelled composition all preserve redo', async ({
	page
}) => {
	const body = await draft(page);
	await paste(body, 'one');
	await page.keyboard.type('more');
	await page.keyboard.press('ControlOrMeta+z');
	await expect(body.locator('[data-line-text]')).toHaveText('one');
	await page.keyboard.press('Shift+Tab');
	await page.keyboard.press('Delete');
	await body.dispatchEvent('compositionstart');
	await body.dispatchEvent('compositionend');
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await expect(body.locator('[data-line-text]')).toHaveText('onemore');
});

test('Tab reaches the composer footer and Shift+Tab leaves the first row only after outdenting', async ({
	page
}) => {
	const body = await draft(page);
	await paste(body, '  one');
	await page.keyboard.press('Tab');
	await expect(composer(page).getByRole('button', { name: 'Attach', exact: true })).toBeFocused();
	await expect(body.locator('[data-line-text]')).toHaveJSProperty('textContent', '  one');
	await body.click();
	await page.keyboard.press('End');
	// Home first reaches the text, then column zero.
	await page.keyboard.press('Home');
	await page.keyboard.press('Home');
	await page.keyboard.press('Shift+Tab');
	await expect(body).toBeFocused();
	await expect(body.locator('[data-line-text]')).toHaveJSProperty('textContent', 'one');
	await page.keyboard.press('Shift+Tab');
	await expect(composer(page).getByPlaceholder('Title', { exact: true })).toBeFocused();
	await expect(body.locator('[data-line-text]')).toHaveText('one');
});

test('Tab skips checklist controls, removes the deepest draft and focuses Attach', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'Checklist', '[ ] Parent');
	await noteCard(page, 'Checklist').click();
	const sheet = editor(page);
	const body = sheet.locator('[data-body-editor]');
	const rows = body.locator('[data-task-row]');
	await rows.first().locator('[data-line-text]').click();
	await page.keyboard.press('End');
	await page.keyboard.press('Enter');
	await expect(rows).toHaveCount(2);
	await page.keyboard.press('Tab');
	await expect(body).toBeFocused();
	await expect(body.getByRole('button', { name: 'Make top-level task' })).toBeVisible();
	await page.keyboard.press('Tab');
	await expect(sheet.getByRole('button', { name: 'Attach', exact: true })).toBeFocused();
	await expect(rows).toHaveCount(1);
	await expect(body.locator('[data-line-text]')).toHaveText(['Parent']);
	await rows.first().locator('[data-line-text]').click();
	await page.keyboard.press('Home');
	await page.keyboard.press('Shift+Tab');
	await expect(sheet.locator('[data-note-title]')).toBeFocused();
});

test('fenced list source survives paste, reopen, another edit and close', async ({ page }) => {
	const body = await draft(page);
	const source = ['```text', '- [ ] x', '* a', '+ b', '```', 'after'];
	await paste(body, source.join('\n'));
	await expect(body.locator('[data-task-row], [data-bullet-row]')).toHaveCount(0);
	await composer(page).getByRole('button', { name: 'Done' }).click();
	for (const suffix of ['', '!']) {
		await noteCard(page, 'Writing').click();
		const sheet = editor(page);
		await expect(sheet.locator('[data-task-row], [data-bullet-row]')).toHaveCount(0);
		await expect(sheet.locator('[data-line-text]')).toHaveText([
			...source.slice(0, -1),
			'after' + suffix
		]);
		if (!suffix) {
			await sheet.getByText('after', { exact: true }).click();
			await page.keyboard.press('End');
			await page.keyboard.type('!');
		}
		await sheet.getByRole('button', { name: 'Close note' }).click();
		await expect(sheet).toBeHidden();
	}
});

test('leaving an unfinished tilde fence inserts the matching closer and a paragraph', async ({
	page
}) => {
	const body = await draft(page);
	await paste(body, '~~~~js\ncode');
	await page.keyboard.press('ControlOrMeta+Enter');
	await page.keyboard.type('plain');
	await expect(body.locator('[data-line-text]')).toHaveText(['~~~~js', 'code', '~~~~', 'plain']);
	await expect(body.locator('[data-markdown-code-line]')).toHaveCount(1);
});

test('a native emoji in an empty row keeps the following caret and a real zero-width space', async ({
	page
}) => {
	const body = await draft(page);
	await paste(body, 'A\u200bB');
	await page.keyboard.type('X');
	await page.keyboard.press('Enter');
	await body.evaluate((host) => {
		const text = host.querySelectorAll('[data-line-text]')[1].firstChild!;
		text.textContent = '😊' + text.textContent;
		window.getSelection()!.collapse(text, 2);
		host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
	});
	await page.keyboard.type('!');
	await expect(body.locator('[data-line-text]').first()).toHaveJSProperty(
		'textContent',
		'A\u200bBX'
	);
	await expect(body.locator('[data-line-text]').last()).toHaveJSProperty('textContent', '😊!');
});

test('a title redo restores focus and the insertion point in the title', async ({ page }) => {
	await openEmptyApp(page);
	await createNote(page, 'Trip');
	await noteCard(page, 'Trip').click();
	const title = editor(page).locator('[data-note-title]');
	await title.focus();
	await title.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(0, 0));
	await page.keyboard.type('A');
	await expect(title).toHaveValue('ATrip');
	await page.keyboard.press('ControlOrMeta+z');
	await expect(title).toHaveValue('Trip');
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await expect(title).toBeFocused();
	await page.keyboard.type(' ');
	await expect(title).toHaveValue('A Trip');
});

test('pasting a heading into an empty note undoes both title and body together', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'Temp');
	await noteCard(page, 'Temp').click();
	const sheet = editor(page);
	const title = sheet.locator('[data-note-title]');
	const body = sheet.locator('[data-body-editor]');
	await title.focus();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.press('Backspace');
	await expect(title).toHaveValue('');
	await body.click();
	await paste(body, '# Trip\nPacking list');
	await expect(title).toHaveValue('Trip');
	await expect(body.locator('[data-line-text]')).toHaveText(['Packing list']);
	await page.keyboard.press('ControlOrMeta+z');
	await expect(title).toHaveValue('');
	await expect(body.locator('[data-line-text]')).toHaveText(['\u200b']);
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await expect(title).toHaveValue('Trip');
	await expect(body.locator('[data-line-text]')).toHaveText(['Packing list']);
});

test('undoing body typing keeps the preceding title edit', async ({ page }) => {
	await openEmptyApp(page);
	await createNote(page, 'Temp');
	await noteCard(page, 'Temp').click();
	const title = editor(page).locator('[data-note-title]');
	const body = editor(page).locator('[data-body-editor]');
	await title.focus();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.type('Trip');
	await body.click();
	await page.keyboard.type('Packing');
	await expect(body.locator('[data-line-text]')).toHaveText('Packing');
	await page.keyboard.press('ControlOrMeta+z');
	await expect(title).toHaveValue('Trip');
	await expect(body.locator('[data-line-text]')).toHaveText(['\u200b']);
});

test('raw Markdown colours each kind of syntax on the editor and card', async ({ page }) => {
	const body = await draft(page);
	await paste(body, '## Heading\n**bold** _em_ ~~strike~~ `inline`\n[x] **checked** `code`');
	for (const scope of [body, noteCard(page, 'Writing')]) {
		const color = (selector: string, which: 'first' | 'last' = 'first') =>
			scope
				.locator(selector)
				[which]()
				.evaluate((el) => getComputedStyle(el).color);
		const heading = scope.locator('.markdown-token-heading-2');
		const plain = await heading.evaluate((el) => getComputedStyle(el.parentElement!).color);
		const size = await heading.evaluate((el) => getComputedStyle(el.parentElement!).fontSize);
		await expect(heading).toHaveCSS('font-size', size);
		const headingColor = await color('.markdown-token-heading-2');
		const emphasisColor = await color('.markdown-token-strong');
		expect(headingColor).not.toBe(plain);
		expect(emphasisColor).not.toBe(plain);
		expect(emphasisColor).not.toBe(headingColor);
		expect(await color('.markdown-token-emphasis')).toBe(emphasisColor);
		expect(await color('.markdown-token-strikethrough')).toBe(emphasisColor);
		expect(await color('.markdown-token-code')).toBe(headingColor);
		expect(await color('.markdown-token-marker')).not.toBe(plain);
		// A checked task dims its syntax colours with the rest of the row.
		const muted = await color('.markdown-token-strong', 'last');
		expect(muted).not.toBe(emphasisColor);
		expect(await color('.markdown-token-code', 'last')).toBe(muted);
		if (scope === body) await composer(page).getByRole('button', { name: 'Done' }).click();
	}
});

test('Replace All skips the entire photo marker, including its name', async ({ page }) => {
	const body = await draft(page);
	// Written, not pasted: a paste leaves out the line of a photo the note does not have.
	await page.keyboard.insertText('![photo.jpg](photo:photo)');
	await page.keyboard.press('Enter');
	await page.keyboard.insertText('photo');
	await page.keyboard.press('ControlOrMeta+f');
	const find = composer(page).getByRole('search', { name: 'Find in note' });
	await find.getByRole('textbox', { name: 'Find', exact: true }).fill('photo');
	await expect(find.locator('[data-editor-find-count]')).toHaveText('1 of 1');
	await find.getByRole('button', { name: 'Show replace' }).click();
	await find.getByRole('textbox', { name: 'Replace', exact: true }).fill('image]');
	await find.getByRole('button', { name: 'Replace all' }).click();
	await expect(body.locator('[data-line-text]').first()).toHaveJSProperty(
		'textContent',
		'![photo.jpg](photo:photo)'
	);
	await expect(body.locator('[data-line-text]').last()).toHaveText('image]');
});

test('pasting a pipe and a line break into a header keeps the table intact', async ({ page }) => {
	const body = await draft(page);
	await paste(body, '| A | B |\n|---|---|\n| X | Y |');
	const header = body.locator('[data-markdown-table-cell]').first();
	await header.click();
	await page.keyboard.press('Home');
	await paste(body, 'east | west\nnorth ');
	await expect(header).toHaveJSProperty('textContent', 'east \\| west north A');
	await expect(body.locator('[data-markdown-table-cell]')).toHaveCount(4);
});

test('a table draws a line between its columns, on the card and in the editor', async ({
	page
}) => {
	const body = await draft(page);
	await paste(body, '| A | B | C |\n|---|---|---|\n| x | y | z |');
	/** Per row: whether each cell has a line on its left. */
	const leftLines = (rows: Locator, cell: string) =>
		rows.evaluateAll(
			(elements, selector) =>
				elements.map((row) =>
					[...row.querySelectorAll(selector)].map(
						(element) => parseFloat(getComputedStyle(element).borderLeftWidth) > 0
					)
				),
			cell
		);
	const parted = [false, true, true];
	await expect(body.locator('[data-markdown-table-cell]')).toHaveCount(6);
	expect(
		await leftLines(
			body.locator('[data-markdown-table-row]:not([data-markdown-table-separator])'),
			'[data-markdown-table-cell]'
		)
	).toEqual([parted, parted]);

	await composer(page).getByRole('button', { name: 'Done' }).click();
	const table = noteCard(page, 'Writing').locator('.markdown-table');
	await expect(table.locator('td')).toHaveCount(3);
	expect(await leftLines(table.locator('tr'), 'th, td')).toEqual([parted, parted]);
});

test('multiple cursors cannot backspace through the pipes of emptied cells', async ({ page }) => {
	const body = await draft(page);
	await paste(body, '|A|B|\n|-|-|\n|cat|cat|');
	await page.keyboard.press('Home');
	await page.keyboard.press('ControlOrMeta+Shift+l');
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Backspace');
	await expect(body.locator('[data-markdown-table-cell]')).toHaveCount(4);
	await page.keyboard.type('x');
	await expect(body.locator('[data-markdown-table-cell]')).toHaveText(['A', 'B', 'x', 'x']);
});

test('copy keeps an empty column between selected spreadsheet cells', async ({ page }) => {
	const body = await draft(page);
	await paste(body, '| A | B | C |\n|---|---|---|\n| Monday | | Friday |');
	await page.keyboard.press('Home');
	await page.keyboard.press('Shift+End');
	const copied = await body.evaluate((host) => {
		const clipboardData = new DataTransfer();
		host.dispatchEvent(
			new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData })
		);
		return clipboardData.getData('text/plain');
	});
	expect(copied).toBe('Monday\t\tFriday');
});

test('deleteSoftLineBackward obeys the native target inside a paragraph', async ({ page }) => {
	const body = await draft(page);
	await paste(body, 'keep remove');
	await body.evaluate((host) => {
		const node = host.querySelector('[data-line-text]')!.firstChild!;
		const event = new InputEvent('beforeinput', {
			bubbles: true,
			cancelable: true,
			inputType: 'deleteSoftLineBackward'
		});
		Object.defineProperty(event, 'getTargetRanges', {
			value: () => [{ startContainer: node, startOffset: 5, endContainer: node, endOffset: 11 }]
		});
		host.dispatchEvent(event);
	});
	await expect(body.locator('[data-line-text]')).toHaveJSProperty('textContent', 'keep ');
});

test('typing keeps the caret in view inside a paragraph taller than the sheet', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 700 });
	await openEmptyApp(page);
	await createNote(page, 'Tall');
	await noteCard(page, 'Tall').click();
	const body = editor(page).locator('[data-body-editor]');
	await body.click();
	await paste(body, 'long paragraph '.repeat(350));
	await page.keyboard.type('x');
	const visible = await body.evaluate((host) => {
		const viewport = host.closest('.scrollable')!.getBoundingClientRect();
		const caret = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
		return caret.height > 0 && caret.top >= viewport.top && caret.bottom <= viewport.bottom;
	});
	expect(visible).toBe(true);
});

test('closing a code block by hand leaves no stray fence in the editor or on the card', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'Fence close', 'first');
	await noteCard(page, 'Fence close').click();
	const sheet = editor(page);
	const body = sheet.locator('[data-body-editor]');
	await body.locator('[data-line-text]').last().click();
	await page.keyboard.press('End');
	await page.keyboard.press('Enter');
	await page.keyboard.type('```');
	await page.keyboard.press('Enter');
	await page.keyboard.type('jgh');
	await page.keyboard.press('Enter');
	await page.keyboard.type('```');

	await expect(body.locator('[data-line-text]')).toHaveText(['first', '```', 'jgh', '```']);
	await expect(body.locator('[data-markdown-code-fence]')).toHaveCount(2);
	await expect(body.locator('[data-markdown-code-line] [data-line-text]')).toHaveText(['jgh']);
	await expect(body.locator('[data-code-language]')).toHaveCount(0);
	const fenceHeights = await body
		.locator('[data-editor-line]')
		.evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
	expect(fenceHeights.every((height) => height > 0)).toBe(true);

	await page.keyboard.press('Enter');
	await page.keyboard.type('after');

	await expect(body.locator('[data-line-text]')).toHaveText([
		'first',
		'```',
		'jgh',
		'```',
		'after'
	]);
	await expect(body.locator('[data-markdown-editor-code-block]')).toHaveCount(1);
	await expect(body.locator('[data-markdown-code-line] [data-line-text]')).toHaveText(['jgh']);

	await sheet.getByRole('button', { name: 'Close note' }).click();
	await expect(sheet).toBeHidden();
	const card = noteCard(page, 'Fence close');
	await expect(card.locator('[data-markdown-code-block]')).toHaveText(['jgh']);
	await expect(card).toContainText('first');
	await expect(card).toContainText('after');
	await expect(card).not.toContainText('```');
});

test('typing an opening fence above existing code blocks keeps every block intact on editor and card', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(
		page,
		'Fence above',
		['first', '', '```', 'jgh', '```', '```', 'jlhk', '```'].join('\n')
	);
	await noteCard(page, 'Fence above').click();
	const sheet = editor(page);
	const body = sheet.locator('[data-body-editor]');
	await body.locator('[data-editor-line="1"]').click({ position: { x: 5, y: 5 } });
	await page.keyboard.type('```');

	await expect(body.locator('[data-line-text]')).toHaveText([
		'first',
		'```',
		'```',
		'```',
		'jgh',
		'```',
		'```',
		'jlhk',
		'```'
	]);
	await expect(body.locator('[data-markdown-editor-code-block]')).toHaveCount(3);
	await expect(body.locator('[data-markdown-code-line] [data-line-text]')).toHaveText([
		'jgh',
		'jlhk'
	]);

	await page.keyboard.press('Enter');
	await page.keyboard.type('top');

	await expect(body.locator('[data-line-text]')).toHaveText([
		'first',
		'```',
		'top',
		'```',
		'```',
		'jgh',
		'```',
		'```',
		'jlhk',
		'```'
	]);
	await expect(body.locator('[data-markdown-editor-code-block]')).toHaveCount(3);
	await expect(body.locator('[data-markdown-code-line] [data-line-text]')).toHaveText([
		'top',
		'jgh',
		'jlhk'
	]);

	await sheet.getByRole('button', { name: 'Close note' }).click();
	await expect(sheet).toBeHidden();
	const card = noteCard(page, 'Fence above');
	await expect(card.locator('[data-markdown-code-block]')).toHaveText(['top', 'jgh', 'jlhk']);
	await expect(card).toContainText('first');
});

test('visible fences draw empty blocks, step on ArrowDown, and delete cleanly without adding rows (F1-F3)', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'Fence delete', ['first', '', '```', 'dhdh', '```'].join('\n'));
	await noteCard(page, 'Fence delete').click();
	const sheet = editor(page);
	const body = sheet.locator('[data-body-editor]');

	const checkState = async (expectedRows: string[], expectedBlocks: number) => {
		await expect(body.locator('[data-line-text]')).toHaveText(expectedRows);
		await expect(body.locator('[data-markdown-editor-code-block]')).toHaveCount(expectedBlocks);
		const zeroHeightCount = await body
			.locator('[data-editor-line]')
			.evaluateAll((rows) => rows.filter((row) => row.getBoundingClientRect().height === 0).length);
		expect(zeroHeightCount).toBe(0);
	};

	await body.locator('[data-editor-line="1"]').click({ position: { x: 5, y: 5 } });

	// F1: typing ``` draws an empty code block above the existing block
	await page.keyboard.type('```');
	await checkState(['first', '```', '```', '```', 'dhdh', '```'], 2);

	// F2: ArrowDown lands on the new closing fence without adding a row
	await page.keyboard.press('ArrowDown');
	await checkState(['first', '```', '```', '```', 'dhdh', '```'], 2);
	const caretRow = await body.evaluate((host) => {
		const node = window.getSelection()?.focusNode;
		const el = node instanceof Element ? node : node?.parentElement;
		return el?.closest('[data-editor-line]')?.getAttribute('data-editor-line') ?? null;
	});
	expect(caretRow).toBe('2');

	// F3: Backspace at end of new closing fence removes the opening fence, never adds a row
	await page.keyboard.press('End');
	await page.keyboard.press('Backspace');
	await checkState(['first', '``', '```', 'dhdh', '```'], 1);

	await page.keyboard.press('Backspace');
	await checkState(['first', '`', '```', 'dhdh', '```'], 1);

	await page.keyboard.press('Backspace');
	await checkState(['first', '\u200b', '```', 'dhdh', '```'], 1);

	await sheet.getByRole('button', { name: 'Close note' }).click();
	await expect(sheet).toBeHidden();
	const card = noteCard(page, 'Fence delete');
	await expect(card.locator('[data-markdown-code-block]')).toHaveText(['dhdh']);
	await expect(card).toContainText('first');
	await expect(card).not.toContainText('```');
});

test('fenced python code highlights in the editor without moving the caret or shifting layout and matches on the card', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(
		page,
		'Python highlight',
		['```', 'def pls():', '    return 1', '```', ''].join('\n')
	);
	await noteCard(page, 'Python highlight').click();
	const sheet = editor(page);
	const body = sheet.locator('[data-body-editor]');

	await body
		.locator('[data-editor-line]')
		.last()
		.click({ position: { x: 5, y: 5 } });
	await page.keyboard.type('```python');
	await page.keyboard.press('Enter');
	await page.keyboard.type('def pls():');
	await page.keyboard.press('Enter');
	await page.keyboard.type('    return 1');

	const blocks = body.locator('[data-markdown-editor-code-block]');
	await expect(blocks).toHaveCount(2);
	const plainBlock = blocks.nth(0);
	const pyBlock = blocks.nth(1);

	await expect(pyBlock.locator('.markdown-code-token-keyword')).toHaveText(['def', 'return']);
	await expect(pyBlock.locator('.markdown-code-token-title')).toHaveText(['pls']);
	await expect(pyBlock.locator('.markdown-code-token-number')).toHaveText(['1']);
	await expect(pyBlock.locator('[data-markdown-code-line] [data-line-text]')).toHaveText([
		'def pls():',
		'    return 1'
	]);
	await expect(plainBlock.locator('.markdown-code-token-keyword')).toHaveCount(0);

	// Caret stays at the end of "    return 1" even after the grammar finishes loading.
	const caretState = await pyBlock
		.locator('[data-markdown-code-line] [data-line-text]')
		.nth(1)
		.evaluate((lineEl) => {
			const sel = window.getSelection();
			if (!sel || !sel.focusNode || !lineEl.contains(sel.focusNode)) {
				return { inLine: false, collapsed: false, offset: -1 };
			}
			const range = document.createRange();
			range.selectNodeContents(lineEl);
			range.setEnd(sel.focusNode, sel.focusOffset);
			return { inLine: true, collapsed: sel.isCollapsed, offset: range.toString().length };
		});
	expect(caretState).toEqual({ inLine: true, collapsed: true, offset: '    return 1'.length });

	// No layout shift: highlighted python block has identical height to the plain block with the same text.
	const [plainBox, pyBox] = await Promise.all([plainBlock.boundingBox(), pyBlock.boundingBox()]);
	expect(plainBox).not.toBeNull();
	expect(pyBox).not.toBeNull();
	expect(Math.abs(pyBox!.height - plainBox!.height)).toBeLessThanOrEqual(0.5);

	await sheet.getByRole('button', { name: 'Close note' }).click();
	await expect(sheet).toBeHidden();

	const card = noteCard(page, 'Python highlight');
	const cardPlain = card.locator('[data-markdown-code-block]').nth(0);
	const cardPy = card.locator('[data-markdown-code-block][data-language="python"]');
	await expect(cardPy.locator('.markdown-code-token-keyword')).toHaveText(['def', 'return']);
	await expect(cardPy.locator('.markdown-code-token-title')).toHaveText(['pls']);
	await expect(cardPy.locator('.markdown-code-token-number')).toHaveText(['1']);
	await expect(cardPlain.locator('.markdown-code-token-keyword')).toHaveCount(0);

	const [cardPlainBox, cardPyBox] = await Promise.all([
		cardPlain.boundingBox(),
		cardPy.boundingBox()
	]);
	expect(cardPlainBox).not.toBeNull();
	expect(cardPyBox).not.toBeNull();
	expect(Math.abs(cardPyBox!.height - cardPlainBox!.height)).toBeLessThanOrEqual(0.5);
});
