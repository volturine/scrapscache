import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

type NoteState = 'absent' | 'live' | 'tombstoned';

type DeviceModel = {
	note: NoteState;
	time: number;
	hasAtt: boolean;
	drained: boolean;
};

type ProtocolState = {
	devices: [DeviceModel, DeviceModel];
	relayNote: NoteState;
	relayTime: number;
	relayListsAtt: boolean;
	relayAttExists: boolean;
};

export type ModelCheckSummary = {
	exploredStates: number;
	transitions: number;
	violations: string[];
};

function encodeState(s: ProtocolState): string {
	const [d0, d1] = s.devices;
	return [
		d0.note,
		d0.time,
		Number(d0.hasAtt),
		Number(d0.drained),
		d1.note,
		d1.time,
		Number(d1.hasAtt),
		Number(d1.drained),
		s.relayNote,
		s.relayTime,
		Number(s.relayListsAtt),
		Number(s.relayAttExists)
	].join('|');
}

function checkInvariants(prev: ProtocolState | null, curr: ProtocolState): string[] {
	const errors: string[] = [];
	// Invariant 1: NoDanglingRelayAttachment
	if (curr.relayListsAtt && !curr.relayAttExists) {
		errors.push(`NoDanglingRelayAttachment violated: ${encodeState(curr)}`);
	}
	// Invariant 2: NoTombstonedRelayAttachment
	if (curr.relayNote === 'tombstoned' && curr.relayListsAtt) {
		errors.push(`NoTombstonedRelayAttachment violated: ${encodeState(curr)}`);
	}
	// Invariant 3: NoDeviceOrphanAttachment
	for (let i = 0; i < curr.devices.length; i++) {
		if (curr.devices[i].note !== 'live' && curr.devices[i].hasAtt) {
			errors.push(`NoDeviceOrphanAttachment violated on d${i}: ${encodeState(curr)}`);
		}
	}
	// Action Invariant 4: NoSilentResurrection (monotone tombstones)
	if (prev) {
		if (prev.relayNote === 'tombstoned' && curr.relayNote !== 'tombstoned') {
			errors.push(`NoSilentResurrection violated on relay: ${encodeState(curr)}`);
		}
		for (let i = 0; i < curr.devices.length; i++) {
			if (prev.devices[i].note === 'tombstoned' && curr.devices[i].note !== 'tombstoned') {
				errors.push(`NoSilentResurrection violated on d${i}: ${encodeState(curr)}`);
			}
		}
	}
	return errors;
}

function nextStates(s: ProtocolState, maxClock: number): ProtocolState[] {
	const out: ProtocolState[] = [];
	for (const i of [0, 1] as const) {
		const d = s.devices[i];
		const withDevice = (nextDev: DeviceModel): [DeviceModel, DeviceModel] =>
			i === 0 ? [nextDev, s.devices[1]] : [s.devices[0], nextDev];

		// LocalEdit(d, FALSE | TRUE)
		if (d.note !== 'tombstoned' && d.time < maxClock) {
			for (const withAtt of [false, true]) {
				out.push({
					...s,
					devices: withDevice({ ...d, note: 'live', time: d.time + 1, hasAtt: withAtt })
				});
			}
		}

		// LocalDelete(d)
		if (d.note === 'live') {
			out.push({
				...s,
				devices: withDevice({ ...d, note: 'tombstoned', hasAtt: false })
			});
		}

		// SyncRound(d) — mirrors formal/SyncProtocol.tla
		const mergedNote: NoteState =
			d.note === 'tombstoned' || s.relayNote === 'tombstoned'
				? 'tombstoned'
				: d.note === 'live' || s.relayNote === 'live'
					? 'live'
					: 'absent';
		const mergedTime = Math.max(d.time, s.relayTime);
		const mergedHasAtt =
			mergedNote !== 'live'
				? false
				: d.time > s.relayTime
					? d.hasAtt
					: s.relayTime > d.time
						? s.relayListsAtt
						: d.hasAtt || s.relayListsAtt;
		const uploadAtt = mergedHasAtt || s.relayAttExists;
		const canGcAtt = d.drained && !mergedHasAtt && s.relayAttExists;
		const nextAttExists = canGcAtt ? false : uploadAtt;

		out.push({
			devices: withDevice({
				note: mergedNote,
				time: mergedTime,
				hasAtt: mergedHasAtt,
				drained: true
			}),
			relayNote: mergedNote,
			relayTime: mergedTime,
			relayListsAtt: mergedHasAtt,
			relayAttExists: nextAttExists
		});
	}
	return out;
}

/**
 * Exhaustive breadth-first state-space model checker mirroring formal/SyncProtocol.tla.
 * Explores every reachable state up to `maxClock` and checks all safety + convergence properties.
 */
export function modelCheckSyncProtocol(maxClock = 2): ModelCheckSummary {
	const init: ProtocolState = {
		devices: [
			{ note: 'absent', time: 0, hasAtt: false, drained: false },
			{ note: 'absent', time: 0, hasAtt: false, drained: false }
		],
		relayNote: 'absent',
		relayTime: 0,
		relayListsAtt: false,
		relayAttExists: false
	};

	const visited = new Set<string>([encodeState(init)]);
	const queue: ProtocolState[] = [init];
	const violations: string[] = [...checkInvariants(null, init)];
	let transitions = 0;

	while (queue.length > 0 && violations.length === 0) {
		const curr = queue.shift()!;
		for (const next of nextStates(curr, maxClock)) {
			transitions += 1;
			violations.push(...checkInvariants(curr, next));
			if (violations.length > 0) break;
			const key = encodeState(next);
			if (!visited.has(key)) {
				visited.add(key);
				queue.push(next);
			}
		}
		// Convergence check: from every reachable state, syncing d0 -> d1 -> d0 leaves d0 == d1
		let healed = curr;
		for (const idx of [0, 1, 0] as const) {
			const syncStep = nextStates(healed, maxClock).find(
				(st) =>
					st.devices[idx].drained &&
					st.relayNote !== undefined &&
					st.devices[1 - idx] === healed.devices[1 - idx] &&
					st !== healed
			);
			// Apply deterministic sync directly
			const d = healed.devices[idx];
			const mergedNote: NoteState =
				d.note === 'tombstoned' || healed.relayNote === 'tombstoned'
					? 'tombstoned'
					: d.note === 'live' || healed.relayNote === 'live'
						? 'live'
						: 'absent';
			const mergedTime = Math.max(d.time, healed.relayTime);
			const mergedHasAtt =
				mergedNote !== 'live'
					? false
					: d.time > healed.relayTime
						? d.hasAtt
						: healed.relayTime > d.time
							? healed.relayListsAtt
							: d.hasAtt || healed.relayListsAtt;
			const nextAttExists =
				d.drained && !mergedHasAtt && healed.relayAttExists
					? false
					: mergedHasAtt || healed.relayAttExists;
			const nextDev: DeviceModel = {
				note: mergedNote,
				time: mergedTime,
				hasAtt: mergedHasAtt,
				drained: true
			};
			void syncStep;
			healed = {
				devices: idx === 0 ? [nextDev, healed.devices[1]] : [healed.devices[0], nextDev],
				relayNote: mergedNote,
				relayTime: mergedTime,
				relayListsAtt: mergedHasAtt,
				relayAttExists: nextAttExists
			};
		}
		if (
			healed.devices[0].note !== healed.devices[1].note ||
			healed.devices[0].time !== healed.devices[1].time ||
			healed.devices[0].hasAtt !== healed.devices[1].hasAtt
		) {
			violations.push(`EventualConvergence violated from ${encodeState(curr)}`);
			break;
		}
	}

	return { exploredStates: visited.size, transitions, violations };
}

export function verifyZ3Proofs(smtPath = resolve('formal/sync_invariants.smt2')): {
	ok: boolean;
	proved: number;
	expected: number;
	output: string;
} {
	const expected = readFileSync(smtPath, 'utf8').match(/^\(check-sat\)/gm)?.length ?? 0;
	const res = spawnSync('z3', [smtPath], { encoding: 'utf8' });
	if (res.error) {
		return { ok: false, proved: 0, expected, output: `z3 could not run: ${res.error.message}` };
	}
	const lines = (res.stdout ?? '')
		.split('\n')
		.map((l) => l.trim())
		.filter(Boolean);
	const proved = lines.filter((line) => line === 'unsat').length;
	const ok = res.status === 0 && expected > 0 && lines.length === expected && proved === expected;
	return { ok, proved, expected, output: res.stdout + res.stderr };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const mc = modelCheckSyncProtocol(2);
	if (mc.violations.length > 0) {
		console.error('Protocol model-check failed:\n' + mc.violations.join('\n'));
		process.exit(1);
	}
	// A check that explored next to nothing proves nothing.
	if (mc.exploredStates <= 100) {
		console.error(`Protocol model-check explored only ${mc.exploredStates} states.`);
		process.exit(1);
	}
	console.log(
		`Protocol model-check passed: ${mc.exploredStates} reachable states, ${mc.transitions} transitions verified.`
	);

	const z3 = verifyZ3Proofs();
	if (!z3.ok) {
		console.error('Z3 formal verification failed:\n' + z3.output);
		process.exit(1);
	}
	console.log(`Z3 SMT proofs verified: ${z3.proved}/${z3.expected} theorems proved (all unsat).`);
}
