import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** A run that explored next to nothing proves nothing. */
const MIN_DISTINCT_STATES = 100;

/** Model-check formal/SyncProtocol.tla with TLC: every reachable state, every invariant and property in its .cfg. */
function checkSyncProtocol(): { ok: boolean; summary: string } {
	const metadir = mkdtempSync(join(tmpdir(), 'scrapscache-tlc-'));
	try {
		const res = spawnSync(
			'tlc',
			['-workers', '1', '-cleanup', '-metadir', metadir, 'SyncProtocol.tla'],
			{ cwd: resolve('formal'), encoding: 'utf8' }
		);
		if (res.error) return { ok: false, summary: `tlc could not run: ${res.error.message}` };
		const output = res.stdout + res.stderr;
		// The final summary line; Progress(...) lines print the counts with thousands separators.
		const summary = /^\d+ states generated, (\d+) distinct states found.*$/m.exec(output);
		const ok =
			res.status === 0 &&
			output.includes('Model checking completed. No error has been found.') &&
			Number(summary?.[1] ?? 0) > MIN_DISTINCT_STATES;
		return { ok, summary: ok && summary ? summary[0] : output };
	} finally {
		rmSync(metadir, { recursive: true, force: true });
	}
}

/** Run formal/sync_invariants.smt2 with Z3: every (check-sat) must come back unsat. */
function proveSmtTheorems(): { ok: boolean; summary: string } {
	const smtPath = resolve('formal/sync_invariants.smt2');
	const expected = readFileSync(smtPath, 'utf8').match(/^\(check-sat\)/gm)?.length ?? 0;
	const res = spawnSync('z3', [smtPath], { encoding: 'utf8' });
	if (res.error) return { ok: false, summary: `z3 could not run: ${res.error.message}` };
	const lines = res.stdout
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);
	const proved = lines.filter((line) => line === 'unsat').length;
	const ok = res.status === 0 && expected > 0 && lines.length === expected && proved === expected;
	return {
		ok,
		summary: ok ? `${proved}/${expected} theorems proved (all unsat)` : res.stdout + res.stderr
	};
}

const tlc = checkSyncProtocol();
if (!tlc.ok) {
	console.error('TLC model check of formal/SyncProtocol.tla failed:\n' + tlc.summary);
	process.exit(1);
}
console.log(`TLC model check passed: ${tlc.summary}`);

const z3 = proveSmtTheorems();
if (!z3.ok) {
	console.error('Z3 proofs in formal/sync_invariants.smt2 failed:\n' + z3.summary);
	process.exit(1);
}
console.log(`Z3 proofs passed: ${z3.summary}`);
