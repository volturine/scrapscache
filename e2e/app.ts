import { expect, type CDPSession, type Locator, type Page } from '@playwright/test';

/** Safe-area insets iPhone Duo reports for its side status column (right edge). */
export const DUO_COLUMN_INSETS = { top: 0, right: 84, bottom: 34, left: 0 } as const;

/** Open the app on an empty workspace with iPhone Duo's side column emulated via CDP. */
export async function openWithSideColumn(
	page: Page,
	side: 'left' | 'right' = 'right',
	path = '/'
): Promise<CDPSession> {
	const session = await page.context().newCDPSession(page);
	const insets =
		side === 'right'
			? DUO_COLUMN_INSETS
			: {
					...DUO_COLUMN_INSETS,
					right: DUO_COLUMN_INSETS.left,
					left: DUO_COLUMN_INSETS.right
				};
	await session.send('Emulation.setSafeAreaInsetsOverride', { insets });
	// Not openEmptyApp: beside the column there is no composer to wait for.
	await page.addInitScript(() => localStorage.setItem('scrapscache-seeded', '1'));
	await page.goto(path);
	await expect(page.locator('html')).toHaveAttribute('data-side-column', side);
	await expect(page.getByRole('heading', { level: 1 })).toBeAttached();
	return session;
}

/**
 * Load another view by its address, or this one again. A menu or dialog that has just
 * closed is still taking its history entry away, and that Back would stop a load already
 * under way.
 */
export async function loadView(page: Page, path = page.url()): Promise<void> {
	await page.waitForFunction(() => !JSON.stringify(history.state).includes('layers'));
	if (path === page.url()) await page.reload();
	else await page.goto(path);
}

/** Open the app on an empty workspace: no starter notes, sidebar as the desktop layout shows it. */
export async function openEmptyApp(page: Page, path = '/'): Promise<void> {
	await page.addInitScript(() => localStorage.setItem('scrapscache-seeded', '1'));
	await page.goto(path);
	await expect(composerPrompt(page)).toBeVisible();
}

/** The "Take a note…" bar in the top bar, closed or open. */
export function composer(page: Page): Locator {
	return page.getByRole('region', { name: 'New note' });
}

/** Enter search mode on a desktop view with a composer and return its search input. */
export async function openTopbarSearch(page: Page): Promise<Locator> {
	await page.getByRole('button', { name: 'Search notes', exact: true }).click();
	const field = page
		.getByRole('search')
		.getByRole('searchbox', { name: 'Search notes', exact: true });
	await expect(field).toBeFocused();
	return field;
}

/** The closed bar's prompt; the empty state has a "Take a note" button of its own. */
export function composerPrompt(page: Page): Locator {
	return composer(page).getByRole('button', { name: /^Take a note/ });
}

export function editor(page: Page): Locator {
	return page.getByRole('dialog', { name: 'Note editor' });
}

/** The open control of a note's card, matched by the card's exact title. */
export function noteCardOpen(page: Page, title: string): Locator {
	return page.getByRole('button', { name: new RegExp(`^Open ${escape(title)}(,|$)`) });
}

/** The card of a note in the feed: the article holding its open control and quick actions. */
export function noteCard(page: Page, title: string): Locator {
	return page.getByRole('article').filter({ has: noteCardOpen(page, title) });
}

/** Create a note in the composer and put it away, so the feed shows its card. */
export async function createNote(page: Page, title: string, body?: string): Promise<void> {
	await composerPrompt(page).click();
	const bar = composer(page);
	const titleBox = bar.getByPlaceholder('Title', { exact: true });
	const bodyBox = bar.getByRole('textbox', { name: 'Note body' });
	await expect(titleBox).toBeFocused();
	await titleBox.fill(title);
	if (body) {
		await bodyBox.click();
		await bodyBox.pressSequentially(body);
	}
	await bar.getByRole('button', { name: 'Done' }).click();
	await expect(bodyBox).toBeHidden();
	await expect(noteCard(page, title)).toBeVisible();
	// The new card slides in, and cards around it may re-enter their columns; a
	// position read before that settles is not where anything will stay. An animation
	// cut short (its card replaced by a sync) rejects, which settles it just as well.
	await page.evaluate(() =>
		Promise.allSettled(document.getAnimations().map((animation) => animation.finished))
	);
}

/** Run one of a card's actions from its "…" menu. */
export async function quickAction(card: Locator, name: string): Promise<void> {
	await card.getByRole('button', { name: 'Note actions' }).click();
	await card
		.page()
		.getByRole('menu', { name: 'Note actions' })
		.getByRole('menuitem', { name, exact: true })
		.click();
}

/** Create a label from a card's "Add label…" dialog, which tags the note with it. */
export async function createLabel(page: Page, title: string, name: string): Promise<void> {
	await quickAction(noteCard(page, title), 'Add label…');
	const labels = page.getByRole('dialog').filter({ hasText: 'Labels' });
	await labels.getByPlaceholder('Search or create a label…').fill(name);
	await labels.getByRole('button', { name: 'Create label' }).click();
	await expect(labels.getByRole('checkbox', { name })).toBeChecked();
	await labels.getByRole('button', { name: 'Done' }).click();
	await expect(labels).toHaveCount(0);
}

/** Open a note from its card. */
export async function openCard(page: Page, title: string) {
	const openButton = noteCardOpen(page, title);
	await expect(openButton).toBeVisible();
	// Keyboard activation avoids the card's image/preview hit area while using
	// its real accessible open control.
	await openButton.focus();
	await page.keyboard.press('Enter');
	await expect(editor(page)).toBeVisible();
}

export async function closeEditor(page: Page) {
	await editor(page).getByRole('button', { name: 'Close note' }).click();
	await expect(editor(page)).toBeHidden();
}

/** A 512×256 PNG in two colours, large enough to crop. */
export async function createPng(
	page: Page,
	leftColor: string,
	rightColor: string
): Promise<Buffer> {
	const base64 = await page.evaluate(
		([left, right]) => {
			const canvas = document.createElement('canvas');
			canvas.width = 512;
			canvas.height = 256;
			const context = canvas.getContext('2d');
			if (!context) throw new Error('2D canvas is unavailable');
			context.fillStyle = left;
			context.fillRect(0, 0, 256, 256);
			context.fillStyle = right;
			context.fillRect(256, 0, 256, 256);
			context.fillStyle = '#ffffff';
			context.fillRect(200, 80, 112, 96);
			return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
		},
		[leftColor, rightColor]
	);
	return Buffer.from(base64, 'base64');
}

function escape(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
