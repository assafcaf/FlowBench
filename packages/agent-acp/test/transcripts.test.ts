/**
 * The engine's reading of real agent turns is pinned (ADR-0051 item 3): each recorded transcript in
 * `transcripts/` folds to the `.folded.json` beside it. Record one with `record.test.ts`; pin it
 * with `FLOWBENCH_PIN=1 npx vitest run test/transcripts.test.ts`, then read the diff before committing.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TRANSCRIPTS, fold, transcripts, type Folded } from './transcripts.js';

/** Every harness the engine runs (ADR-0043). */
const HARNESSES = ['claude', 'codex', 'pi'];
/**
 * Harnesses with no recorded transcript yet, and why: recording needs the real agent, installed
 * and signed in, which this repository's CI does not have. Each leaves this list when its
 * transcript lands; the test below holds the two lists to every harness.
 */
const PENDING: Record<string, string> = {
  claude: 'to be recorded on a signed-in machine (test/transcripts/README.md)',
  codex: 'to be recorded on a signed-in machine (test/transcripts/README.md)',
  pi: 'to be recorded on a signed-in machine (test/transcripts/README.md)',
};

/**
 * TODO(2026-12-13): the PC QA thread records claude, codex and pi in the follow-up PR to #154
 * (tech-lead ruling on ADR-0051 item 3). Past this date a PENDING entry fails the suite: record the
 * harness, or move this date with a reason in that PR.
 */
const PENDING_UNTIL = '2026-12-13';

const all = transcripts();

describe('recorded agent turns (ADR-0051 item 3)', () => {
  it('every harness has a recorded transcript, or says why not yet', () => {
    const recorded = new Set(all.map((x) => x.t.harness));
    for (const h of HARNESSES) expect(recorded.has(h) !== Object.hasOwn(PENDING, h), `${h}: recorded and pending must not both hold, nor neither`).toBe(true);
    for (const h of Object.keys(PENDING)) expect(HARNESSES).toContain(h);
  });

  it('no harness stays pending past its dated TODO', () => {
    const left = Object.keys(PENDING);
    const due = Date.parse(`${PENDING_UNTIL}T23:59:59Z`);
    expect(Number.isNaN(due)).toBe(false);
    expect(left.length === 0 || Date.now() <= due, `Still not recorded after ${PENDING_UNTIL}: ${left.join(', ')}. Record them (test/transcripts/README.md) or move PENDING_UNTIL with a reason.`).toBe(true);
  });

  for (const { name, t } of all) {
    it(`${name}: folds as pinned`, () => {
      const got: Folded = fold(t);
      const pin = join(TRANSCRIPTS, `${name}.folded.json`);
      if (process.env['FLOWBENCH_PIN'] === '1') writeFileSync(pin, `${JSON.stringify(got, null, 2)}\n`);
      expect(existsSync(pin), `${name} has no pinned fold: pin it (see the top of this file)`).toBe(true);
      expect(got).toEqual(JSON.parse(readFileSync(pin, 'utf8')));
    });

    it(`${name}: every tool call is one line that ends once, and no report repeats the one before it`, () => {
      const { reports } = fold(t);
      const ended = new Map<string, number>();
      let prev = '';
      for (const r of reports) {
        const s = JSON.stringify(r);
        expect(s).not.toBe(prev);
        prev = s;
        if (r.kind !== 'tool' || r.call === undefined) continue;
        if (r.status === 'completed' || r.status === 'failed') ended.set(r.call, (ended.get(r.call) ?? 0) + 1);
        else expect(ended.has(r.call), `${r.call} reported running after it ended`).toBe(false);
      }
      for (const [call, n] of ended) expect(n, call).toBe(1);
    });
  }
});
