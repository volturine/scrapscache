import { describe, expect, it } from 'vitest';
import type { Layout } from './layout.svelte.js';
import {
	SCREEN_SEARCH,
	topbarPlan,
	type ComposerDock,
	type Screen,
	type TopbarPlan
} from './topbarPlan.js';

const VIEWS: readonly Screen[] = ['notes', 'label', 'archive', 'trash', 'kanban', 'reminders'];
const ANY: readonly ComposerDock[] = ['none', 'docked', 'overlay'];
const NOT_DOCKED: readonly ComposerDock[] = ['none', 'overlay'];

const CASES: ReadonlyArray<
	[Layout, readonly Screen[], readonly ComposerDock[], TopbarPlan['lead'], TopbarPlan['search']]
> = [
	['wide', VIEWS, NOT_DOCKED, 'sidebarToggle', 'field'],
	['wide', VIEWS, ['docked'], 'sidebarToggle', 'swap'],
	['phone', [...VIEWS, 'labels'], NOT_DOCKED, 'title', 'none'],
	['phone', VIEWS, ['docked'], 'none', 'none'],
	['duoFolded', VIEWS, ANY, 'title', 'field'],
	['duoFolded', ['labels'], ANY, 'title', 'none'],
	['duoOpen', VIEWS, ANY, 'none', 'field'],
	['duoOpen', ['labels'], ANY, 'title', 'none']
];

describe('topbarPlan', () => {
	it.each(CASES)('%s, %j, composer %j: lead %s, search %s', (layout, screens, docks, ...slots) => {
		const [lead, search] = slots;
		const actions = layout === 'duoFolded' || layout === 'duoOpen' ? 'column' : 'bar';
		for (const screen of screens) {
			for (const dock of docks) {
				expect(topbarPlan(layout, screen, dock), `${screen}, ${dock}`).toEqual({
					lead,
					search,
					actions
				});
			}
		}
	});

	it('gives every screen its search', () => {
		expect(SCREEN_SEARCH).toEqual({
			notes: 'filtered',
			label: 'filtered',
			archive: 'filtered',
			trash: 'filtered',
			kanban: 'plain',
			reminders: 'plain',
			labels: 'none'
		});
	});
});
