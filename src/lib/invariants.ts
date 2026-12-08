// Runtime invariant assertions for E2EE relay boundaries and domain state.
import type { Note } from '#lib/model/types.js';
import { parseRecordKey, PROFILE_META_KEY } from '#lib/syncRecords.js';

const ALLOWED_ENVELOPE_KEYS = new Set(['id', 'slot', 'expectedId', 'continues', 'ciphertext']);
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

export class InvariantError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'InvariantError';
	}
}

export function assertInvariant(condition: unknown, message: string): asserts condition {
	if (!condition) throw new InvariantError(message);
}

function isOpaqueSlot(slot: unknown): slot is string {
	return (
		typeof slot === 'string' &&
		slot.length > 0 &&
		slot !== PROFILE_META_KEY &&
		parseRecordKey(slot) === null
	);
}

/**
 * Runtime guard at the E2EE relay boundary: every outbound sync delta mutation
 * must carry only allowlisted opaque wire fields, hashed slot tokens (never
 * cleartext record keys), and base64url ciphertext (never JSON plaintext).
 */
export function assertOpaqueDeltaPayload(
	envelopes: ReadonlyArray<Record<string, unknown>>,
	deleteSlots: ReadonlyArray<{ id: unknown; slot: unknown }>
): void {
	for (const envelope of envelopes) {
		for (const key of Object.keys(envelope)) {
			assertInvariant(
				ALLOWED_ENVELOPE_KEYS.has(key),
				`Relay envelope contains unexpected wire field "${key}"`
			);
		}
		assertInvariant(
			typeof envelope.id === 'string' && envelope.id.length > 0,
			'Relay envelope id must be a non-empty string'
		);
		assertInvariant(
			isOpaqueSlot(envelope.slot),
			'Relay envelope slot must be an opaque token, never a cleartext record key'
		);
		assertInvariant(
			typeof envelope.ciphertext === 'string' &&
				envelope.ciphertext.length > 0 &&
				BASE64URL_RE.test(envelope.ciphertext),
			'Relay envelope ciphertext must be non-empty base64url bytes'
		);
	}
	for (const item of deleteSlots) {
		assertInvariant(
			typeof item.id === 'string' && item.id.length > 0,
			'Relay deleteSlot id must be a non-empty string'
		);
		assertInvariant(
			isOpaqueSlot(item.slot),
			'Relay deleteSlot slot must be an opaque token, never a cleartext record key'
		);
	}
}

/** Verify core structural invariants on a merged or stored note. */
export function assertNoteInvariants(note: Note): void {
	assertInvariant(typeof note.id === 'string' && note.id.length > 0, 'Note id must be non-empty');
	if (note.trashed) {
		assertInvariant(
			typeof note.trashedAt === 'number' && Number.isFinite(note.trashedAt) && note.trashedAt >= 0,
			'Trashed note must carry a finite trashedAt timestamp'
		);
	} else {
		assertInvariant(note.trashedAt === null, 'Non-trashed note must have trashedAt === null');
	}
	if (note.reminder === null) {
		assertInvariant(
			note.repeat === undefined,
			'Note without a reminder must not carry a repeat rule'
		);
	}
	if (note.images) {
		const seen = new Set<string>();
		for (const image of note.images) {
			assertInvariant(!seen.has(image.id), `Duplicate attachment id "${image.id}" on note`);
			seen.add(image.id);
		}
	}
}
