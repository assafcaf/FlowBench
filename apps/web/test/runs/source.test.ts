import { describe, expect, it } from 'vitest';
import { ok, fail, type EngineEvent, type MyRun, type Result } from '@flowbench/contracts';
import { RunsSource, type Gateway } from '../../src/runs/source';
import { agent, logOf, planOf, started } from '../../../../packages/run-view/test/support';

const plan = planOf([agent('design')], [['design']]);
const AT = '2026-12-02T10:00:00.000Z';

/** A Gateway holding the given logs, answering pages of `page` events. */
function fakeGateway(logs: Record<string, { mine: Partial<MyRun>; events: EngineEvent[] }>, page = 2) {
  const commands: Array<{ runId: string; type: string; body: unknown }> = [];
  const starts: unknown[] = [];
  const pages: number[] = [];
  const mine = (id: string): MyRun => ({ runId: id, project: 'p1', version: 3, createdAt: AT, engine: { runId: id, status: 'running', seq: 1, workflow: 'main', project: 'p1', startedAt: AT }, ...logs[id]?.mine });
  const gw: Gateway = {
    me: () => Promise.resolve(ok({ person: 'ana', expiresAt: AT })),
    runs: () => Promise.resolve(ok({ runs: Object.keys(logs).map(mine) })),
    events: (id, after = 0) => {
      pages.push(after);
      const all = logs[id]?.events ?? [];
      return Promise.resolve(ok({ events: all.filter((e) => e.seq > after).slice(0, page), last: all.length }));
    },
    command: (runId, _key, type, body) => {
      commands.push({ runId, type, body });
      return Promise.resolve(type === 'stop' ? fail('refused', 'It already stopped.') : ok({ runId, seq: 9 }));
    },
    start: (_key, body) => {
      starts.push(body);
      return Promise.resolve(ok({ runId: 'run-2', seq: 1 }));
    },
    async *stream(id, after): AsyncGenerator<EngineEvent, Result<null>> {
      for (const e of logs[id]?.events ?? []) if (e.seq > after - 1) yield e;
      return Promise.resolve(ok(null));
    },
  };
  return { gw, commands, starts, pages };
}

const log = logOf([started(plan, { request: 'Add CSV export\nmore' }), { type: 'InstanceReady', inst: 'main:design', attempt: 1 }]);

describe('runs from the Gateway (source.ts)', () => {
  it('the list catches each run up page by page, folds its summary, and keeps a project’s', async () => {
    const f = fakeGateway({ 'run-1': { mine: {}, events: log }, 'run-0': { mine: { project: 'other' }, events: log }, 'run-x': { mine: { engine: null }, events: [] } });
    const s = new RunsSource(f.gw);
    const all = await s.list('p1');
    expect(all.map((r) => [r.rid, r.title, r.state])).toEqual([['r1', 'Add CSV export', 'running']]);
    expect(f.pages).toEqual([0]);
    // a second read asks only for what is new
    await s.list('p1');
    expect(f.pages).toEqual([0, 2]);
  });

  it('a run’s page is its fold; one that is not yours is said so', async () => {
    const s = new RunsSource(fakeGateway({ 'run-1': { mine: {}, events: log } }).gw);
    const { run } = await s.get('run-1');
    expect(run.steps.map((r) => r.key)).toContain('main.design');
    await expect(s.get('run-9')).rejects.toThrow(/not one of yours/);
  });

  it('following the stream folds only events the page does not hold yet', async () => {
    const s = new RunsSource(fakeGateway({ 'run-1': { mine: {}, events: log } }).gw);
    await s.get('run-1');
    const seen: number[] = [];
    await s.follow('run-1', new AbortController().signal, (e) => seen.push(e.seq), () => undefined);
    expect(seen).toEqual([]);
    expect(s.foldOf('run-1')?.seq).toBe(2);
  });

  it('commands go to the run; a refusal is thrown in the Gateway’s words', async () => {
    const f = fakeGateway({ 'run-1': { mine: {}, events: log } });
    const s = new RunsSource(f.gw);
    await s.command('run-1', 'resume', {});
    await expect(s.command('run-1', 'stop', {})).rejects.toThrow('It already stopped.');
    expect(f.commands.map((c) => c.type)).toEqual(['resume', 'stop']);
  });

  it('Restart starts the same version, place and inputs again, linked to the old run', async () => {
    const f = fakeGateway({ 'run-1': { mine: {}, events: log } });
    const s = new RunsSource(f.gw);
    expect(await s.restart('run-1')).toBe('run-2');
    expect(f.starts[0]).toMatchObject({ project: 'p1', version: 3, inputs: { request: 'Add CSV export\nmore' }, restartOf: 'run-1' });
  });
});
