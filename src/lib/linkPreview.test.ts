import { describe, expect, it } from 'vitest';
import {
	extractHttpUrls,
	joinWrappedHttpUrls,
	localLinkCard,
	normalizePreviewUrl
} from './linkPreview';

describe('extractHttpUrls', () => {
	it('returns distinct HTTP(S) links in their note order', () => {
		expect(
			extractHttpUrls(
				'Read https://example.com/a then http://example.org/b. Again: https://example.com/a'
			)
		).toEqual(['https://example.com/a', 'http://example.org/b']);
	});

	it('keeps a bracket that is part of the address, not one around it', () => {
		expect(
			extractHttpUrls(
				'https://en.wikipedia.org/wiki/Mercury_(planet) (see https://example.com/a). (https://example.com/b_(c)).'
			)
		).toEqual([
			'https://en.wikipedia.org/wiki/Mercury_(planet)',
			'https://example.com/a',
			'https://example.com/b_(c)'
		]);
	});

	it('does not treat checklist syntax or bare domains as previews', () => {
		expect(extractHttpUrls('[ ] example.com\n[x] https://docs.example.com/guide')).toEqual([
			'https://docs.example.com/guide'
		]);
	});

	it('does not cap the number of distinct links', () => {
		const body = [1, 2, 3, 4, 5].map((n) => `https://example.com/${n}`).join('\n');
		expect(extractHttpUrls(body)).toHaveLength(5);
	});
});

describe('extractHttpUrls addresses', () => {
	it('keeps the fragment, so a link to a note or a section opens there', () => {
		expect(
			extractHttpUrls('https://notes.example/#w=ab&note=1 https://notes.example/#w=ab&note=2')
		).toEqual(['https://notes.example/#w=ab&note=1', 'https://notes.example/#w=ab&note=2']);
		expect(localLinkCard('https://notes.example/#w=ab&note=1')?.url).toBe(
			'https://notes.example/#w=ab&note=1'
		);
	});

	it.each([
		[
			'https://en.wikipedia.org/wiki/Rust_(programming_language)',
			'https://en.wikipedia.org/wiki/Rust_(programming_language)'
		],
		[
			'(https://en.wikipedia.org/wiki/Mercury_(planet)).',
			'https://en.wikipedia.org/wiki/Mercury_(planet)'
		],
		['[docs](https://a.example/b)', 'https://a.example/b'],
		['(see https://a.example/abc-def.)', 'https://a.example/abc-def'],
		['**https://a.example/page**', 'https://a.example/page'],
		['**see https://a.example/page**', 'https://a.example/page'],
		['~~https://a.example/gone~~', 'https://a.example/gone'],
		['**_https://a.example/both_**', 'https://a.example/both'],
		['„https://a.example/three“', 'https://a.example/three'],
		['https://a.example/more…', 'https://a.example/more'],
		// A mark nothing opened belongs to the address.
		['https://youtu.be/dQw4w9WgXc_', 'https://youtu.be/dQw4w9WgXc_'],
		['_new_ https://youtu.be/dQw4w9WgXc_', 'https://youtu.be/dQw4w9WgXc_'],
		['snake_case https://youtu.be/dQw4w9WgXc_', 'https://youtu.be/dQw4w9WgXc_'],
		['**https://youtu.be/dQw4w9WgXc_**', 'https://youtu.be/dQw4w9WgXc_']
	])('reads the address out of %s', (text, url) => {
		expect(extractHttpUrls(text)).toEqual([url]);
	});

	it('follows the marks of a line from one address to the next, and starts anew on the next line', () => {
		expect(
			extractHttpUrls(
				'**https://a.example/1** and **https://a.example/2** https://a.example/3_ then\n**open\nhttps://a.example/4**'
			)
		).toEqual([
			'https://a.example/1',
			'https://a.example/2',
			'https://a.example/3_',
			'https://a.example/4**'
		]);
	});

	it('reads a line of many bold links once', () => {
		const line = Array.from({ length: 5000 }, (_, n) => `**https://example.com/${n}**`).join(' ');
		const started = performance.now();
		expect(extractHttpUrls(line)).toHaveLength(5000);
		// Read again from its start for every link, the line took seconds.
		expect(performance.now() - started).toBeLessThan(500);
	});
});

describe('joinWrappedHttpUrls', () => {
	it('joins a query a paste wrapped onto the next line', () => {
		const wrapped =
			'what ever https://naysbaits.com/en-eu?\n_su_rec=Sn1GDAHB&__su_rec_id=9c3ebfa2-b7a6-43ba-b09b';
		expect(joinWrappedHttpUrls(wrapped)).toBe(
			'what ever https://naysbaits.com/en-eu?_su_rec=Sn1GDAHB&__su_rec_id=9c3ebfa2-b7a6-43ba-b09b'
		);
		expect(extractHttpUrls(wrapped)).toEqual([
			'https://naysbaits.com/en-eu?_su_rec=Sn1GDAHB&__su_rec_id=9c3ebfa2-b7a6-43ba-b09b'
		]);
	});

	it('joins a wrapped URL that is itself a checklist item', () => {
		expect(joinWrappedHttpUrls('[ ] https://shop.example/item?\n_id=abc')).toBe(
			'[ ] https://shop.example/item?_id=abc'
		);
	});

	it('does not join a URL wrapped on purpose inside a code fence', () => {
		const fenced = [
			'```bash',
			'curl https://api.example.com/x?',
			'_token=abcdefghijklmnopqrstuvwxyz0123456789',
			'```',
			'~~~',
			'curl https://api.example.com/y?',
			'_token=abc',
			'~~~',
			'https://shop.example/item?',
			'_id=abc'
		].join('\n');
		expect(joinWrappedHttpUrls(fenced)).toBe(
			[
				'```bash',
				'curl https://api.example.com/x?',
				'_token=abcdefghijklmnopqrstuvwxyz0123456789',
				'```',
				'~~~',
				'curl https://api.example.com/y?',
				'_token=abc',
				'~~~',
				'https://shop.example/item?_id=abc'
			].join('\n')
		);
	});

	it('leaves a line after a finished URL alone, even one starting with a separator', () => {
		for (const body of [
			'https://router.local/\nadmin\nhunter2',
			'https://example.com\n---',
			'https://example.com\n_important_',
			'https://example.com/search?\nthen look here',
			'https://example.com/search?\nnext'
		]) {
			expect(joinWrappedHttpUrls(body)).toBe(body);
		}
	});

	it('joins a break inside a slug, and a query that starts the next line', () => {
		expect(joinWrappedHttpUrls('https://example.com/long-\nslug')).toBe(
			'https://example.com/long-slug'
		);
		expect(joinWrappedHttpUrls('https://example.com/a\n?b=1')).toBe('https://example.com/a?b=1');
		expect(joinWrappedHttpUrls('https://example.com/a?b=1\n&c=2')).toBe(
			'https://example.com/a?b=1&c=2'
		);
	});

	it('leaves a word alone after a link whose id or token ends in a separator', () => {
		for (const body of [
			'https://youtu.be/dQw4w9WgXc_\nPancakes',
			'https://youtu.be/dQw4w9WgXc-\nPancakes',
			'https://a.example/share?t=\nmilk'
		]) {
			expect(joinWrappedHttpUrls(body)).toBe(body);
		}
		expect(joinWrappedHttpUrls('https://a.example/share?t=\nab12&x=1')).toBe(
			'https://a.example/share?t=ab12&x=1'
		);
	});

	it('does not join a long token line that merely contains an equals sign', () => {
		const body = [
			'https://example.com/done',
			'token=abcdefghijklmnopqrstuvwxyz0123456789abcdef'
		].join('\n');
		expect(joinWrappedHttpUrls(body)).toBe(body);
	});

	it('leaves a following word, a new link, and a checklist row alone', () => {
		const body = [
			'https://hevisleep.sk/products/hevi-blanket?variant=48393585066197',
			'sublera',
			'https://example.com/a',
			'https://example.com/b',
			'[ ] https://example.com/done?',
			'[ ] next item'
		].join('\n');
		expect(joinWrappedHttpUrls(body)).toBe(body);
	});
});

describe('normalizePreviewUrl', () => {
	it('keeps the path and the fragment so places stay distinct', () => {
		expect(normalizePreviewUrl('https://github.com/org/repo#readme')).toBe(
			'https://github.com/org/repo#readme'
		);
		expect(normalizePreviewUrl('https://github.com/org/other')).toBe(
			'https://github.com/org/other'
		);
	});
});

describe('localLinkCard', () => {
	it('derives a useful card without fetching remote metadata', () => {
		expect(localLinkCard('https://www.github.com/org/my-project?tab=readme#top')).toEqual({
			url: 'https://www.github.com/org/my-project?tab=readme#top',
			hostname: 'github.com',
			title: 'My project',
			address: 'github.com/org/my-project?tab=readme'
		});
	});

	it.each([
		[
			'https://blog.example.com/posts/how-to-build-offline-first-apps',
			'How to build offline first apps'
		],
		['https://en.wikipedia.org/wiki/Black_swan_theory', 'Black swan theory'],
		['https://de.wikipedia.org/wiki/K%C3%B6ln', 'Köln'],
		['https://example.com/docs/getting_started.html', 'Getting started'],
		['https://example.com/guide/quick-start', 'Quick start'],
		['https://example.com/p/9f86d081884c7d659a2f', 'example.com'],
		['https://example.com/', 'example.com'],
		['https://example.com/12345', 'example.com']
	])('reads a generic title for %s from URL slugs alone', (url, title) => {
		expect(localLinkCard(url)?.title).toBe(title);
	});
});
