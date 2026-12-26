import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import type { Layout, Navigation } from '../src/lib/layout.svelte';
import { topbarPlan, type ComposerDock, type Screen } from '../src/lib/topbarPlan';
import {
	DUO_COLUMN_INSETS,
	composerPrompt,
	createNote,
	editor,
	noteCard,
	openEmptyApp,
	openTopbarSearch,
	openWithSideColumn,
	quickAction
} from './app';

type DeviceShape = {
	name: string;
	viewport: { width: number; height: number };
	hasTouch: boolean;
	sideColumn: boolean;
	layout: Layout;
	narrow: boolean;
	navigation: Navigation;
};

const DEVICES: readonly DeviceShape[] = [
	{
		name: 'phone',
		viewport: { width: 390, height: 844 },
		hasTouch: true,
		sideColumn: false,
		layout: 'phone',
		narrow: true,
		navigation: 'tabBar'
	},
	{
		name: 'tablet',
		viewport: { width: 768, height: 1024 },
		hasTouch: true,
		sideColumn: false,
		layout: 'wide',
		narrow: false,
		navigation: 'sidebar'
	},
	{
		name: 'desktop',
		viewport: { width: 1280, height: 800 },
		hasTouch: false,
		sideColumn: false,
		layout: 'wide',
		narrow: false,
		navigation: 'sidebar'
	},
	{
		name: 'duo-folded',
		viewport: { width: 417, height: 606 },
		hasTouch: true,
		sideColumn: true,
		layout: 'duoFolded',
		narrow: true,
		navigation: 'rail'
	},
	{
		name: 'duo-open',
		viewport: { width: 1050, height: 739 },
		hasTouch: true,
		sideColumn: true,
		layout: 'duoOpen',
		narrow: false,
		navigation: 'rail'
	}
];

const LABEL_NAME = 'Work';

const VIEW_TITLES: Record<Screen, string> = {
	notes: 'Notes',
	label: LABEL_NAME,
	archive: 'Archive',
	trash: 'Trash',
	kanban: 'Kanban',
	reminders: 'Reminders',
	labels: 'Labels'
};

function screensFor(device: DeviceShape): readonly Screen[] {
	const base: Screen[] = ['notes', 'label', 'archive', 'trash', 'kanban', 'reminders'];
	return device.navigation === 'sidebar' ? base : [...base, 'labels'];
}

function composerDockFor(device: DeviceShape, screen: Screen): ComposerDock {
	if (device.navigation === 'rail') return 'none';
	return screen === 'notes' || screen === 'label' || screen === 'reminders' ? 'docked' : 'none';
}

async function seedWorkspace(page: Page, device: DeviceShape): Promise<void> {
	if (device.sideColumn) {
		await openWithSideColumn(page);
		const stack = page.locator('[data-column-stack]');
		for (const title of ['Tagged note', 'Plain note']) {
			await stack.getByRole('button', { name: 'New note' }).click();
			await expect(editor(page).getByRole('textbox', { name: 'Note body' })).toBeFocused();
			await editor(page).getByPlaceholder('Title', { exact: true }).fill(title);
			await page.keyboard.press('Escape');
			await expect(editor(page)).toHaveCount(0);
			await expect(noteCard(page, title)).toBeVisible();
		}
	} else {
		await openEmptyApp(page);
		await createNote(page, 'Tagged note', 'Tagged body');
		await createNote(page, 'Plain note');
	}

	await quickAction(noteCard(page, 'Tagged note'), 'Add label…');
	const labelsDialog = page.getByRole('dialog').filter({ hasText: 'Labels' });
	await labelsDialog.getByPlaceholder('Search or create a label…').fill(LABEL_NAME);
	await labelsDialog.getByRole('button', { name: 'Create label' }).click();
	await expect(labelsDialog.getByRole('checkbox', { name: LABEL_NAME })).toBeChecked();
	await labelsDialog.getByRole('button', { name: 'Done' }).click();
	await expect(labelsDialog).toHaveCount(0);
	await expect(noteCard(page, 'Tagged note')).toContainText(LABEL_NAME);
}

async function navigateToScreen(page: Page, device: DeviceShape, screen: Screen): Promise<void> {
	if (device.navigation === 'sidebar') {
		if (screen === 'label') {
			await page
				.getByRole('region', { name: 'Labels' })
				.getByRole('button', { name: LABEL_NAME, exact: true })
				.click();
		} else {
			await page
				.getByRole('navigation', { name: 'Main navigation' })
				.getByRole('button', { name: VIEW_TITLES[screen], exact: true })
				.click();
		}
		await expect(page.getByRole('heading', { name: VIEW_TITLES[screen], level: 1 })).toBeAttached();
		return;
	}

	const nav = page.getByRole('navigation', { name: 'Main', exact: true });
	if (screen === 'labels') {
		await nav.getByRole('button', { name: 'Labels', exact: true }).click();
		await expect(page.locator('[data-labels-screen]')).toBeVisible();
		return;
	}

	if (screen === 'notes' || screen === 'kanban' || screen === 'reminders') {
		await nav.getByRole('button', { name: VIEW_TITLES[screen], exact: true }).click();
	} else {
		const labelsScreen = page.locator('[data-labels-screen]');
		if (!(await labelsScreen.isVisible())) {
			await nav.getByRole('button', { name: 'Labels', exact: true }).click();
			await expect(labelsScreen).toBeVisible();
		}
		await labelsScreen.getByRole('button', { name: VIEW_TITLES[screen], exact: true }).click();
	}
	await expect(page.locator('[data-labels-screen]')).toHaveCount(0);
	await expect(page.getByRole('heading', { name: VIEW_TITLES[screen], level: 1 })).toBeAttached();
}

async function assertLayoutInvariants(
	page: Page,
	header: Locator,
	device: DeviceShape
): Promise<void> {
	// The document must not scroll sideways.
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth
	);
	expect(overflow, 'document horizontal overflow').toBeLessThanOrEqual(0);

	// Every visible direct child of the header lies inside the app frame and does not overlap another.
	const frame = await page.locator('.app-viewport').evaluate((el) => {
		const r = el.getBoundingClientRect();
		return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
	});
	if (device.sideColumn) {
		expect(frame.right).toBeLessThanOrEqual(device.viewport.width - DUO_COLUMN_INSETS.right + 0.5);
	}

	const headerCheck = await header.evaluate((el, bounds) => {
		const rects: Array<{
			label: string;
			left: number;
			right: number;
			top: number;
			bottom: number;
		}> = [];
		const outOfFrame: string[] = [];
		for (const child of Array.from(el.children)) {
			const style = getComputedStyle(child);
			if (
				style.display === 'none' ||
				style.display === 'contents' ||
				style.visibility === 'hidden'
			) {
				continue;
			}
			const r = child.getBoundingClientRect();
			if (r.width <= 0 || r.height <= 0) continue;
			const label =
				child.getAttribute('aria-label') ||
				child.getAttribute('role') ||
				child.getAttribute('data-composer-dock') ||
				child.tagName.toLowerCase();
			if (
				r.left < bounds.left - 0.5 ||
				r.right > bounds.right + 0.5 ||
				r.top < bounds.top - 0.5 ||
				r.bottom > bounds.bottom + 0.5
			) {
				outOfFrame.push(label);
			}
			rects.push({ label, left: r.left, right: r.right, top: r.top, bottom: r.bottom });
		}

		const overlaps: string[] = [];
		for (let i = 0; i < rects.length; i++) {
			for (let j = i + 1; j < rects.length; j++) {
				const a = rects[i];
				const b = rects[j];
				const horiz = a.right > b.left + 0.5 && b.right > a.left + 0.5;
				const vert = a.bottom > b.top + 0.5 && b.bottom > a.top + 0.5;
				if (horiz && vert) overlaps.push(`${a.label} <> ${b.label}`);
			}
		}
		return { visibleCount: rects.length, outOfFrame, overlaps };
	}, frame);

	expect(headerCheck.visibleCount).toBeGreaterThan(0);
	expect(headerCheck.outOfFrame, 'header children outside frame').toEqual([]);
	expect(headerCheck.overlaps, 'overlapping header children').toEqual([]);
}

/**
 * What is wrong with a menu's controls: a row's name running into its choices, choices
 * past the menu's edge, or the colour dots in uneven lines.
 */
function controlFaults(menu: Element): string[] {
	const faults: string[] = [];
	const box = menu.getBoundingClientRect();
	for (const choices of menu.querySelectorAll('[role=group][aria-labelledby]')) {
		const name = document.getElementById(choices.getAttribute('aria-labelledby')!);
		// A section's heading stands inside its group; a row's name stands beside it.
		if (!name || choices.contains(name)) continue;
		const words = document.createRange();
		words.selectNodeContents(name);
		const label = words.getBoundingClientRect();
		const group = choices.getBoundingClientRect();
		const apart = label.right <= group.left + 0.5 || label.bottom <= group.top + 0.5;
		const inside = group.left >= box.left && group.right <= box.right + 0.5;
		if (!apart || !inside) faults.push(name.textContent!.trim());
	}
	const lines = new Map<number, number>();
	for (const dot of menu.querySelector('[aria-label="Dark blue"]')?.parentElement?.children ?? []) {
		const top = Math.round(dot.getBoundingClientRect().top);
		lines.set(top, (lines.get(top) ?? 0) + 1);
	}
	if (new Set(lines.values()).size > 1) faults.push(`colours: ${[...lines.values()].join(' + ')}`);
	return faults;
}

/**
 * Open a control's menu, check it stays inside the app frame, and put it away with Escape.
 * A control in iPhone Duo's column opens its menu beside itself: that menu may pass the
 * frame's edge, up to the control.
 */
async function assertMenuInFrame(page: Page, trigger: Locator, inColumn = false): Promise<void> {
	await trigger.click();
	const menu = page.getByRole('menu');
	await expect(menu).toHaveCount(1);
	await expect(menu).toBeVisible();
	await expect
		.poll(async () => {
			const [frame, box, control] = await Promise.all([
				page.locator('.app-viewport').boundingBox(),
				menu.boundingBox(),
				trigger.boundingBox()
			]);
			if (!frame || !box || !control) return false;
			const right = inColumn ? control.x : frame.x + frame.width;
			return (
				box.x >= frame.x - 0.5 &&
				box.x + box.width <= right + 0.5 &&
				box.y >= frame.y - 0.5 &&
				box.y + box.height <= frame.y + frame.height + 0.5
			);
		})
		.toBe(true);
	expect(await menu.evaluate(controlFaults), 'menu controls').toEqual([]);
	await page.keyboard.press('Escape');
	await expect(menu).toHaveCount(0);
}

/** One search everywhere: an editable field, then Label, Filters and the magnifier. */
async function assertSearchField(page: Page, search: Locator): Promise<void> {
	await expect(search.getByRole('searchbox', { name: 'Search notes' })).toBeEditable();
	await expect(search.locator('[data-search-mark]')).toBeVisible();
	for (const name of ['Label', 'Filters']) {
		await assertMenuInFrame(page, search.getByRole('button', { name, exact: true }));
	}
}

async function assertCell(
	page: Page,
	device: DeviceShape,
	screen: Screen,
	testInfo: TestInfo
): Promise<{ x: number; width: number } | null> {
	const dock = composerDockFor(device, screen);
	const plan = topbarPlan(device.layout, screen, dock);
	const header = page.locator('header').first();
	const settingsName = device.narrow ? 'More' : 'Settings';

	// Lead control
	const sidebarToggle = header.getByRole('button', { name: 'Toggle sidebar', exact: true });
	const title = header.locator('[data-view-title]');
	if (plan.lead === 'sidebarToggle') {
		await expect(sidebarToggle).toBeVisible();
		await expect(title).toHaveCount(0);
	} else if (plan.lead === 'title') {
		await expect(sidebarToggle).toHaveCount(0);
		await expect(title).toBeVisible();
		await expect(title).toHaveText(VIEW_TITLES[screen]);
	} else {
		await expect(sidebarToggle).toHaveCount(0);
		await expect(title).toHaveCount(0);
	}

	// The note bar
	const noteBar = composerPrompt(page);
	if (dock === 'docked') await expect(noteBar).toBeVisible();
	else await expect(noteBar).toHaveCount(0);

	// Sync and settings placement
	if (plan.actions === 'column') {
		await expect(header.getByRole('button', { name: /^Sync settings/ })).toHaveCount(0);
		await expect(header.getByRole('button', { name: settingsName, exact: true })).toHaveCount(0);
		// The placeholder in the header stays empty once its controls are portalled into the stack.
		await expect(header.locator('[data-column-controls]')).toHaveCount(1);
		const stackActions = page.locator('[data-column-stack] [data-column-actions]');
		await expect(stackActions.getByRole('button', { name: /^Sync settings/ })).toBeVisible();
		await expect(
			stackActions.getByRole('button', { name: settingsName, exact: true })
		).toBeVisible();
	} else {
		await expect(header.getByRole('button', { name: /^Sync settings/ })).toBeVisible();
		await expect(header.getByRole('button', { name: settingsName, exact: true })).toBeVisible();
	}

	// Resting layout invariants and contact-sheet screenshot
	await assertLayoutInvariants(page, header, device);
	await testInfo.attach(`${device.name}-${screen}`, {
		body: await page.screenshot({ animations: 'disabled' }),
		contentType: 'image/png'
	});

	await assertMenuInFrame(
		page,
		page.getByRole('button', { name: settingsName, exact: true }),
		plan.actions === 'column'
	);

	if (screen === 'notes') {
		const actions = noteCard(page, 'Plain note').getByRole('button', { name: 'Note actions' });
		await assertMenuInFrame(page, actions);
	}

	const search = header.getByRole('search');
	let field: { x: number; width: number } | null = null;
	if (plan.search === 'field') {
		await assertSearchField(page, search);
		field = await search.boundingBox();
	} else {
		await expect(search).toHaveCount(0);
	}
	if (plan.search === 'swap') {
		// The note bar rests here; its Search button brings the field in its place.
		await openTopbarSearch(page);
		await expect(noteBar).toHaveCount(0);
		await assertSearchField(page, search);
		field = await search.boundingBox();
		await header.getByRole('button', { name: 'Close search', exact: true }).click();
		await expect(search).toHaveCount(0);
		await expect(noteBar).toBeVisible();
	}
	return field;
}

for (const device of DEVICES) {
	test.describe(`layout matrix: ${device.name}`, () => {
		test.use({ viewport: device.viewport, hasTouch: device.hasTouch });

		test('every screen matches topbarPlan and layout invariants', async ({ page }, testInfo) => {
			await seedWorkspace(page, device);
			const fields: Record<string, { x: number; width: number }> = {};

			for (const screen of screensFor(device)) {
				await test.step(screen, async () => {
					if (screen !== 'notes') {
						await navigateToScreen(page, device, screen);
					}
					const field = await assertCell(page, device, screen, testInfo);
					if (field) fields[screen] = { x: Math.round(field.x), width: Math.round(field.width) };
				});
			}

			// Beside iPhone Duo's column the view's name heads the bar, and takes what it needs.
			if (device.layout === 'duoFolded') return;
			expect(
				new Set(Object.values(fields).map((box) => JSON.stringify(box))).size,
				JSON.stringify(fields)
			).toBeLessThanOrEqual(1);
		});
	});
}

/** Every state the sidebar was in when a frame was drawn: whether it stood there at all. */
async function watchSidebar(page: Page): Promise<() => Promise<boolean[]>> {
	await page.addInitScript(() => {
		const seen: boolean[] = [];
		Object.assign(window, { sidebarFrames: seen });
		const frame = () => {
			if (document.querySelector('main')) seen.push(document.querySelector('aside') !== null);
			requestAnimationFrame(frame);
		};
		requestAnimationFrame(frame);
	});
	return () =>
		page.evaluate(() => (window as unknown as { sidebarFrames: boolean[] }).sidebarFrames);
}

test('hiding the sidebar gives the feed its room in one step', async ({ page }) => {
	await openEmptyApp(page);
	await expect(page.locator('aside')).toBeVisible();
	const next = await page.evaluate(async () => {
		document.querySelector<HTMLElement>('[aria-label="Toggle sidebar"]')!.click();
		await new Promise((resolve) => requestAnimationFrame(resolve));
		return {
			sidebar: document.querySelector('aside') !== null,
			feedLeft: document.querySelector('main')!.getBoundingClientRect().x
		};
	});
	expect(next).toEqual({ sidebar: false, feedLeft: 0 });
});

test.describe('an open iPhone Duo', () => {
	test.use({ viewport: { width: 1050, height: 739 }, hasTouch: true });

	test('starts without the sidebar for a single frame', async ({ page }) => {
		const frames = await watchSidebar(page);
		await openWithSideColumn(page);
		await expect.poll(async () => (await frames()).length).toBeGreaterThan(10);
		expect((await frames()).filter(Boolean)).toHaveLength(0);
	});
});

test.describe('a phone on its side', () => {
	test.use({ viewport: { width: 734, height: 343 }, hasTouch: true });

	test('the Labels screen scrolls to every label, then to Archive and Trash', async ({ page }) => {
		await openEmptyApp(page);
		await createNote(page, 'Tagged note');
		await quickAction(noteCard(page, 'Tagged note'), 'Add label…');
		const query = page.getByRole('dialog').getByPlaceholder('Search or create a label…');
		for (const name of ['Alpha', 'Beta', 'Gamma', 'Omega']) {
			await query.fill(name);
			await query.press('Enter');
			await expect(page.getByRole('checkbox', { name })).toBeChecked();
		}
		await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
		await expect(page.getByRole('dialog')).toHaveCount(0);

		await page
			.getByRole('navigation', { name: 'Main', exact: true })
			.getByRole('button', { name: 'Labels', exact: true })
			.click();
		const labels = page.locator('[data-labels-screen]');
		await expect(labels.getByRole('button', { name: /^Alpha/ })).toBeInViewport({ ratio: 1 });
		const trash = labels.getByRole('button', { name: 'Trash', exact: true });
		await trash.scrollIntoViewIfNeeded();
		await expect(trash).toBeInViewport({ ratio: 1 });
		await labels.getByRole('button', { name: /^Omega/ }).click();
		await expect(page).toHaveTitle(/^Omega/);
	});
});
