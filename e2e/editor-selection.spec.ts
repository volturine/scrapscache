import { expect, test, type Page } from '@playwright/test';
import { composer, composerPrompt, openEmptyApp } from './app';

type Point = { line: number; offset: number | null } | null;

/**
 * Where the selection's ends are: the row, and the offset in that row's text. The
 * offset is null for a position beside the text, such as either side of a checkbox.
 */
function selectionEnds(page: Page): Promise<{ anchor: Point; focus: Point }> {
	return page.evaluate(() => {
		const point = (node: Node | null, offset: number) => {
			const element = node instanceof Element ? node : node?.parentElement;
			const row = element?.closest('[data-editor-line]');
			if (!node || !row) return null;
			const line = Number(row.getAttribute('data-editor-line'));
			const text = element?.closest('[data-line-text]');
			if (!text) return { line, offset: null };
			const before = document.createRange();
			before.selectNodeContents(text);
			before.setEnd(node, offset);
			return { line, offset: before.toString().replaceAll('​', '').length };
		};
		const selection = window.getSelection()!;
		return {
			anchor: point(selection.anchorNode, selection.anchorOffset),
			focus: point(selection.focusNode, selection.focusOffset)
		};
	});
}

/** A plain line and three tasks in the open composer, the caret at the end of the last. */
async function openChecklist(page: Page): Promise<void> {
	await openEmptyApp(page);
	await composerPrompt(page).click();
	const body = composer(page).getByRole('textbox', { name: 'Note body' });
	await body.click();
	// Enter in a task starts the next one.
	await body.pressSequentially('plain\n[ ] one\ntwo\nthree');
	await expect(composer(page).getByRole('checkbox', { name: 'Toggle item' })).toHaveCount(3);
	await expect.poll(async () => (await selectionEnds(page)).focus).toEqual({ line: 3, offset: 5 });
}

test("ArrowLeft at a task's text start reaches the row above in one press", async ({ page }) => {
	await openChecklist(page);
	await page.keyboard.press('Home');
	await expect.poll(async () => (await selectionEnds(page)).focus).toEqual({ line: 3, offset: 0 });

	await page.keyboard.press('ArrowLeft');

	await expect.poll(async () => (await selectionEnds(page)).focus).toEqual({ line: 2, offset: 3 });
});

test('a horizontal arrow crosses between plain rows in one press', async ({ page }) => {
	await openEmptyApp(page);
	await composerPrompt(page).click();
	const body = composer(page).getByRole('textbox', { name: 'Note body' });
	await body.click();
	await body.pressSequentially('first\nsecond');
	await page.keyboard.press('Home');
	await expect.poll(async () => (await selectionEnds(page)).focus).toEqual({ line: 1, offset: 0 });

	await page.keyboard.press('ArrowLeft');
	await expect.poll(async () => (await selectionEnds(page)).focus).toEqual({ line: 0, offset: 5 });

	await page.keyboard.press('ArrowRight');
	await expect.poll(async () => (await selectionEnds(page)).focus).toEqual({ line: 1, offset: 0 });
});

test("ArrowRight at a row's end reaches the next task's text in one press", async ({ page }) => {
	await openChecklist(page);
	await page.keyboard.press('ArrowUp');
	await page.keyboard.press('End');
	await expect.poll(async () => (await selectionEnds(page)).focus).toEqual({ line: 2, offset: 3 });

	await page.keyboard.press('ArrowRight');

	await expect.poll(async () => (await selectionEnds(page)).focus).toEqual({ line: 3, offset: 0 });
});

test('Shift+ArrowLeft across a task boundary selects the line break in one press', async ({
	page
}) => {
	await openChecklist(page);
	await page.keyboard.press('Home');
	await expect.poll(async () => (await selectionEnds(page)).focus).toEqual({ line: 3, offset: 0 });

	await page.keyboard.press('Shift+ArrowLeft');

	await expect
		.poll(() => selectionEnds(page))
		.toEqual({ anchor: { line: 3, offset: 0 }, focus: { line: 2, offset: 3 } });
});

test('Shift+ArrowLeft takes a selection back across a task boundary, a step a press', async ({
	page
}) => {
	await openChecklist(page);
	await page.keyboard.press('ArrowUp');
	await page.keyboard.press('End');
	const end = { line: 2, offset: 3 };
	await expect.poll(async () => (await selectionEnds(page)).focus).toEqual(end);
	// Each press is the browser's move and then the editor's: the next one waits for both.
	const steps = [
		['Shift+ArrowRight', 0],
		['Shift+ArrowRight', 1],
		['Shift+ArrowLeft', 0]
	] as const;
	for (const [key, offset] of steps) {
		await page.keyboard.press(key);
		await expect
			.poll(() => selectionEnds(page))
			.toEqual({ anchor: end, focus: { line: 3, offset } });
	}

	await page.keyboard.press('Shift+ArrowLeft');

	await expect.poll(() => selectionEnds(page)).toEqual({ anchor: end, focus: end });
});

test('the empty task arrow keeps the caret in the body and follows Tab and Shift+Tab', async ({
	page
}) => {
	await openChecklist(page);
	const body = composer(page).getByRole('textbox', { name: 'Note body' });
	await page.keyboard.press('Enter');
	const indent = body.getByRole('button', { name: 'Make sub-task' });
	await indent.press('Enter');
	await expect(body.getByRole('button', { name: 'Make top-level task' })).toBeVisible();
	await expect(body).toBeFocused();
	await page.keyboard.press('Shift+Tab');
	await expect(indent).toBeVisible();
	await page.keyboard.press('Tab');
	await page.keyboard.type('child');
	await expect(body.locator('[data-task-row]')).toHaveCount(4);
	await expect(body.getByRole('checkbox', { name: 'Toggle sub-task' })).toHaveCount(1);
	await expect.poll(async () => (await selectionEnds(page)).focus).toEqual({ line: 4, offset: 5 });
});

test('dragging a selection back over a checkbox puts the handle at the label start', async ({
	page
}) => {
	await openChecklist(page);
	const rows = composer(page).locator('[data-task-row]');
	const last = (await rows.last().locator('[data-line-text]').boundingBox())!;
	const box = (await rows.first().getByRole('checkbox').boundingBox())!;
	await page.mouse.move(last.x + last.width - 10, last.y + last.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x + 1, box.y + box.height / 2, { steps: 10 });
	await page.mouse.up();
	await expect
		.poll(() => selectionEnds(page))
		.toEqual({ anchor: { line: 3, offset: 5 }, focus: { line: 1, offset: 0 } });
	await page.keyboard.press('Backspace');
	await expect(rows).toHaveCount(0);
	await expect(composer(page).locator('[data-line-text]').first()).toHaveText('plain');
});
