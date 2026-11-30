/**
 * Unpadded base64url (RFC 4648 section 5), the encoding of every key, nonce and
 * ciphertext the app exchanges. `Uint8Array.toBase64` is too new for the Safari
 * floor, so this is the one implementation.
 */

export function bytesToBase64url(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** Accepts the base64url alphabet, and throws on any character outside base64. */
export function base64urlToBytes(text: string): Uint8Array<ArrayBuffer> {
	const normalized = text.replaceAll('-', '+').replaceAll('_', '/');
	const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
	const binary = atob(padded);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
	return bytes;
}
