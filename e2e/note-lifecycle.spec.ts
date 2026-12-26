import { expect, test, type Page } from '@playwright/test';
import { composer, composerPrompt, createNote, editor, noteCard, openEmptyApp } from './app';

async function openNote(page: Page) {
	await openEmptyApp(page);
	await createNote(page, 'Draft');
	await noteCard(page, 'Draft').click();
	await expect(page).toHaveURL(/note=/);
	await expect(editor(page)).toBeVisible();
	return editor(page);
}

test('steady typing checkpoints before a pause and the last input survives reload', async ({
	page
}) => {
	const dialog = await openNote(page);
	const body = dialog.getByRole('textbox', { name: 'Note body' });
	await body.click();
	const text = 'writing continuously';
	await page.keyboard.type(text, { delay: 210 });
	// The feed reads the store. A trailing debounce alone would still leave this blank.
	await expect(noteCard(page, 'Draft')).toContainText('writing', { timeout: 350 });
	await page.reload();
	await expect(body).toContainText(text);
});

test('pagehide journals an uncommitted title synchronously', async ({ page }) => {
	const dialog = await openNote(page);
	await dialog.getByPlaceholder('Title', { exact: true }).fill('Before leaving');
	expect(
		await page.evaluate(() => {
			window.dispatchEvent(new Event('pagehide'));
			return Object.keys(localStorage).some(
				(key) =>
					key.startsWith('scrapscache-notes-pending:') &&
					JSON.parse(localStorage.getItem(key)!).value.title === 'Before leaving'
			);
		})
	).toBe(true);
});

test('an emptied note can be recovered with Undo', async ({ page }) => {
	const dialog = await openNote(page);
	await dialog.getByPlaceholder('Title', { exact: true }).fill('');
	await dialog.getByRole('button', { name: 'Close note' }).click();
	await expect(dialog).toBeHidden();
	await expect(page.locator('[data-undo-bar]')).toContainText('Moved to trash');
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(noteCard(page, 'Draft')).toBeVisible();
});

test('a remote permanent deletion releases the feed and preserves pending text under a fresh id', async ({
	page
}) => {
	const dialog = await openNote(page);
	const body = dialog.getByRole('textbox', { name: 'Note body' });
	await body.click();
	await page.keyboard.type('Keep this');
	// Deliver a tombstone through the same device store and broadcast as a sibling
	// window. This also runs against the production bundle, without a test-only API.
	await page.evaluate(async () => {
		const prefix = 'scrapscache-profile-';
		const name = (await indexedDB.databases()).find((db) => db.name?.startsWith(prefix))?.name;
		const id = new URLSearchParams(location.hash.slice(1)).get('note');
		if (!name || !id) throw new Error('Missing open workspace');
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open(name);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const tx = db.transaction(['notes', 'sync-state'], 'readwrite');
		tx.objectStore('notes').delete(id);
		tx.objectStore('sync-state').put({ [id]: Date.now() }, 'scrapscache-idb-note-tombstones');
		await new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onabort = () => reject(tx.error);
		});
		db.close();
		const channel = new BroadcastChannel('scrapscache-sync-channel');
		channel.postMessage({ type: 'local-sync-complete', pid: name.slice(prefix.length) });
		channel.close();
	});
	await expect(dialog).toBeHidden();
	await expect(page.locator('html')).not.toHaveClass(/editor-open/);
	await expect(page).not.toHaveURL(/note=/);
	await expect(noteCard(page, 'Draft')).toContainText('Keep this');
	await composerPrompt(page).click();
	await expect(page.getByPlaceholder('Title', { exact: true })).toBeFocused();
});

test('Escape clears the label filter, then dismisses only the current popup', async ({ page }) => {
	const dialog = await openNote(page);
	await dialog.getByRole('button', { name: 'Labels' }).click();
	const search = page.getByRole('textbox', { name: 'Search labels' });
	// The popup takes focus a moment after it opens, ready for a label to be typed.
	await expect(search).toBeFocused();
	await search.fill('filter');
	await page.keyboard.press('Escape');
	await expect(search).toHaveValue('');
	await page.keyboard.press('Escape');
	await expect(search).toBeHidden();
	await expect(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Reminder', exact: true }).click();
	const picker = page.getByRole('dialog', { name: 'Reminder' });
	await expect(picker).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(picker).toBeHidden();
	await expect(dialog).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
});

test('Back dismisses the active popup before the note', async ({ page }) => {
	const dialog = await openNote(page);
	await dialog.getByRole('button', { name: 'Labels' }).click();
	const search = page.getByRole('textbox', { name: 'Search labels' });
	await expect(search).toBeVisible();
	await page.goBack();
	await expect(search).toBeHidden();
	await expect(dialog).toBeVisible();
	await expect(page).toHaveURL(/note=/);
	await page.goBack();
	await expect(dialog).toBeHidden();
});

test('on a phone, Back closes what covers the page before it goes back', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await openEmptyApp(page);
	const tab = (name: string) =>
		page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
	const title = page.locator('[data-view-title]');
	const search = page.getByRole('combobox', { name: 'Search notes, labels and actions' });
	/** Which entry of the tab's history this is. */
	const entry = () => page.evaluate<number>('navigation.currentEntry.index');
	const start = await entry();

	await tab('Labels').click();
	await expect(title).toHaveText('Labels');
	await expect.poll(entry).toBe(start + 1);
	// A reload comes back to Labels, on the same entry.
	await page.reload();
	await expect(title).toHaveText('Labels');
	await tab('Search').click();
	await expect(search).toBeFocused();
	await expect.poll(entry).toBe(start + 2);
	await page.goBack();
	await expect(search).toHaveCount(0);
	await expect(title).toHaveText('Labels');
	await page.goBack();
	await expect(tab('Notes')).toHaveAttribute('aria-current', 'page');

	// Closed by its own button, Search leaves no Back behind that does nothing.
	await tab('Kanban').click();
	await expect(page).toHaveURL(/\/kanban$/);
	const board = await entry();
	await tab('Search').click();
	await expect.poll(entry).toBe(board + 1);
	await page.getByRole('button', { name: 'Close search' }).click();
	await expect(search).toHaveCount(0);
	await expect.poll(entry).toBe(board);
	await page.goBack();
	await expect(page).toHaveURL(/\/$/);
});

test('a reload or another address goes through with the bar open on a phone, and Back still closes it', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await openEmptyApp(page);
	const title = composer(page).getByPlaceholder('Title', { exact: true });
	const open = async (text: string) => {
		await composerPrompt(page).click();
		await title.fill(text);
		await page.waitForFunction(() => JSON.stringify(history.state).includes('composer'));
	};
	await open('Kept over a reload');
	await page.reload();
	await expect(noteCard(page, 'Kept over a reload')).toBeVisible();

	await open('Kept on the way out');
	await page.evaluate(() => location.assign('/privacy'));
	await expect(page).toHaveURL(/\/privacy$/);
	await page.goto('/');
	await expect(noteCard(page, 'Kept on the way out')).toBeVisible();

	// Put away while a slow load is under way, the bar must not stop it either.
	await open('Closed meanwhile');
	await page.route('**/terms', async (route) => {
		await new Promise((resolve) => setTimeout(resolve, 600));
		await route.continue();
	});
	await page.evaluate(() => {
		location.assign('/terms');
		const buttons = document.querySelectorAll<HTMLElement>('[data-note-composer] button');
		const done = [...buttons].find((button) => button.textContent?.trim() === 'Done')!;
		setTimeout(() => done.click(), 50);
	});
	await expect(page).toHaveURL(/\/terms$/);

	await page.goto('/');
	await open('Closed by Back');
	await page.goBack();
	await expect(title).toBeHidden();
	await expect(page).toHaveURL(/\/$/);
});

test('only empty page space focuses the body', async ({ page }) => {
	const dialog = await openNote(page);
	const body = dialog.getByRole('textbox', { name: 'Note body' });
	for (const part of ['header', 'footer', '[data-note-meta]']) {
		await dialog.locator(part).dispatchEvent('click');
		await expect(body).not.toBeFocused();
	}
	await dialog.locator('[data-note-title]').locator('..').dispatchEvent('click');
	await expect(body).toBeFocused();
});

test('a failed local write brings the editor back with the unsaved draft', async ({ page }) => {
	const dialog = await openNote(page);
	await page.evaluate(() => {
		const put = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function (...args) {
			if (this.name === 'notes') throw new DOMException('Storage full', 'QuotaExceededError');
			return put.apply(this, args);
		};
	});
	const title = dialog.getByPlaceholder('Title', { exact: true });
	await title.fill('Still here');
	await dialog.getByRole('button', { name: 'Close note' }).click();
	await expect(dialog.getByRole('alert')).toContainText('Could not save');
	await expect(title).toHaveValue('Still here');
	// By key: a second click this soon, on the button that came back, counts as a double click.
	await dialog.getByRole('button', { name: 'Close note' }).press('Enter');
	await expect(page).not.toHaveURL(/note=/);
	await composerPrompt(page).click();
	await expect(page.getByPlaceholder('Title', { exact: true })).toBeFocused();
	await expect(dialog).toBeHidden();
});

test('one Escape dismisses the Share menu and leaves the note open', async ({ page }) => {
	const dialog = await openNote(page);
	await dialog.getByRole('button', { name: 'Share', exact: true }).click();
	const menu = page.getByRole('menu', { name: 'Share' });
	await expect(menu).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();
	await expect(dialog).toBeVisible();
});
