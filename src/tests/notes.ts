import { sha256 } from '#lib/syncHash.js';
import type { Note, NoteImage } from '#lib/types.js';

/** A plain note, titled after its id unless told otherwise. */
export function testNote(partial: Partial<Note> & { id: string }): Note {
	return {
		title: partial.id,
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
	};
}

/** A photo as the app makes one: its hash is the hash of its bytes. */
export async function testPhoto(
	id: string,
	dataUrl: string,
	extra: Partial<NoteImage> = {}
): Promise<NoteImage> {
	return {
		id,
		mime: 'image/png',
		dataUrl,
		createdAt: 1,
		contentHash: await sha256(dataUrl),
		...extra
	};
}
