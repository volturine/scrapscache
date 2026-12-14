import { expect, test, type Page } from '@playwright/test';
import { composerPrompt, createNote, editor, noteCard, openEmptyApp } from './app';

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
	// The popup takes focus a moment after it opens. A key pressed before that would
	// land wherever that focus ends up, not in the field.
	await expect(
		page.getByRole('dialog', { name: 'Labels' }).getByRole('button', { name: 'Done' })
	).toBeFocused();
	const search = page.getByRole('textbox', { name: 'Search labels' });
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
	await dialog.getByRole('button', { name: 'Close note' }).click();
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
