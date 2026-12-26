// One body line as a list or preview names it: without the list, heading, quote or
// checklist marker that starts it, and a photo by its name. Every place that names a
// note by a line uses this.
import { parsePhotoMarker } from './photoMarker';

/** A bullet (•, -, *, +), number, heading or quote marker, then a checkbox, each optional. */
const MARKER = /^\s*(?:[-*+•]\s+|\d+[.)]\s+|#{1,6}\s+|>\s*)?(?:\[[ xX]?\]\s*)?/;

export function plainLine(line: string): string {
	const photo = parsePhotoMarker(line);
	// Never empty: a line that holds a photo is not a blank one.
	if (photo) return photo.name.trim() || 'photo';
	return line.replace(MARKER, '').trim();
}

/** The first line of a body with text in it, or nothing. */
export function firstLine(body: string): string {
	for (const raw of body.split('\n')) {
		const line = plainLine(raw);
		if (line) return line;
	}
	return '';
}
