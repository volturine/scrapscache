import { describe, expect, it } from 'vitest';
import type { Note } from '#lib/types.js';
import { CANVAS_MIME } from '#lib/canvasAttachment.js';
import { noteName, openNoteLabel } from './noteName';

const note = (partial: Partial<Note>): Note => ({
	id: 'n1',
	title: '',
	body: '',
	color: 'default',
	pinned: false,
	archived: false,
	trashed: false,
	trashedAt: null,
	createdAt: 1,
	updatedAt: 1,
	reminder: null,
	labels: [],
	...partial
});
const attachment = (mime: string) => ({ id: 'a', name: 'a', mime, dataUrl: '', createdAt: 1 });

describe('noteName', () => {
	it('is the title, or the first line of text without its marker', () => {
		expect(noteName(note({ title: ' Trip ', body: 'Pack' }))).toBe('Trip');
		expect(noteName(note({ body: '\n- [ ] Buy milk\nBread' }))).toBe('Buy milk');
		expect(noteName(note({ body: '![a.jpg](photo:p1)\nAt the lake' }))).toBe('At the lake');
		expect(noteName(note({ body: '```js\nconst a = 1' }))).toBe('const a = 1');
		expect(noteName(note({ body: '| Item | Price |\n|---|---|' }))).toBe('Item, Price');
	});

	it('says what a note without text holds', () => {
		expect(noteName(note({ images: [attachment('image/png')] }))).toBe('photo note');
		expect(noteName(note({ images: [attachment(CANVAS_MIME)] }))).toBe('drawing');
		expect(noteName(note({}))).toBe('untitled note');
	});

	it('does not read out a hidden preview', () => {
		expect(noteName(note({ body: 'PIN 1234', secret: true }))).toBe('untitled note');
		expect(noteName(note({ title: 'Bank', body: 'PIN 1234', secret: true }))).toBe('Bank');
	});

	it('goes into the open control with the reminder and the days left in the trash', () => {
		const now = new Date(2026, 9, 10, 10).getTime();
		const label = openNoteLabel(note({ body: 'Call', reminder: now + 60_000 }), now);
		expect(label).toMatch(/^Open Call, reminder/);
		expect(openNoteLabel(note({ body: 'Call', trashed: true, trashedAt: now }), now)).toBe(
			'Open Call, deletes in 7 days'
		);
	});
});
