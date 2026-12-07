/**
 * ADR-0059 amendment 1 at the engine's door: a run that continues another has the carried steps'
 * run files in its own folder before its first step reads them, each proven against the old run's
 * log; a file that is gone or changed is named at Check, and the run never starts.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PlanStep } from '@flowbench/contracts';
import type { TurnCall } from '@flowbench/engine-node';
import { agent, clone, command, engine, placeOf, plan, settled, sh, startBody, writingRunner } from './support.js';

/** Start writes the request into the run's folder; write reads it and writes a draft; read reads the draft and writes a review. */
const STEPS: PlanStep[] = [
  agent('write', { brief: { text: 'Draft it.', outputs: ['.work/runs/{run}/draft.md'], checks: [], params: [] } }),
  agent('read', { brief: { text: 'Review it.', outputs: ['.work/runs/{run}/review.md'], checks: [], params: [] } }),
];
const PLAN = (() => {
  const p = plan(STEPS);
  const main = p.workflows['main'];
  if (main === undefined) throw new Error('no main');
  const start: PlanStep = { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger', inputs: [{ port: 'request', path: '.work/runs/{run}/start-out.md' }] };
  main.steps['start'] = start;
  return p;
})();

const own = (c: TurnCall, f: string) => join(c.cwd, '.work', 'runs', c.runId, f);
/** Each step reads what the step before it wrote in this run's own folder, and fails the turn when it is not there. */
const reading = (seen: string[]) =>
  writingRunner([], (c) => {
    const needs = c.step === 'write' ? 'start-out.md' : 'draft.md';
    if (!existsSync(own(c, needs))) return Promise.reject(new Error(`${needs} is not there`));
    seen.push(`${c.runId}:${c.step} read ${readFileSync(own(c, needs), 'utf8').trim()}`);
    mkdirSync(join(c.cwd, '.work', 'runs', c.runId), { recursive: true });
    writeFileSync(own(c, c.step === 'write' ? 'draft.md' : 'review.md'), `${c.step} by ${c.runId}\n`);
    return Promise.resolve({ stopReason: 'end_turn', last: 'Done.', session: `s-${c.runId}-${c.step}` });
  });

async function oldRun() {
  const c = clone();
  const seen: string[] = [];
  const e = await engine({ clone: c, runner: reading(seen) });
  const r = await e.send(command('start', 'r1', startBody(c.base, STEPS, { plan: PLAN, inputs: { request: 'Build it.' } })));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  await settled(e, 'r1');
  const done = sh(c.dir, 'rev-parse', 'flowbench/run').trim();
  const cont = (runId: string, carry: string[]) => startBody(done, STEPS, { plan: PLAN, place: { repo: 'demo', base: done, branch: `flowbench/${runId}` }, continues: { run: 'r1', commit: done, carry } });
  return { c, e, seen, done, cont };
}

describe('a continued run carries its steps\' run files (ADR-0059 amendment 1, QA P17-5)', () => {
  it('a carried Start: the step that runs again reads the request the old run was given', async () => {
    const { e, seen, cont } = await oldRun();
    try {
      const r = await e.send(command('start', 'r2', cont('r2', ['main:start'])));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      await settled(e, 'r2');
      expect(seen).toContain('r2:write read Build it.');
      const files = join(placeOf(e.cfg.dataDir, 'r2'), 'checkout', '.work', 'runs', 'r2');
      expect(readFileSync(join(files, 'start-out.md'), 'utf8')).toBe('Build it.');
      expect(readFileSync(join(files, 'review.md'), 'utf8')).toBe('read by r2\n');
    } finally {
      await e.close();
    }
  });

  it('a carried middle step: what follows runs again on the carried draft', async () => {
    const { e, seen, cont } = await oldRun();
    try {
      const r = await e.send(command('start', 'r3', cont('r3', ['main:start', 'main:write'])));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      await settled(e, 'r3');
      expect(seen.filter((s) => s.startsWith('r3:'))).toEqual(['r3:read read write by r1']);
      const files = join(placeOf(e.cfg.dataDir, 'r3'), 'checkout', '.work', 'runs', 'r3');
      expect(readFileSync(join(files, 'draft.md'), 'utf8')).toBe('write by r1\n');
      expect(readFileSync(join(files, 'review.md'), 'utf8')).toBe('read by r3\n');
    } finally {
      await e.close();
    }
  });

  it('a carried file that is gone or changed is named at Check, and the run never starts', async () => {
    const { e, cont } = await oldRun();
    try {
      const old = join(placeOf(e.cfg.dataDir, 'r1'), 'checkout', '.work', 'runs', 'r1');
      rmSync(join(old, 'start-out.md'));
      writeFileSync(join(old, 'draft.md'), 'edited by hand\n');
      const check = await e.post('/v1/check', { repo: 'demo', plan: PLAN, bindings: [], continues: { run: 'r1', carry: ['main:start', 'main:write'] } });
      expect(check.status).toBe(200);
      const problems = (check.body as { problems: string[] }).problems;
      expect(problems).toEqual([
        expect.stringMatching(/^start-out\.md, which Start wrote in run r1, is not in that run's folder any more/),
        expect.stringMatching(/^draft\.md, which write wrote in run r1, has changed since it wrote it/),
      ]);
      const r = await e.send(command('start', 'r4', cont('r4', ['main:start', 'main:write'])));
      expect(r.body).toMatchObject({ code: 'refused', message: expect.stringContaining('start-out.md, which Start wrote in run r1') as string });
      expect(existsSync(join(placeOf(e.cfg.dataDir, 'r4'), 'checkout'))).toBe(false);
      // a run the engine does not hold carries nothing
      const none = await e.post('/v1/check', { repo: 'demo', plan: PLAN, bindings: [], continues: { run: 'r0', carry: ['main:start'] } });
      expect((none.body as { problems: string[] }).problems).toEqual([expect.stringContaining('Run r0 is not in this engine')]);
    } finally {
      await e.close();
    }
  });
});
