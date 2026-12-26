import type { NoteImage } from '#lib/types.js';

let conversionSequence = 0;

export function convertedFile(file: File): NoteImage {
	const isPhoto = file.type.startsWith('image/');
	const mime = isPhoto ? 'image/webp' : file.type || 'application/octet-stream';
	const dataUrl = isPhoto ? 'data:image/webp;base64,YWJj' : 'data:text/plain;base64,dG9kbw==';
	conversionSequence += 1;
	return {
		id: `converted-${conversionSequence}`,
		mime,
		dataUrl,
		...(isPhoto ? { thumbUrl: dataUrl } : {}),
		name: file.name,
		createdAt: 1,
		contentHash: `${file.type}:${file.name}`,
		byteSize: file.size
	};
}
