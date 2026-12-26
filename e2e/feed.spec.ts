import { expect, test } from '@playwright/test';
import {
	composer,
	composerPrompt,
	createNote,
	editor,
	noteCard,
	openEmptyApp,
	quickAction
} from './app';

test('C7: clicking the top-left corner of a card opens the note instead of starting select mode', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'Corner test', 'Body line');

	const card = noteCard(page, 'Corner test');
	await card.click({ position: { x: 4, y: 4 } });

	await expect(editor(page)).toBeVisible();
	await expect(page.getByRole('toolbar', { name: 'Selected notes' })).toHaveCount(0);
	await editor(page).getByRole('button', { name: 'Close note' }).click();
	await expect(editor(page)).toBeHidden();
});

test('C9: creating additional notes keeps existing cards mounted without replaying entrance animation', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'First card', 'Stays mounted');

	const firstHandle = await noteCard(page, 'First card').elementHandle();
	expect(firstHandle).not.toBeNull();

	// Count animationstart events on the first card and its outer wrapper from BEFORE new notes are added.
	await noteCard(page, 'First card').evaluate((el) => {
		const outer = el.parentElement;
		let starts = 0;
		const count = () => {
			starts += 1;
		};
		el.addEventListener('animationstart', count);
		outer?.addEventListener('animationstart', count);
		(window as unknown as Record<string, () => number>).__readFirstCardAnimationStarts = () =>
			starts;
	});

	await createNote(page, 'Second card', 'Added second');
	await createNote(page, 'Third card', 'Added third');

	const sameAndQuiet = await noteCard(page, 'First card').evaluate((el, original) => {
		const readStarts = (window as unknown as Record<string, () => number>)
			.__readFirstCardAnimationStarts;
		return {
			sameElement: el === original,
			animationStarts: readStarts()
		};
	}, firstHandle);

	expect(sameAndQuiet).toEqual({ sameElement: true, animationStarts: 0 });
	await firstHandle!.dispose();
});

test('C10: switching to Archive and back preserves exact multi-row masonry positions without overlap', async ({
	page
}) => {
	await openEmptyApp(page);
	const specs = [
		{ title: 'Note A', body: 'Short' },
		{ title: 'Note B', body: 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7' },
		{ title: 'Note C', body: 'Medium\ncontent\nhere' },
		{ title: 'Note D', body: 'Alpha\nBeta\nGamma\nDelta\nEpsilon' },
		{ title: 'Note E', body: 'Second row card one\nExtra line' },
		{ title: 'Note F', body: 'Second row card two\nWith more\nlines' }
	];
	for (const spec of specs) {
		await createNote(page, spec.title, spec.body);
	}

	const measure = async () => {
		const positions: Record<string, { x: number; y: number; width: number; height: number }> = {};
		for (const { title } of specs) {
			const box = await noteCard(page, title).boundingBox();
			expect(box).not.toBeNull();
			positions[title] = box!;
		}
		return positions;
	};

	const before = await measure();
	// Verify a second row actually exists (positions genuinely depend on measured row-1 heights)
	// and that cards in the same column never overlap.
	const boxes = Object.values(before);
	const minY = Math.min(...boxes.map((b) => b.y));
	const hasSecondRow = boxes.some((b) => b.y > minY + 30);
	expect(hasSecondRow).toBe(true);
	for (let i = 0; i < boxes.length; i += 1) {
		for (let j = i + 1; j < boxes.length; j += 1) {
			const sameCol = Math.abs(boxes[i].x - boxes[j].x) < 10;
			if (!sameCol) continue;
			const [top, bottom] = boxes[i].y < boxes[j].y ? [boxes[i], boxes[j]] : [boxes[j], boxes[i]];
			expect(top.y + top.height).toBeLessThanOrEqual(bottom.y + 1);
		}
	}

	await page.getByRole('button', { name: 'Archive', exact: true }).click();
	await expect(page.getByText(/Archive notes you want to keep/)).toBeVisible();

	await page.getByRole('button', { name: 'Notes', exact: true }).click();
	await expect(noteCard(page, 'Note A')).toBeVisible();
	await page.evaluate(
		() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
	);

	const after = await measure();

	for (const { title } of specs) {
		expect(Math.abs(after[title].x - before[title].x)).toBeLessThanOrEqual(1);
		expect(Math.abs(after[title].y - before[title].y)).toBeLessThanOrEqual(1);
		expect(Math.abs(after[title].height - before[title].height)).toBeLessThanOrEqual(1);
	}
});

test('C13: untitled card clears the corner actions button on its first body line', async ({
	page
}) => {
	await openEmptyApp(page);
	await composerPrompt(page).click();
	const bar = composer(page);
	const bodyBox = bar.getByRole('textbox', { name: 'Note body' });
	await bodyBox.click();
	await bodyBox.pressSequentially(
		'An untitled first line long enough to reach across the entire width of the card'
	);
	await bar.getByRole('button', { name: 'Done' }).click();
	await expect(bodyBox).toBeHidden();

	const card = noteCard(
		page,
		'An untitled first line long enough to reach across the entire width of the card'
	);
	await expect(card).toBeVisible();

	const actionsBtn = card.getByRole('button', { name: 'Note actions' });
	const actionsBox = await actionsBtn.boundingBox();
	expect(actionsBox).not.toBeNull();

	const lineRights = await card
		.locator('[data-note-body-display] p')
		.first()
		.evaluate((p) => {
			const range = document.createRange();
			range.selectNodeContents(p);
			const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
			if (rects.length === 0) return { first: 0, later: 0 };
			const firstTop = rects[0].top;
			const firstLineRects = rects.filter((r) => Math.abs(r.top - firstTop) < 4);
			const laterLineRects = rects.filter((r) => r.top - firstTop >= 4);
			return {
				first: Math.max(...firstLineRects.map((r) => r.right)),
				later: laterLineRects.length ? Math.max(...laterLineRects.map((r) => r.right)) : 0
			};
		});

	expect(lineRights.first).toBeGreaterThan(0);
	expect(lineRights.first).toBeLessThanOrEqual(actionsBox!.x + 1);
	// F14: subsequent lines of the same wrapped paragraph use the full card width past the "…" button.
	expect(lineRights.later).toBeGreaterThan(actionsBox!.x);
});

test('C25: title-only card ends right under the title and long cards clip with a fade without trapping vertical scroll', async ({
	page
}) => {
	await openEmptyApp(page);
	await createNote(page, 'Buy milk');

	const titleCard = noteCard(page, 'Buy milk');
	const cardBox = await titleCard.boundingBox();
	const headingBox = await titleCard.getByRole('heading', { name: 'Buy milk' }).boundingBox();
	expect(cardBox).not.toBeNull();
	expect(headingBox).not.toBeNull();
	// Normal top+bottom card padding (~24px) plus hairline borders; never a ~50px blank void.
	expect(cardBox!.height - headingBox!.height).toBeLessThanOrEqual(36);

	const longLines = Array.from({ length: 28 }, (_, i) => `Long note line ${i + 1}`).join('\n');
	await createNote(page, 'Long note', longLines);

	const longCard = noteCard(page, 'Long note');
	const clip = longCard.locator('[data-card-body-clip]');
	await expect(clip).toHaveAttribute('data-card-clipped', '');
	const clipStyle = await clip.evaluate((el) => {
		const style = getComputedStyle(el);
		return {
			overflowY: style.overflowY,
			maskImage: style.maskImage || style.webkitMaskImage
		};
	});
	expect(clipStyle.overflowY).toBe('hidden');
	expect(clipStyle.maskImage).toContain('linear-gradient');
});

test.describe('phone feed ergonomics (390×844 touch)', () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

	test('C6: undo bar floats cleanly above the phone tab bar', async ({ page }) => {
		await openEmptyApp(page);
		await createNote(page, 'Archive me', 'Toast check');

		await quickAction(noteCard(page, 'Archive me'), 'Archive');
		const undoBar = page.locator('[data-undo-bar]');
		const tabBar = page.locator('[data-phone-tabs]');
		await expect(undoBar).toBeVisible();
		await expect(tabBar).toBeVisible();

		const undoBox = await undoBar.boundingBox();
		const tabBox = await tabBar.boundingBox();
		expect(undoBox).not.toBeNull();
		expect(tabBox).not.toBeNull();
		expect(undoBox!.y + undoBox!.height).toBeLessThanOrEqual(tabBox!.y);
	});

	test('C3: touch swiping a card in Trash never permanently deletes the note', async ({
		page,
		browserName
	}) => {
		test.skip(browserName !== 'chromium', 'Touch injection uses the Chromium protocol');
		await openEmptyApp(page);
		await createNote(page, 'Keep safe', 'Do not purge on swipe');

		await quickAction(noteCard(page, 'Keep safe'), 'Move to trash');
		await expect(noteCard(page, 'Keep safe')).toHaveCount(0);

		// Navigate to Trash via phone Labels tab -> Trash.
		await page.locator('[data-phone-tabs]').getByRole('button', { name: 'Labels' }).click();
		await page.getByRole('button', { name: 'Trash', exact: true }).click();

		const trashedCard = noteCard(page, 'Keep safe');
		await expect(trashedCard).toBeVisible();

		const touch = await page.context().newCDPSession(page);
		const swipeCard = async (deltaX: number) => {
			const box = (await trashedCard.boundingBox())!;
			const startX = deltaX > 0 ? box.x + 24 : box.x + box.width - 56;
			const y = box.y + box.height - 16;
			await touch.send('Input.dispatchTouchEvent', {
				type: 'touchStart',
				touchPoints: [{ x: startX, y, id: 1 }]
			});
			for (let step = 1; step <= 6; step++) {
				await touch.send('Input.dispatchTouchEvent', {
					type: 'touchMove',
					touchPoints: [{ x: startX + (deltaX * step) / 6, y, id: 1 }]
				});
			}
			await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		};

		// Swiping right (>120px) in Trash must NOT permanently delete the note.
		await swipeCard(140);
		await page.waitForTimeout(250);
		await expect(trashedCard).toBeVisible();

		// Swiping left in Trash restores the note immediately (still never deleted forever).
		await swipeCard(-140);
		await expect(trashedCard).toHaveCount(0);
		await page.locator('[data-phone-tabs]').getByRole('button', { name: 'Notes' }).click();
		await expect(noteCard(page, 'Keep safe')).toBeVisible();
	});
});
