import { describe, expect, it } from 'vitest';
import { assertNoteInvariants, assertOpaqueDeltaPayload } from '#lib/invariants.js';
import {
	applyNoteEdit,
	BodyAuthor,
	isTombstoned,
	mergeLabelLists,
	mergeNoteLists,
	stampNewNote,
	SyncClock,
	withoutTombstoned,
	type EditContext
} from '#lib/model/index.js';
import type { Label, Note, NoteColor, NoteImage } from '#lib/model/types.js';
import {
	currentRecordKeys,
	emptyRelayAttachments,
	fingerprintMapFrom,
	noteRecordForRelay,
	planDeletableKeys,
	reconcileBaseline,
	referencedAttachmentIds,
	relayHeldVersions,
	type RelayAttachments
} from '#lib/syncEngine.js';
import { sha256 } from '#lib/syncHash.js';
import { createSyncIdentity, decryptSyncPayload, encryptSyncPayload } from '#lib/syncPairing.js';
import {
	buildSyncRecords,
	hydrateNoteImages,
	recordKey,
	syncRecordKey,
	syncSnapshot,
	type SyncRecord,
	type SyncRecordPayload,
	type SyncSnapshot
} from '#lib/syncRecords.js';
import { newestTombstones, type Tombstones } from '#lib/syncTombstones.js';

/** Deterministic Mulberry32 PRNG so any failing simulation seed replays bit-for-bit. */
class SeededRng {
	private state: number;
	constructor(readonly seed: number) {
		this.state = seed >>> 0;
	}
	next(): number {
		this.state = (this.state + 0x6d2b79f5) >>> 0;
		let t = this.state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	}
	int(min: number, maxExclusive: number): number {
		return min + Math.floor(this.next() * (maxExclusive - min));
	}
	chance(probability: number): boolean {
		return this.next() < probability;
	}
	pick<T>(items: readonly T[]): T {
		return items[this.int(0, items.length)];
	}
}

type RelayRow = {
	id: string;
	slot: string;
	seq: number;
	ciphertext: string;
	deleted: boolean;
};

/**
 * Fault-injecting opaque relay modeled after the v2 delta protocol:
 * - Stores only opaque slot tokens and encrypted ciphertexts.
 * - Supports paginated delta pulls (`pageSize`), optimistic CAS (`expectedId`),
 *   and simulated mid-flight drops (both pre-commit and post-commit!).
 */
class SimulatedRelay {
	private seq = 0;
	private rows = new Map<string, RelayRow>();
	now = 1_700_000_000_000;

	sync(
		request: {
			cursor: number;
			limit: number;
			envelopes: Array<{ id: string; slot: string; expectedId: string | null; ciphertext: string }>;
			deleteSlots: Array<{ id: string; slot: string }>;
		},
		fault: 'none' | 'drop-before-commit' | 'drop-after-commit'
	): {
		ok: boolean;
		writesAccepted: boolean;
		cursor: number;
		hasMore: boolean;
		envelopes: RelayRow[];
		serverTime: number;
	} {
		assertOpaqueDeltaPayload(request.envelopes, request.deleteSlots);
		if (fault === 'drop-before-commit') {
			return {
				ok: false,
				writesAccepted: false,
				cursor: request.cursor,
				hasMore: false,
				envelopes: [],
				serverTime: this.now
			};
		}

		// Optimistic CAS across all envelopes in the batch
		let conflict = false;
		for (const env of request.envelopes) {
			const existing = this.rows.get(env.slot);
			const currentId = existing && !existing.deleted ? existing.id : null;
			if (currentId !== env.expectedId && currentId !== env.id) {
				conflict = true;
				break;
			}
		}

		if (!conflict) {
			for (const env of request.envelopes) {
				const existing = this.rows.get(env.slot);
				if (existing && !existing.deleted && existing.id === env.id) continue;
				this.seq += 1;
				this.rows.set(env.slot, {
					id: env.id,
					slot: env.slot,
					seq: this.seq,
					ciphertext: env.ciphertext,
					deleted: false
				});
			}
			for (const del of request.deleteSlots) {
				const existing = this.rows.get(del.slot);
				if (existing && !existing.deleted && existing.id === del.id) {
					this.seq += 1;
					this.rows.set(del.slot, { ...existing, seq: this.seq, deleted: true });
				}
			}
		}

		if (fault === 'drop-after-commit') {
			return {
				ok: false,
				writesAccepted: false,
				cursor: request.cursor,
				hasMore: false,
				envelopes: [],
				serverTime: this.now
			};
		}

		const changed = [...this.rows.values()]
			.filter((row) => row.seq > request.cursor)
			.toSorted((a, b) => a.seq - b.seq);
		const page = changed.slice(0, request.limit);
		const hasMore = changed.length > request.limit;
		const nextCursor =
			page.length > 0 ? page[page.length - 1].seq : Math.max(request.cursor, this.seq);

		return {
			ok: true,
			writesAccepted: !conflict,
			cursor: nextCursor,
			hasMore,
			envelopes: page,
			serverTime: this.now
		};
	}

	liveCiphertexts(): RelayRow[] {
		return [...this.rows.values()].filter((row) => !row.deleted);
	}
}

const COLORS: NoteColor[] = ['default', 'red', 'green', 'blue', 'yellow'];

class VirtualDevice {
	snapshot: SyncSnapshot = syncSnapshot();
	readonly clock = new SyncClock();
	readonly bodyAuthor = new BodyAuthor();
	cursor = 0;
	baseline: Record<string, string> = {};
	recordIds: Record<string, string> = {};
	private slotToKey = new Map<string, string>();
	onRelay: RelayAttachments = emptyRelayAttachments();
	downloadsDrained = false;
	partitioned = false;
	private seq = 0;
	private readonly skewMs: number;
	private currentRelayNow = 1_700_000_000_000;
	private readonly editCtx: EditContext;

	constructor(
		readonly id: string,
		private readonly syncKey: string,
		skewMs: number
	) {
		this.skewMs = skewMs;
		this.editCtx = {
			now: () => this.localNow(this.currentRelayNow),
			writer: id,
			author: this.bodyAuthor
		};
	}

	localNow(relayNow: number): number {
		return relayNow + this.skewMs + this.clock.offset;
	}

	private nextEnvelopeId(): string {
		this.seq += 1;
		return `${this.id}-env-${this.seq}`;
	}

	private async slotOf(key: string): Promise<string> {
		return sha256(`slot:${this.syncKey}:${key}`);
	}

	async applyLocalEdit(rng: SeededRng, relayNow: number): Promise<void> {
		this.currentRelayNow = relayNow;
		const now = this.localNow(relayNow);
		const liveNotes = withoutTombstoned(this.snapshot.notes, this.snapshot.tombstones);
		const action = rng.int(0, 6);

		if (action === 0 || liveNotes.length === 0) {
			// Create a new note (deterministic unique id)
			const id = `n-${this.id}-${++this.seq}`;
			if (isTombstoned(id, this.snapshot.tombstones)) return;
			const bodyState = this.bodyAuthor.edit(id, { body: `init-${this.seq}` }, `init-${this.seq}`, {
				time: now,
				writer: this.id
			});
			const note = stampNewNote(
				{
					id,
					title: `T-${this.seq}`,
					body: bodyState.body,
					bodyDoc: bodyState.bodyDoc,
					color: rng.pick(COLORS),
					pinned: rng.chance(0.3),
					archived: false,
					trashed: false,
					trashedAt: null,
					createdAt: now,
					updatedAt: now,
					reminder: null,
					labels: [],
					images: []
				},
				this.id
			);
			this.snapshot.notes = [...this.snapshot.notes, note];
			return;
		}

		const target = rng.pick(liveNotes);
		const idx = this.snapshot.notes.findIndex((n) => n.id === target.id);
		if (idx < 0) return;

		if (action === 1) {
			// Edit title & color through the canonical applyNoteEdit path
			this.snapshot.notes[idx] = applyNoteEdit(
				target,
				{ title: `${this.id}-${this.seq++}`, color: rng.pick(COLORS) },
				this.editCtx
			);
		} else if (action === 2) {
			// Concurrent Yjs body edit through applyNoteEdit
			const nextBody = `${target.body} +${this.id[this.id.length - 1]}${this.seq++}`.slice(-80);
			this.snapshot.notes[idx] = applyNoteEdit(target, { body: nextBody }, this.editCtx);
		} else if (action === 3) {
			// Add or remove an attachment through applyNoteEdit
			const existing = target.images ?? [];
			if (existing.length < 2 && rng.chance(0.65)) {
				const imgId = `img-${this.id}-${++this.seq}`;
				const dataUrl = `data:image/png;base64,${btoa(`${imgId}:${this.seq}`)}`;
				const hash = await sha256(dataUrl);
				const img: NoteImage = {
					id: imgId,
					mime: 'image/png',
					dataUrl,
					createdAt: now,
					contentHash: hash
				};
				this.snapshot.notes[idx] = applyNoteEdit(
					target,
					{ images: [...existing, img] },
					this.editCtx
				);
			} else if (existing.length > 0) {
				const drop = rng.pick(existing);
				this.snapshot.notes[idx] = applyNoteEdit(
					target,
					{ images: existing.filter((i) => i.id !== drop.id) },
					this.editCtx
				);
			}
		} else if (action === 4) {
			// Permanent delete (tombstone)
			this.snapshot.tombstones = newestTombstones(this.snapshot.tombstones, { [target.id]: now });
			this.snapshot.notes = withoutTombstoned(this.snapshot.notes, this.snapshot.tombstones);
		} else {
			// Create or rename a label
			const labelId = `lbl-${rng.int(1, 4)}`;
			const prev = this.snapshot.labels.find((l) => l.id === labelId);
			const updatedAt = Math.max(now, (prev?.updatedAt ?? 0) + 1);
			const label: Label = {
				id: labelId,
				name: `L-${this.id}-${++this.seq}`,
				createdAt: prev?.createdAt ?? updatedAt,
				updatedAt,
				writer: this.id
			};
			this.snapshot.labels = mergeLabelLists(this.snapshot.labels, [label]);
		}
	}

	/** Perform one paginated sync round against the simulated relay. Returns count of uploaded/deleted mutations. */
	async syncOnce(
		relay: SimulatedRelay,
		pageSize: number,
		fault: 'none' | 'drop-before-commit' | 'drop-after-commit'
	): Promise<{ mutations: number; hasMore: boolean; ok: boolean }> {
		if (this.partitioned) return { mutations: 0, hasMore: false, ok: false };

		const localRecords = await buildSyncRecords(this.snapshot);
		const held = relayHeldVersions(this.onRelay);
		const dueAttachments = localRecords.filter(
			(r) => r.payload.kind === 'attachment' && this.baseline[r.key] !== r.fingerprint
		);
		const heldAfter = new Map(held);
		for (const att of dueAttachments) {
			if (att.payload.kind === 'attachment') {
				heldAfter.set(att.payload.value.id, att.payload.value.hash);
			}
		}

		const outgoing: SyncRecord[] = [...dueAttachments];
		for (const rec of localRecords) {
			if (rec.payload.kind === 'attachment') continue;
			const wireRec = rec.payload.kind === 'note' ? await noteRecordForRelay(rec, heldAfter) : rec;
			if (this.baseline[wireRec.key] !== wireRec.fingerprint) {
				outgoing.push(wireRec);
			}
		}

		const sentRecordIds = new Map<string, string>();
		const envelopes = await Promise.all(
			outgoing.map(async (rec) => {
				const slot = await this.slotOf(rec.key);
				this.slotToKey.set(slot, rec.key);
				const id = this.nextEnvelopeId();
				sentRecordIds.set(rec.key, id);
				return {
					id,
					slot,
					expectedId: this.recordIds[rec.key] ?? null,
					ciphertext: encryptSyncPayload(this.syncKey, rec.payload, slot)
				};
			})
		);

		const deletable = planDeletableKeys({
			recordIds: this.recordIds,
			snapshot: this.snapshot,
			pullOnly: false,
			catchUpComplete: this.downloadsDrained
		});
		const deleteSlots = await Promise.all(
			deletable.map(async (key) => ({
				id: this.recordIds[key],
				slot: await this.slotOf(key)
			}))
		);

		const sentAt = relay.now + this.skewMs;
		const response = relay.sync(
			{ cursor: this.cursor, limit: pageSize, envelopes, deleteSlots },
			fault
		);
		if (!response.ok)
			return { mutations: envelopes.length + deleteSlots.length, hasMore: true, ok: false };

		this.clock.observe(response.serverTime, sentAt, sentAt + 20);
		this.cursor = response.cursor;
		this.downloadsDrained = !response.hasMore;

		const uploaded: Record<string, string> = {};
		if (response.writesAccepted) {
			for (const rec of outgoing) {
				uploaded[rec.key] = rec.fingerprint;
				this.recordIds[rec.key] = sentRecordIds.get(rec.key)!;
				if (rec.payload.kind === 'attachment') {
					this.onRelay.versions[rec.payload.value.id] = rec.payload.value.hash;
				} else if (rec.payload.kind === 'note') {
					this.onRelay.listed[rec.payload.value.id] = (rec.payload.value.images ?? []).map(
						(i) => i.id
					);
				}
			}
			for (const key of deletable) {
				delete this.recordIds[key];
				delete this.baseline[key];
			}
		}

		const remoteNotes: Note[] = [];
		const remoteLabels: Label[] = [];
		let remoteTombstones: Tombstones = {};
		let remoteLabelTombstones: Tombstones = {};
		const remoteAttachments = new Map<string, NoteImage>();
		const remoteFingerprints: Record<string, string> = {};

		// Preserve existing local attachment bytes for hydration
		for (const note of this.snapshot.notes) {
			for (const img of note.images ?? []) {
				if (img.dataUrl) remoteAttachments.set(img.id, img);
			}
		}

		for (const row of response.envelopes) {
			if (row.deleted) {
				const knownKey = this.slotToKey.get(row.slot);
				if (knownKey) {
					delete this.recordIds[knownKey];
					delete this.baseline[knownKey];
					if (knownKey.startsWith('note:')) delete this.onRelay.listed[knownKey.slice(5)];
					if (knownKey.startsWith('attachment:')) delete this.onRelay.versions[knownKey.slice(11)];
				}
				continue;
			}
			const payload = decryptSyncPayload(
				this.syncKey,
				row.ciphertext,
				row.slot
			) as SyncRecordPayload;
			const key = syncRecordKey(payload);
			this.slotToKey.set(row.slot, key);
			this.recordIds[key] = row.id;
			remoteFingerprints[key] = await sha256(payload);
			if (payload.kind === 'note') {
				this.onRelay.listed[payload.value.id] = (payload.value.images ?? []).map((i) => i.id);
				remoteNotes.push(hydrateNoteImages(payload.value, remoteAttachments));
			} else if (payload.kind === 'attachment') {
				this.onRelay.versions[payload.value.id] = payload.value.hash;
				remoteAttachments.set(payload.value.id, {
					id: payload.value.id,
					mime: payload.value.mime,
					dataUrl: payload.value.dataUrl,
					createdAt: payload.value.createdAt,
					...(payload.value.editedAt ? { editedAt: payload.value.editedAt } : {}),
					contentHash: payload.value.hash
				});
			} else if (payload.kind === 'label') {
				remoteLabels.push(payload.value);
			} else if (payload.kind === 'note-tombstone') {
				remoteTombstones = newestTombstones(remoteTombstones, { [payload.id]: payload.deletedAt });
			} else if (payload.kind === 'label-tombstone') {
				remoteLabelTombstones = newestTombstones(remoteLabelTombstones, {
					[payload.id]: payload.deletedAt
				});
			}
		}

		// Re-hydrate remote notes in case attachment row arrived after note row in the same page
		const hydratedRemoteNotes = remoteNotes.map((n) => ({
			...n,
			images: (n.images ?? []).map((img) => {
				const loaded = remoteAttachments.get(img.id);
				return loaded && (!loaded.contentHash || loaded.contentHash === img.contentHash)
					? { ...img, dataUrl: loaded.dataUrl }
					: img;
			})
		}));

		this.snapshot.tombstones = newestTombstones(this.snapshot.tombstones, remoteTombstones);
		this.snapshot.labelTombstones = newestTombstones(
			this.snapshot.labelTombstones,
			remoteLabelTombstones
		);
		this.snapshot.notes = withoutTombstoned(
			mergeNoteLists(this.snapshot.notes, hydratedRemoteNotes).map((n) => ({
				...n,
				images: (n.images ?? []).map((img) => {
					const loaded = remoteAttachments.get(img.id);
					return loaded && !img.dataUrl ? { ...img, dataUrl: loaded.dataUrl } : img;
				})
			})),
			this.snapshot.tombstones
		);
		this.snapshot.labels = withoutTombstoned(
			mergeLabelLists(this.snapshot.labels, remoteLabels),
			this.snapshot.labelTombstones
		);

		const mergedRecords = await buildSyncRecords(this.snapshot);
		const reconciled = reconcileBaseline({
			previous: this.baseline,
			uploaded,
			remote: remoteFingerprints,
			merged: fingerprintMapFrom(mergedRecords),
			currentKeys: currentRecordKeys(this.snapshot),
			referencedAttachments: referencedAttachmentIds(this.snapshot.notes, this.snapshot.tombstones),
			catchUpComplete: !response.hasMore
		});
		this.baseline = reconciled.baseline;

		// Step-by-step invariants on this device
		for (const note of this.snapshot.notes) {
			assertNoteInvariants(note);
			expect(isTombstoned(note.id, this.snapshot.tombstones)).toBe(false);
		}

		return {
			mutations: envelopes.length + deleteSlots.length,
			hasMore: response.hasMore || !response.writesAccepted,
			ok: true
		};
	}
}

function canonicalState(snapshot: SyncSnapshot) {
	return {
		notes: snapshot.notes
			.toSorted((a, b) => a.id.localeCompare(b.id))
			.map((n) => ({
				id: n.id,
				title: n.title,
				body: n.body,
				color: n.color,
				pinned: n.pinned,
				archived: n.archived,
				trashed: n.trashed,
				trashedAt: n.trashedAt,
				reminder: n.reminder,
				labels: n.labels,
				images: (n.images ?? []).map((i) => ({ id: i.id, contentHash: i.contentHash })),
				imageTombstones: n.imageTombstones ?? {},
				fieldTimes: n.fieldTimes,
				fieldWriters: n.fieldWriters
			})),
		labels: snapshot.labels.toSorted((a, b) => a.id.localeCompare(b.id)),
		tombstones: snapshot.tombstones,
		labelTombstones: snapshot.labelTombstones
	};
}

async function runSimulation(seed: number, steps: number): Promise<void> {
	const rng = new SeededRng(seed);
	const identity = createSyncIdentity();
	const relay = new SimulatedRelay();
	const devices = [
		new VirtualDevice('dev-a', identity.syncKey, -45_000),
		new VirtualDevice('dev-b', identity.syncKey, 0),
		new VirtualDevice('dev-c', identity.syncKey, +90_000)
	];

	for (let step = 0; step < steps; step++) {
		relay.now += rng.int(50, 2_000);
		const dev = rng.pick(devices);
		const roll = rng.next();
		if (roll < 0.45) {
			await dev.applyLocalEdit(rng, relay.now);
		} else if (roll < 0.85) {
			const fault = rng.chance(0.12)
				? 'drop-before-commit'
				: rng.chance(0.12)
					? 'drop-after-commit'
					: 'none';
			await dev.syncOnce(relay, 2, fault);
		} else {
			dev.partitioned = !dev.partitioned;
		}
	}

	// Heal all partitions and drain every device to quiescence
	for (const dev of devices) dev.partitioned = false;
	for (let round = 0; round < 20; round++) {
		let activity = 0;
		for (const dev of devices) {
			const res = await dev.syncOnce(relay, 4, 'none');
			activity += res.mutations + (res.hasMore ? 1 : 0);
		}
		if (activity === 0) break;
	}

	// Convergence invariant: all 3 devices agree bit-for-bit on canonical state
	const expected = canonicalState(devices[0].snapshot);
	for (const dev of devices.slice(1)) {
		expect(canonicalState(dev.snapshot), `seed=${seed} device=${dev.id} diverged`).toEqual(
			expected
		);
	}

	// Quiescence invariant: one more sync round uploads zero mutations (no ping-pong loop)
	for (const dev of devices) {
		const finalRound = await dev.syncOnce(relay, 10, 'none');
		expect(finalRound.mutations, `seed=${seed} device=${dev.id} not quiescent`).toBe(0);
	}

	// Relay attachment invariant: every attachment listed by a live relay note has its bytes on the relay
	const relayNotes: Array<{ id: string; images: Array<{ id: string; hash: string }> }> = [];
	const relayAttachmentHashes = new Map<string, string>();
	for (const row of relay.liveCiphertexts()) {
		const payload = decryptSyncPayload(
			identity.syncKey,
			row.ciphertext,
			row.slot
		) as SyncRecordPayload;
		if (payload.kind === 'note') {
			relayNotes.push({
				id: payload.value.id,
				images: (payload.value.images ?? []).map((i) => ({ id: i.id, hash: i.hash }))
			});
		} else if (payload.kind === 'attachment') {
			relayAttachmentHashes.set(payload.value.id, payload.value.hash);
		}
	}
	for (const note of relayNotes) {
		for (const img of note.images) {
			expect(
				relayAttachmentHashes.get(img.id),
				`seed=${seed} note ${note.id} lists attachment ${img.id} missing on relay`
			).toBe(img.hash);
		}
	}
	// Every live note's attachments are also present on the relay after convergence
	for (const note of expected.notes) {
		for (const img of note.images) {
			expect(
				relayAttachmentHashes.get(img.id),
				`seed=${seed} converged attachment ${img.id} missing on relay`
			).toBe(img.contentHash);
		}
	}
	// Verify recordKey consistency
	expect(recordKey('note', 'x')).toBe('note:x');
}

describe('deterministic multi-device sync simulation', () => {
	const SEEDS = [101, 202, 303, 404, 505, 606, 707, 808];

	it.each(SEEDS)(
		'converges all devices to identical quiescent state under faults and partitions (seed=%i)',
		async (seed) => {
			await runSimulation(seed, 50);
		}
	);
});
