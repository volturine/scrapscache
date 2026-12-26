import { uid } from './model';
import type { NoteImage } from './types';
import { isAnimated } from './animatedImage';
import { extractDngJpeg, isDngFile, jpegName } from './dngCanonical';
import { dataUrlToBlob } from './imageBlob';
import { saveFile } from './saveFile';
import { makeImageThumbDataUrl } from './imageThumb';
import { optimizeImageBlob, optimizedImageName, type ImageQuality } from './imageOptimize';
import type { PhotoCut } from './photoCrop';
import { sha256 } from './syncHash';
import { canvasThumbnailDataUrl, isCanvasAttachment } from './canvasAttachment';
import {
	convertExcalidrawFileToCanvas,
	isExcalidrawFile,
	isExcalidrawFileName
} from './excalidrawFile';

/** Browser-renderable image (preview / fullscreen). Excludes raw DNG before convert. */
export function isImageMime(mime: string): boolean {
	const m = (mime || '').toLowerCase();
	if (!m.startsWith('image/')) return false;
	if (m.includes('dng') || m === 'image/tiff' || m === 'image/x-adobe-dng') return false;
	return true;
}

export function isImageAttachment(att: Pick<NoteImage, 'mime'>): boolean {
	return isImageMime(att.mime);
}

/** Matches files that should be treated as photos/images. */
export function looksLikePhoto(file: Pick<File, 'type' | 'name'>): boolean {
	if (isExcalidrawFileName(file.name)) return false;
	return (
		file.type.toLowerCase().startsWith('image/') ||
		/\.(?:avif|dng|gif|heic|heif|jpe?g|png|tiff?|webp)$/i.test(file.name)
	);
}

/** Extract File objects from clipboardData (supports both files and items). */
function clipboardFiles(clipboardData: DataTransfer | null): File[] {
	if (!clipboardData) return [];
	if (clipboardData.files?.length) return Array.from(clipboardData.files);
	return Array.from(clipboardData.items ?? [])
		.map((item) => item.getAsFile())
		.filter((file): file is File => file !== null);
}

/** A line that is a file's name, path or address, or one word: what a copied file has as its text. */
const FILE_TEXT_RE = /^(?:\S+|.*\.[a-z0-9]{2,5})$/i;

/**
 * The files a paste attaches. Spreadsheets and office apps put a picture of what was
 * copied beside its text; there the text is what was copied, and none attach.
 */
export function getClipboardFiles(clipboardData: DataTransfer | null): File[] {
	const files = clipboardFiles(clipboardData);
	if (!clipboardData || !files.length || !files.every(looksLikePhoto)) return files;
	const text = clipboardData.getData('text/plain').trim();
	if (!text) return files;
	const html = clipboardData.getData('text/html');
	if (html) {
		// Template contents are inert: nothing the HTML names is fetched.
		const template = document.createElement('template');
		template.innerHTML = html;
		for (const el of template.content.querySelectorAll('style, title, script')) el.remove();
		if (template.content.textContent.trim()) return [];
		// A picture copied from a page is one image and nothing else.
		if (template.content.querySelectorAll('img').length === 1) return files;
	}
	const namesFile = (line: string) =>
		// A Mac that hides extensions copies a file's name without its own.
		FILE_TEXT_RE.test(line) || files.some(({ name }) => name.startsWith(line));
	return text.split('\n').every((line) => namesFile(line.trim())) ? files : [];
}

/** A drag that carries files (not text or a link). */
export function dataTransferHasFiles(dataTransfer: DataTransfer | null): boolean {
	return !!dataTransfer && Array.from(dataTransfer.types).includes('Files');
}

/** A dragleave that really left the element, not one into one of its children. */
export function dragLeftElement(event: DragEvent, el: EventTarget | null): boolean {
	if (!(el instanceof Element)) return true;
	const rect = el.getBoundingClientRect();
	return (
		event.clientX <= rect.left ||
		event.clientX >= rect.right ||
		event.clientY <= rect.top ||
		event.clientY >= rect.bottom
	);
}

/** Byte size of a base64 data URL's content. */
export function dataUrlByteLength(dataUrl: string): number {
	const i = dataUrl.indexOf(',');
	const b64 = i >= 0 ? dataUrl.slice(i + 1) : dataUrl;
	return Math.floor((b64.replace(/=+$/, '').length * 3) / 4);
}

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function fileIconLabel(mime: string, name?: string): string {
	const m = (mime || '').toLowerCase();
	const ext = (name?.split('.').pop() || '').toLowerCase();
	if (ext === 'excalidraw') return 'DRAW';
	if (mime.includes('pdf') || ext === 'pdf') return 'PDF';
	if (m.includes('zip') || m.includes('compressed') || ext === 'zip' || ext === 'rar') return 'ZIP';
	if (m.startsWith('audio/') || ['mp3', 'wav', 'm4a', 'aac'].includes(ext)) return 'AUD';
	if (m.startsWith('video/') || ['mp4', 'mov', 'webm'].includes(ext)) return 'VID';
	if (m.includes('sheet') || m.includes('excel') || ['xls', 'xlsx', 'csv'].includes(ext))
		return 'XLS';
	if (m.includes('word') || ['doc', 'docx'].includes(ext)) return 'DOC';
	if (m.includes('text') || ['txt', 'md', 'json'].includes(ext)) return 'TXT';
	return (ext || 'FILE').slice(0, 4).toUpperCase();
}

/**
 * The most a file that is not re-encoded may weigh. The relay takes 16 MB of
 * ciphertext per envelope, and the bytes travel base64-encoded twice; photos are
 * re-encoded to far less, but a video or a document goes in as it is.
 */
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

/**
 * Store any file as a note attachment (data URL).
 * DNG → embedded JPEG for preview; photos keep full bytes plus a small thumb; non-images as-is.
 * The size cap is the caller's (MAX_ATTACHMENT_BYTES), since a photo shrinks here.
 */
export async function fileToNoteImage(file: File, imageQuality: ImageQuality): Promise<NoteImage> {
	if (await isExcalidrawFile(file)) {
		return convertExcalidrawFileToCanvas(file);
	}
	let image: Blob = file;
	let mime = file.type || 'application/octet-stream';
	let name = file.name;
	if (isDngFile(file)) {
		const jpeg = Uint8Array.from(extractDngJpeg(await file.arrayBuffer()));
		image = new Blob([jpeg.buffer], { type: 'image/jpeg' });
		mime = 'image/jpeg';
		name = jpegName(file.name);
	} else if (!mime || mime === 'application/octet-stream') {
		const ext = name.split('.').pop()?.toLowerCase();
		const byExt: Record<string, string> = {
			pdf: 'application/pdf',
			txt: 'text/plain',
			md: 'text/markdown',
			json: 'application/json',
			csv: 'text/csv',
			yaml: 'text/yaml',
			yml: 'text/yaml',
			zip: 'application/zip',
			png: 'image/png',
			jpg: 'image/jpeg',
			jpeg: 'image/jpeg',
			webp: 'image/webp',
			gif: 'image/gif',
			heic: 'image/heic',
			heif: 'image/heif',
			avif: 'image/avif',
			mp3: 'audio/mpeg',
			mp4: 'video/mp4'
		};
		if (ext && byExt[ext]) mime = byExt[ext];
	}
	let optimized:
		{ width: number; height: number; byteSize: number; encodingVersion?: number } | undefined;
	// Drawing a photo keeps one frame of it, so a GIF that moves goes in as it is.
	const keepsMoving =
		mime === 'image/gif' && image.size <= MAX_ATTACHMENT_BYTES && (await isAnimated(image));
	if (keepsMoving) {
		const size = new DataView(await image.slice(6, 10).arrayBuffer());
		optimized = {
			width: size.getUint16(0, true),
			height: size.getUint16(2, true),
			byteSize: image.size
		};
	} else if (isImageMime(mime)) {
		try {
			const result = await optimizeImageBlob(image, imageQuality);
			image = result.blob;
			mime = result.mime;
			name = optimizedImageName(name, result.mime);
			optimized = {
				width: result.width,
				height: result.height,
				byteSize: result.byteSize,
				encodingVersion: result.encodingVersion
			};
		} catch {
			// Keep an undecodable image as an ordinary downloadable attachment.
			mime = 'application/octet-stream';
		}
	}
	const dataUrl = await readBlobAsDataUrl(image);
	const contentHash = await sha256(dataUrl);
	const thumbUrl = isImageMime(mime)
		? ((await makeImageThumbDataUrl(dataUrl)) ?? undefined)
		: undefined;
	return {
		id: uid(),
		mime,
		dataUrl,
		...(thumbUrl ? { thumbUrl } : {}),
		name,
		createdAt: Date.now(),
		contentHash,
		...(optimized ?? { byteSize: image.size })
	};
}

/** Cut and turn a photo, keeping the same attachment id. */
export async function cropNoteImage(source: NoteImage, cut: PhotoCut): Promise<NoteImage> {
	const result = await optimizeImageBlob(await dataUrlToBlob(source.dataUrl), 'hd', cut);
	if (result.byteSize > MAX_ATTACHMENT_BYTES) {
		throw new Error(
			`The cropped photo is ${formatBytes(result.byteSize)}; one over ${formatBytes(MAX_ATTACHMENT_BYTES)} cannot sync, so the photo was left as it was.`
		);
	}
	const dataUrl = await readBlobAsDataUrl(result.blob);
	return {
		...source,
		mime: result.mime,
		...(source.name ? { name: optimizedImageName(source.name, result.mime) } : {}),
		dataUrl,
		contentHash: await sha256(dataUrl),
		byteSize: result.byteSize,
		width: result.width,
		height: result.height,
		encodingVersion: result.encodingVersion,
		thumbUrl: (await makeImageThumbDataUrl(dataUrl)) ?? undefined
	};
}

/** Drop large previewable bytes from memory after IDB has the durable attachment blob. */
export function stripFullPreviewBytes(image: NoteImage): NoteImage {
	if (!isImageMime(image.mime) && !isCanvasAttachment(image)) return image;
	if (!image.dataUrl || !image.thumbUrl) return image;
	return { ...image, dataUrl: '' };
}

/** Ensure photos and canvases have a resident preview, then release their full bytes. */
export async function ensureAttachmentPreview(image: NoteImage): Promise<NoteImage> {
	let next = image;
	if (image.dataUrl && !image.thumbUrl) {
		const thumbUrl = isCanvasAttachment(image)
			? await canvasThumbnailDataUrl(image)
			: isImageMime(image.mime)
				? await makeImageThumbDataUrl(image.dataUrl)
				: undefined;
		if (thumbUrl) next = { ...image, thumbUrl };
	}
	return next;
}

export async function prepareAttachmentForMemory(image: NoteImage): Promise<NoteImage> {
	return stripFullPreviewBytes(await ensureAttachmentPreview(image));
}

export function isInlinePreviewable(att: Pick<NoteImage, 'mime'>): boolean {
	const mime = att.mime.toLowerCase();
	return (
		mime === 'application/pdf' ||
		mime.startsWith('text/') ||
		mime === 'application/json' ||
		mime === 'application/yaml' ||
		mime === 'application/x-yaml' ||
		mime.startsWith('audio/') ||
		mime.startsWith('video/')
	);
}

/** Open an unsupported attachment through the platform save/share flow. */
export async function openAttachment(att: NoteImage): Promise<void> {
	const blob = await dataUrlToBlob(att.dataUrl);
	const name = att.name?.trim() || 'attachment';
	const mime = att.mime || blob.type || 'application/octet-stream';
	const file = new File([blob], name, { type: mime });

	if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function') {
		try {
			if (navigator.canShare({ files: [file] })) {
				await navigator.share({ files: [file], title: name });
				return;
			}
		} catch (err) {
			if (err instanceof Error && err.name === 'AbortError') return;
		}
	}

	await saveFile(blob, name);
}

/**
 * Keep a photo or file on the device: a download on the web, the share sheet
 * in the app, where iOS offers Save Image.
 */
export async function saveAttachment(att: NoteImage): Promise<void> {
	if (!att.dataUrl) throw new Error('The photo is still loading.');
	await saveFile(await dataUrlToBlob(att.dataUrl), att.name?.trim() || 'attachment');
}

function readBlobAsDataUrl(file: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error ?? new Error('Could not read file'));
		reader.readAsDataURL(file);
	});
}
