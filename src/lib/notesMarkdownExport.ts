import { strToU8, zipSync } from 'fflate';
import { listIndentPrefix, parseCheckLine } from '#lib/checklistBody.js';
import { dataUrlToBlob } from '#lib/imageBlob.js';
import { isClosingCodeFence, matchOpeningCodeFence } from '#lib/markdown.js';
import { parsePhotoMarker } from '#lib/photoMarker.js';
import type { Note, NoteImage } from '#lib/types.js';

/**
 * Disks allow 255 bytes for a file name. A note's name and an attachment's own each get
 * this much, so the two joined, with a number to tell them apart, still fit.
 */
const MAX_STEM_BYTES = 100;
/** Past this a dot in the name is part of it, not the start of its extension. */
const MAX_EXTENSION_LENGTH = 12;

/** `value` as part of a file name: letters and digits of every script stay. */
export function safeSegment(value: string, fallback: string): string {
	const safe = value
		.normalize('NFC')
		.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '-')
		.replace(/^-+|-+$/g, '')
		.replace(/^\.+/, '');
	return safe || fallback;
}

/** Cut a name to what a disk takes, on whole characters. */
function shorten(name: string): string {
	let bytes = 0;
	let end = 0;
	for (const char of name) {
		bytes += strToU8(char).length;
		if (bytes > MAX_STEM_BYTES) {
			const cut = name.slice(0, end);
			return cut.replace(/[-.]+$/, '') || cut;
		}
		end += char.length;
	}
	return name;
}

function splitExtension(name: string): [stem: string, extension: string] {
	const dot = name.lastIndexOf('.');
	return dot > 0 && name.length - dot <= MAX_EXTENSION_LENGTH
		? [name.slice(0, dot), name.slice(dot)]
		: [name, ''];
}

/** Names that differ only in case are one file on a Mac or Windows disk. */
function uniqueName(name: string, used: Set<string>): string {
	const [stem, extension] = splitExtension(name);
	let unique = name;
	for (let suffix = 2; used.has(unique.toLowerCase()); suffix++) {
		unique = `${stem}-${suffix}${extension}`;
	}
	used.add(unique.toLowerCase());
	return unique;
}

function attachmentName(image: NoteImage, index: number): string {
	const sourceName = image.name?.split(/[\\/]/).pop()?.trim() || `attachment-${index + 1}`;
	const withExtension = sourceName.includes('.')
		? sourceName
		: `${sourceName}.${
				{
					'application/pdf': 'pdf',
					'application/json': 'json',
					'application/vnd.scrapscache.canvas+json': 'json',
					'image/gif': 'gif',
					'image/jpeg': 'jpg',
					'image/png': 'png',
					'image/webp': 'webp',
					'text/markdown': 'md',
					'text/plain': 'txt'
				}[image.mime.toLowerCase()] ?? 'bin'
			}`;
	const [stem, extension] = splitExtension(withExtension);
	const safeExtension = safeSegment(extension, '');
	return `${shorten(safeSegment(stem, `attachment-${index + 1}`))}${safeExtension && `.${safeExtension}`}`;
}

function markdownLabel(value: string): string {
	return value.replace(/\s+/g, ' ').replace(/[\\[\]]/g, '\\$&');
}

type AttachmentFile = { id: string; name: string; bytes: Uint8Array; link: string };
type NoteFiles = { markdown: string; attachments: AttachmentFile[] };

const LIST_ITEM = /^( *)([-+*]|\d{1,9}[.)])( +|$)/;

function indentOf(line: string): number {
	return line.length - line.trimStart().length;
}

/**
 * Where the text of the list item holding a code fence indented by `indent` starts, or
 * null when the fence stands outside any list: the nearest item above it whose text
 * starts at or before the fence, with no row between them indented less than that.
 * A row of code (`code` holds their indexes) only marks how far it is indented.
 */
function listItemIndent(
	lines: readonly string[],
	code: ReadonlySet<number>,
	indent: number
): number | null {
	let least = indent;
	for (let index = lines.length - 1; index >= 0 && least > 0; index--) {
		const line = lines[index];
		if (!line.trim()) continue;
		const item = code.has(index) ? null : LIST_ITEM.exec(line);
		if (item && item[0].length <= least) return item[0].length;
		least = Math.min(least, indentOf(line));
	}
	return null;
}

/**
 * The body as other Markdown readers take it: check rows as task list items, and
 * each placed photo as a link to its file, standing alone so that a list item
 * above does not swallow it. `placed` names the photos linked that way, and
 * `openFence` is the line that would end a code block the body never closes.
 * Readers end a code block inside a list item where the item ends, at the first
 * row indented less than the item's text; the app does not, so the rows after it
 * are read again as the text they are to a reader.
 */
function bodyMarkdown(
	body: string,
	photoLinks: ReadonlyMap<string, string>
): { markdown: string; placed: Set<string>; openFence: string | null } {
	const lines: string[] = [];
	const code = new Set<number>();
	const placed = new Set<string>();
	let fence: { marker: string; indent: number; item: number | null } | null = null;
	let afterPhoto = false;
	const write = (line: string) => {
		if (afterPhoto && line !== '') lines.push('');
		afterPhoto = false;
		lines.push(line);
	};

	for (const line of body.replace(/\r\n?/g, '\n').split('\n')) {
		if (fence?.item != null && line.trim() && indentOf(line) < fence.item) fence = null;
		if (fence !== null) {
			if (isClosingCodeFence(line, fence.marker)) fence = null;
			write(line);
			code.add(lines.length - 1);
			continue;
		}
		const opening = matchOpeningCodeFence(line);
		if (opening) {
			const indent = indentOf(line);
			fence = { marker: opening.marker, indent, item: listItemIndent(lines, code, indent) };
			write(line);
			code.add(lines.length - 1);
			continue;
		}
		const photo = parsePhotoMarker(line);
		if (photo) {
			// A marker whose photo has gone has nothing to link to.
			const link = photoLinks.get(photo.id);
			if (!link) continue;
			if (lines.length > 0 && lines.at(-1) !== '') lines.push('');
			lines.push(link);
			placed.add(photo.id);
			afterPhoto = true;
			continue;
		}
		const check = parseCheckLine(line);
		write(
			check
				? `${listIndentPrefix(check.indent)}- [${check.checked ? 'x' : ' '}] ${check.text}`
				: line
		);
	}

	return {
		markdown: lines.join('\n'),
		placed,
		openFence: fence && `${' '.repeat(fence.indent)}${fence.marker}`
	};
}

/** One note as Markdown and its attachment files, linked as `attachments/<name>`. */
async function noteFiles(
	note: Note,
	heading: string,
	stem: string,
	usedAttachmentNames: Set<string>
): Promise<NoteFiles> {
	const attachments: AttachmentFile[] = [];
	const photoLinks = new Map<string, string>();

	for (const [index, image] of (note.images ?? []).entries()) {
		if (!image.dataUrl.startsWith('data:')) {
			throw new Error('Could not read an attachment for this export.');
		}

		let bytes: Uint8Array;
		try {
			const blob = await dataUrlToBlob(image.dataUrl);
			bytes = new Uint8Array(await blob.arrayBuffer());
		} catch {
			throw new Error('Could not read an attachment for this export.');
		}

		const name = uniqueName(`${stem}-${attachmentName(image, index)}`, usedAttachmentNames);
		const label = markdownLabel(image.name?.trim() || name);
		const path = `attachments/${name}`;
		const isImage = image.mime.toLowerCase().startsWith('image/');
		const link = isImage ? `![${label}](${path})` : `- [${label}](${path})`;
		if (isImage) photoLinks.set(image.id, link);
		attachments.push({ id: image.id, name, bytes, link });
	}

	const body = bodyMarkdown(note.body, photoLinks);
	const unplaced = attachments.filter((attachment) => !body.placed.has(attachment.id));
	// Inside a code block the body left open, the section would be code and its links text.
	const text =
		unplaced.length && body.openFence ? `${body.markdown}\n${body.openFence}` : body.markdown;
	const parts = [heading ? `# ${heading.replace(/[\r\n]+/g, ' ').trim()}` : '', text];
	if (unplaced.length) {
		parts.push(`## Attachments\n\n${unplaced.map((attachment) => attachment.link).join('\n')}`);
	}
	const markdown = `${parts
		.filter((part) => part !== '')
		.join('\n\n')
		.trimEnd()}\n`;
	return { markdown, attachments };
}

/** Create a readable Markdown export with attachment bytes in a separate folder. */
export async function buildNotesMarkdownZip(notes: Note[]): Promise<Uint8Array> {
	const files: Record<string, Uint8Array> = {};
	const usedNoteNames = new Set<string>();
	const usedAttachmentNames = new Set<string>();

	for (const [noteIndex, note] of notes.entries()) {
		const title = note.title.trim() || `Untitled ${noteIndex + 1}`;
		const noteStem = shorten(safeSegment(title, `note-${noteIndex + 1}`));
		const noteFileName = uniqueName(`${noteStem}.md`, usedNoteNames);
		const exported = await noteFiles(note, title, noteFileName.slice(0, -3), usedAttachmentNames);
		files[`notes/${noteFileName}`] = strToU8(exported.markdown);
		for (const attachment of exported.attachments) {
			files[`notes/attachments/${attachment.name}`] = attachment.bytes;
		}
	}

	return zipSync(files);
}

/**
 * One note as a file to keep: a Markdown file, or a zip of that file and an
 * attachments folder when the note has attachments.
 */
export async function buildNoteMarkdownFile(note: Note): Promise<File> {
	const title = note.title.trim();
	const stem = shorten(safeSegment(title, 'Untitled'));
	const exported = await noteFiles(note, title, stem, new Set());
	if (exported.attachments.length === 0) {
		return new File([exported.markdown], `${stem}.md`, { type: 'text/markdown' });
	}

	const files: Record<string, Uint8Array> = {
		[`${stem}/${stem}.md`]: strToU8(exported.markdown)
	};
	for (const attachment of exported.attachments) {
		files[`${stem}/attachments/${attachment.name}`] = attachment.bytes;
	}
	const archive = zipSync(files);
	const buffer = new ArrayBuffer(archive.byteLength);
	new Uint8Array(buffer).set(archive);
	return new File([buffer], `${stem}.zip`, { type: 'application/zip' });
}
