/** Whether a GIF holds a second frame. Reads the block structure; the pixels are skipped. */
function gifMoves(bytes: Uint8Array): boolean {
	const colorTable = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
	const afterSubBlocks = (at: number) => {
		while (bytes[at]) at += bytes[at] + 1;
		return at + 1;
	};
	let at = 13 + colorTable(bytes[10]);
	let frames = 0;
	while (at < bytes.length) {
		if (bytes[at] === 0x21) {
			at = afterSubBlocks(at + 2);
		} else if (bytes[at] === 0x2c) {
			if (++frames > 1) return true;
			at = afterSubBlocks(at + 11 + colorTable(bytes[at + 9]));
		} else {
			return false;
		}
	}
	return false;
}

/** Whether a picked file is a picture that moves: a GIF with more than one frame, or a WebP that says so. */
export async function isAnimated(file: Blob): Promise<boolean> {
	const head = new Uint8Array(await file.slice(0, 21).arrayBuffer());
	const text = String.fromCharCode(...head);
	if (/^GIF8[79]a/.test(text)) return gifMoves(new Uint8Array(await file.arrayBuffer()));
	return text.startsWith('RIFF') && text.slice(8, 16) === 'WEBPVP8X' && (head[20] & 0x02) !== 0;
}
