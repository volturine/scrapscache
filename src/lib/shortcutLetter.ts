/**
 * The letter a shortcut was pressed with: the one the key types, so it follows a
 * Dvorak or AZERTY keyboard. A key that types no Latin letter (Cyrillic, Greek, or
 * Option with a letter on a Mac) goes by its place on a US keyboard, as in other apps.
 */
export function shortcutLetter({ key, code }: Pick<KeyboardEvent, 'key' | 'code'>): string | null {
	const typed = key.toLowerCase();
	if (/^[a-z]$/.test(typed)) return typed;
	if (typed.length !== 1 || typed < '\x80') return null;
	return /^Key([A-Z])$/.exec(code)?.[1].toLowerCase() ?? null;
}
