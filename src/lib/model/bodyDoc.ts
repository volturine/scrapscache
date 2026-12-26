// A note body is a Yjs text document, so edits made on two devices before they
// sync both survive the merge. `body` stays the plain text; `bodyDoc` carries
// the document as a base64 Yjs update.
import * as Y from 'yjs';
import diff from 'fast-diff';
import { sha256 } from '@noble/hashes/sha2.js';

const TEXT = 'body';
const SNAPSHOTS = 'bodySnapshots';

export type BodyState = { body: string; bodyDoc?: string };
export type BodyWrite = { time: number; writer?: string };

function toBase64(bytes: Uint8Array): string {
	let binary = '';
	for (let index = 0; index < bytes.length; index += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
	}
	return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
	const binary = atob(text);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
	return bytes;
}

function randomClientId(): number {
	return crypto.getRandomValues(new Uint32Array(1))[0];
}

type BodySnapshot = { key: string; time: number; writer: string; text: Y.Text };

function laterSnapshot(candidate: BodySnapshot, current: BodySnapshot): boolean {
	return (
		candidate.time > current.time ||
		(candidate.time === current.time &&
			(candidate.writer > current.writer ||
				(candidate.writer === current.writer && candidate.key > current.key)))
	);
}

/** A full replacement owns its own text, so copies of that write share one insertion history. */
function latestSnapshot(doc: Y.Doc): BodySnapshot | undefined {
	let latest: BodySnapshot | undefined;
	for (const [key, text] of doc.getMap<Y.Text>(SNAPSHOTS)) {
		if (!(text instanceof Y.Text)) continue;
		let stamp: unknown;
		try {
			stamp = JSON.parse(key);
		} catch {
			continue;
		}
		if (
			!Array.isArray(stamp) ||
			stamp.length !== 3 ||
			typeof stamp[0] !== 'number' ||
			!Number.isFinite(stamp[0]) ||
			typeof stamp[1] !== 'string' ||
			typeof stamp[2] !== 'string' ||
			!/^[0-9a-f]{64}$/.test(stamp[2])
		) {
			continue;
		}
		const [time, writer] = stamp;
		const candidate = { key, time, writer, text };
		if (!latest || laterSnapshot(candidate, latest)) latest = candidate;
	}
	return latest;
}

function bodyText(doc: Y.Doc): Y.Text {
	return latestSnapshot(doc)?.text ?? doc.getText(TEXT);
}

/** Obsolete replacement text cannot return, and Yjs can garbage-collect its contents. */
function pruneSnapshots(doc: Y.Doc): void {
	const latest = latestSnapshot(doc);
	if (!latest) return;
	doc.transact(() => {
		const original = doc.getText(TEXT);
		if (original.length) original.delete(0, original.length);
		const snapshots = doc.getMap<Y.Text>(SNAPSHOTS);
		for (const key of snapshots.keys()) if (key !== latest.key) snapshots.delete(key);
	});
}

function textOf(doc: Y.Doc): string {
	return bodyText(doc).toString();
}

/**
 * The two texts cut into pieces that changed on their own, in order, with the line
 * break between pieces left out: it stays as it is. A diff of the whole text may keep
 * a character of one line as part of another, a space of `- [ ]` as one in a sentence
 * typed above it; a device that removes the same character would then take it out of
 * the sentence. Two lines belong together when most of the shorter one is kept in the
 * other, and a line that was split or joined stays in one piece with its parts.
 */
function changedPieces(from: string, to: string): [string, string][] {
	const before = from.split('\n');
	const after = to.split('\n');
	const shared: { before: number; after: number; kept: number }[] = [];
	let row = 0;
	let nextRow = 0;
	for (const [operation, chunk] of diff(from, to)) {
		for (const [index, part] of chunk.split('\n').entries()) {
			if (index > 0 && operation !== diff.INSERT) row++;
			if (index > 0 && operation !== diff.DELETE) nextRow++;
			if (operation !== diff.EQUAL) continue;
			const last = shared.at(-1);
			if (last?.before === row && last.after === nextRow) last.kept += part.length;
			else shared.push({ before: row, after: nextRow, kept: part.length });
		}
	}
	const pieces: [string, string][] = [];
	let start = { before: 0, after: 0 };
	let last = { before: 0, after: 0 };
	for (const pair of shared) {
		const shorter = Math.min(before[pair.before].length, after[pair.after].length);
		if (pair.kept * 2 <= shorter) continue;
		if (pair.before > last.before && pair.after > last.after) {
			pieces.push([
				before.slice(start.before, pair.before).join('\n'),
				after.slice(start.after, pair.after).join('\n')
			]);
			start = pair;
		}
		last = pair;
	}
	pieces.push([before.slice(start.before).join('\n'), after.slice(start.after).join('\n')]);
	return pieces;
}

/**
 * The edits that turn one text into the other, piece by piece. Lines added or taken away
 * below a line are written as whole lines after its line break, not as text at its end:
 * what another device types at that end would otherwise land in the added line.
 */
function editsBetween(from: string, to: string): [number, string][] {
	return changedPieces(from, to).flatMap(([before, after], index, pieces) => {
		const edits: [number, string][] = diff(before, after);
		if (index === pieces.length - 1) return edits;
		const [operation, chunk] = edits.at(-1) ?? [diff.EQUAL, ''];
		const lineBreak = chunk.indexOf('\n');
		if (operation === diff.EQUAL || lineBreak < 0) return [...edits, [diff.EQUAL, '\n']];
		return [
			...edits.slice(0, -1),
			[operation, chunk.slice(0, lineBreak)],
			[diff.EQUAL, '\n'],
			[operation, `${chunk.slice(lineBreak + 1)}\n`]
		];
	});
}

/** Apply the smallest edits that turn `from` into `to`, so concurrent edits elsewhere survive. */
function writeText(doc: Y.Doc, from: string, to: string): void {
	const text = bodyText(doc);
	let index = 0;
	doc.transact(() => {
		for (const [operation, chunk] of editsBetween(from, to)) {
			if (operation === diff.EQUAL) {
				index += chunk.length;
			} else if (operation === diff.DELETE) {
				text.delete(index, chunk.length);
			} else {
				text.insert(index, chunk);
				index += chunk.length;
			}
		}
	});
}

/** A task whose brackets hold more than one mark, which no longer reads as a task. */
const DOUBLED_MARK = /^(\s*(?:[-*•]\s+)?\[)([xX ]{2,})\]/;

/** Whether a copy has two of these `count` characters of the merged `text` side by side as well. */
function hasSideBySide(copy: Y.Doc, text: Y.Text, from: number, count: number): boolean {
	// The same characters, wherever they are in the copy; undefined for one it never had.
	const places = Array.from({ length: count }, (_, index) => {
		const character = Y.createRelativePositionFromTypeIndex(text, from + index);
		return Y.createAbsolutePositionFromRelativePosition(character, copy)?.index;
	});
	return places.some((place, index) => place !== undefined && places[index + 1] === place + 1);
}

/**
 * Ticking a task replaces the character in its brackets. Two devices that both did so
 * each took the old one away and each wrote their own: `[xx]`. One mark is kept, a tick
 * before a blank. Marks are only taken away, never written, and which one stays follows
 * from the text alone, so devices that repair the same merge make the same change and
 * end up alike whatever the order. Marks that stand side by side in either copy already
 * are what somebody wrote, and so is a code block. The brackets do not tell: words changed
 * together with the tick can have written them anew.
 */
function settleTaskMarks(doc: Y.Doc, left: Required<BodyState>, right: Y.Doc): void {
	const text = bodyText(doc);
	const rows = text.toString().split('\n');
	if (!rows.some((row) => DOUBLED_MARK.test(row))) return;
	const copies = [load(left), right];
	let fence = '';
	let index = 0;
	doc.transact(() => {
		for (const row of rows) {
			// Backticks with another one behind them on the line are inline code, not a fence.
			const [, ticks = '', rest = ''] = /^ {0,3}(`{3,}(?!.*`)|~{3,})(.*)$/.exec(row) ?? [];
			if (!fence) fence = ticks;
			else if (ticks.startsWith(fence) && !rest.trim()) fence = '';
			const [, opening = '', marks = ''] = (!fence && DOUBLED_MARK.exec(row)) || [];
			const at = index + opening.length;
			if (marks && !copies.some((copy) => hasSideBySide(copy, text, at, marks.length))) {
				const kept = Math.max(0, marks.search(/x/i));
				if (kept + 1 < marks.length) text.delete(at + kept + 1, marks.length - kept - 1);
				if (kept > 0) text.delete(at, kept);
				index -= marks.length - 1;
			}
			index += row.length + 1;
		}
	});
}

/**
 * A readable document owns its text. Its plain-text projection must not be
 * authored again. Copies of the same plaintext write start from one shared base;
 * different writes get separate bases before their first incremental edit.
 */
function load(state: BodyState, sourceWrite: BodyWrite = { time: 0 }): Y.Doc {
	const doc = new Y.Doc();
	if (state.bodyDoc) {
		try {
			Y.applyUpdate(doc, fromBase64(state.bodyDoc));
			pruneSnapshots(doc);
			return doc;
		} catch {
			// An unreadable document carries nothing the text does not.
			return load({ body: state.body }, sourceWrite);
		}
	}
	Y.applyUpdate(doc, snapshotUpdate(state.body, sourceWrite));
	return doc;
}

function save(doc: Y.Doc): string {
	return toBase64(Y.encodeStateAsUpdate(doc));
}

/** Same-base edits merge; across full replacements, the record's body write decides the winner. */
export function mergeBodies(
	left: Required<BodyState>,
	right: Required<BodyState>,
	preferred?: 'left' | 'right'
): Required<BodyState> {
	const doc = load(left);
	if (left.bodyDoc === right.bodyDoc) return { body: textOf(doc), bodyDoc: save(doc) };
	const other = load(right);
	const leftSnapshot = latestSnapshot(doc);
	const rightSnapshot = latestSnapshot(other);
	if (leftSnapshot?.key !== rightSnapshot?.key) {
		const chooseLeft =
			preferred === 'left' ||
			(preferred === undefined &&
				(!rightSnapshot || (leftSnapshot && laterSnapshot(leftSnapshot, rightSnapshot))));
		const winner = chooseLeft ? doc : other;
		return { body: textOf(winner), bodyDoc: save(winner) };
	}
	Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
	pruneSnapshots(doc);
	settleTaskMarks(doc, left, other);
	return { body: textOf(doc), bodyDoc: save(doc) };
}

/** The same full write has identical Yjs operations, independent of the history receiving it. */
function snapshotUpdate(body: string, write: BodyWrite): Uint8Array {
	const writer = write.writer ?? '';
	const digest = sha256(new TextEncoder().encode(JSON.stringify([write.time, writer, body])));
	const key = JSON.stringify([
		write.time,
		writer,
		Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
	]);
	const snapshot = new Y.Doc();
	// Yjs encodes safe-integer client ids. A 53-bit hash avoids reusing an insertion
	// clock when distinct replacement writes happen to share a 32-bit hash.
	let clientId = digest[0] & 0x1f;
	for (let index = 1; index < 7; index++) clientId = clientId * 256 + digest[index];
	snapshot.clientID = clientId;
	const text = new Y.Text();
	snapshot.getMap<Y.Text>(SNAPSHOTS).set(key, text);
	if (body) text.insert(0, body);
	return Y.encodeStateAsUpdate(snapshot);
}

export function replaceBodySnapshot(
	state: Required<BodyState>,
	body: string,
	write: BodyWrite
): Required<BodyState> {
	const doc = load(state);
	Y.applyUpdate(doc, snapshotUpdate(body, write));
	pruneSnapshots(doc);
	return { body: textOf(doc), bodyDoc: save(doc) };
}

/**
 * Writes body edits as one Yjs client. A client must never write two different
 * items at the same clock, so the author keeps its id only while a note still
 * holds everything it wrote there, and otherwise takes a fresh one.
 */
export class BodyAuthor {
	private clientId = randomClientId();
	private written = new Map<string, number>();

	edit(
		noteId: string,
		state: BodyState,
		next: string,
		sourceWrite?: BodyWrite
	): Required<BodyState> {
		const doc = load(state, sourceWrite);
		if (Y.getState(doc.store, this.clientId) !== (this.written.get(noteId) ?? 0)) {
			this.clientId = randomClientId();
			this.written.clear();
		}
		doc.clientID = this.clientId;
		writeText(doc, textOf(doc), next);
		this.written.set(noteId, Y.getState(doc.store, this.clientId));
		return { body: next, bodyDoc: save(doc) };
	}
}

/** A stored document that decodes, for validating untrusted input such as backups. */
export function isReadableBodyDoc(value: unknown, body?: string): value is string {
	if (typeof value !== 'string' || !value) return false;
	try {
		const doc = new Y.Doc();
		Y.applyUpdate(doc, fromBase64(value));
		pruneSnapshots(doc);
		return body === undefined || textOf(doc) === body;
	} catch {
		return false;
	}
}
