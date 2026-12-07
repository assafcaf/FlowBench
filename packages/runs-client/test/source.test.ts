import { describe, expect, it, vi } from 'vitest';
import { IMPORT_CONTRACT, ok, fail, type EngineEvent, type EngineEventBody, type ImportedEvent, type MyRun, type Result } from '@flowbench/contracts';
import { READ_ONLY, RunsSource, backoff, backoffMs, type Gateway } from '../src/source.js';
import { agent, logOf, planOf, started } from './support.js';

const plan = planOf([agent('design')], [['design']]);
const AT = '2026-12-02T10:00:00.000Z';

/** A Gateway holding the given logs, answering pages of `page` events. */
function fakeGateway(logs: Record<string, { mine: Partial<MyRun>; events: EngineEvent[] }>, page = 2, next?: string) {
  const commands: Array<{ runId: string; type: string; body: unknown }> = [];
  const starts: unknown[] = [];
  const pages: number[] = [];
  const mine = (id: string): MyRun => ({ runId: id, project: 'p1', version: 3, createdAt: AT, engine: { runId: id, status: 'running', seq: logs[id]?.events.length ?? 0, workflow: 'main', project: 'p1', startedAt: AT }, ...logs[id]?.mine });
  const gw: Gateway = {
    me: () => Promise.resolve(ok({ person: 'ana', expiresAt: AT })),
    runs: (before) => Promise.resolve(ok({ runs: before === undefined ? Object.keys(logs).map(mine) : [], ...(next !== undefined && before === undefined ? { next } : {}) })),
    events: (id, after) => {
      pages.push(after ?? 0);
      const all = logs[id]?.events ?? [];
      return Promise.resolve(ok({ events: all.filter((e) => e.seq > (after ?? 0)).slice(0, page), last: all.length }));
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
    importedEvents: (id, after, limit) => {
      const all = (logs[id]?.events ?? []) as unknown as ImportedEvent[];
      return Promise.resolve(ok({ events: all.filter((e) => e.seq > (after ?? 0)).slice(0, limit ?? page), last: all.length }));
    },
    files: (_id, path) => Promise.resolve(path === 'missing' ? fail('not_found', 'No such file.') : ok({ kind: 'file' as const, path: path ?? '', size: 2, mtime: AT, text: 'hi' })),
    deleteRun: (runId, branches) => Promise.resolve(runId === 'run-busy' ? fail('conflict', 'It is still going. Abandon it first, then delete it.') : ok({ runId, removed: { lines: 2, files: true, branches: branches ? [`flowbench/${runId}`] : [] } })),
  };
  const grow = (id: string, events: EngineEvent[]): void => {
    const l = logs[id];
    if (l) l.events = events;
  };
  return { gw, commands, starts, pages, grow };
}

const log = logOf([started(plan, { request: 'Add CSV export\nmore' }), { type: 'InstanceReady', inst: 'main:design', attempt: 1 }]);

describe('runs from the Gateway (source.ts)', () => {
  it('reads a run file, and deletes an ended run (a running one is refused)', async () => {
    const s = new RunsSource(fakeGateway({ 'run-1': { mine: {}, events: log } }).gw);
    expect(await s.files('run-1', 'output/a.log')).toMatchObject({ kind: 'file', text: 'hi' });
    await expect(s.files('run-1', 'missing')).rejects.toMatchObject({ code: 'not_found' });
    await s.list();
    expect(await s.delete('run-1', true)).toEqual({ runId: 'run-1', removed: { lines: 2, files: true, branches: ['flowbench/run-1'] } });
    await expect(s.delete('run-busy', false)).rejects.toThrow('Abandon it first');
  });

  it('the list catches each run up page by page, folds its summary, and keeps a project’s', async () => {
    const f = fakeGateway({ 'run-1': { mine: {}, events: log }, 'run-0': { mine: { project: 'other' }, events: log }, 'run-x': { mine: { engine: null }, events: [] } });
    const s = new RunsSource(f.gw);
    const all = await s.list('p1');
    expect(all.map((r) => [r.rid, r.title, r.state])).toEqual([['r1', 'Add CSV export', 'running']]);
    expect(f.pages).toEqual([0]);
    // a run whose log has not grown is not read again: the list's summary names its last event
    await s.list('p1');
    expect(f.pages).toEqual([0]);
    // one that grew is read from what the fold holds
    f.grow('run-1', logOf([...log.map(({ seq: _s, at: _a, ...b }) => b), { type: 'EffectRequested', id: 'e1', inst: 'main:design', input: { kind: 'turn', inst: 'main:design', agent: 'a-design', step: 'design', fresh: true, prompt: 'Do design.', outputs: [] } }]));
    await s.list('p1');
    expect(f.pages).toEqual([0, 2]);
  });

  it("names where the engine keeps a run on its disk, in the list and on its page, only when the engine does (ADR-0049)", async () => {
    const folder = '/data/engine/places/0123456789ab';
    const one = logOf([{ ...started(plan), runId: 'run-1' } as EngineEventBody]);
    const two = logOf([{ ...started(plan), runId: 'run-2' } as EngineEventBody]);
    const engine = { runId: 'run-1', status: 'running' as const, seq: one.length, workflow: 'main', project: 'p1', startedAt: AT, folder };
    const s = new RunsSource(fakeGateway({ 'run-1': { mine: { engine }, events: one }, 'run-2': { mine: {}, events: two } }).gw);
    const all = await s.list();
    expect(all.map((r) => [r.runId, r.engineFolder])).toEqual(expect.arrayContaining([['run-1', folder], ['run-2', undefined]]));
    expect((await s.get('run-1')).run.engineFolder).toBe(folder);
    expect((await s.get('run-2')).run).not.toHaveProperty('engineFolder');
  });

  it('a run another continues on a newer version says which, in the list and on its page', async () => {
    const one = logOf([{ ...started(plan), runId: 'run-1' } as EngineEventBody]);
    const two = logOf([{ ...started(plan), runId: 'run-2', continues: { run: 'run-1', commit: 'c'.repeat(40), carry: ['main:design'] } } as EngineEventBody]);
    const s = new RunsSource(fakeGateway({ 'run-1': { mine: {}, events: one }, 'run-2': { mine: {}, events: two } }).gw);
    const all = await s.list();
    expect(all.find((r) => r.runId === 'run-1')?.continuedAs).toBe('run-2');
    expect(all.find((r) => r.runId === 'run-2')).toMatchObject({ continues: 'run-1' });
    expect(all.find((r) => r.runId === 'run-2')?.continuedAs).toBeUndefined();
    expect((await s.get('run-1')).run.continuedAs).toBe('run-2');
    expect((await s.get('run-2')).run.continuedAs).toBeUndefined();
    // what a held run shows now, read from its fold with nothing fetched: the row and the page agree
    const n = s.now('run-1');
    expect(n?.summary.continuedAs).toBe('run-2');
    expect(n?.run.continuedAs).toBe('run-2');
    expect(s.now('run-2')).toMatchObject({ summary: { runId: 'run-2' }, run: { runId: 'run-2' } });
    expect(s.now('run-2')?.summary.continuedAs).toBeUndefined();
    expect(s.now('run-9')).toBeUndefined();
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

  it('a run held but not read yet has nothing to show now', async () => {
    const f = fakeGateway({ 'run-1': { mine: {}, events: log } });
    const events = f.gw.events.bind(f.gw);
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    f.gw.events = async (id, after, limit) => {
      await held;
      return events(id, after, limit);
    };
    const s = new RunsSource(f.gw);
    const reading = s.get('run-1');
    await vi.waitFor(() => {
      expect(s.foldOf('run-1')).toBeDefined();
    });
    expect(s.now('run-1')).toBeUndefined();
    release();
    await reading;
    expect(s.now('run-1')).toBeDefined();
  });

  it('a read of the log that was in flight while the stream folded the same events skips them, and catches up', async () => {
    const f = fakeGateway({ 'run-1': { mine: {}, events: log } }, 10);
    const s = new RunsSource(f.gw);
    await s.get('run-1');
    // the run moves on: two events, a read of the log on its way while the stream delivers them
    const grown = [...log, ...logOf([started(plan), { type: 'InstanceReady', inst: 'main:design', attempt: 1 }, { type: 'TurnStarted', inst: 'main:design', turn: 1, at: AT }, { type: 'TurnEnded', inst: 'main:design', turn: 1, at: AT, stop: 'end_turn' }] as EngineEventBody[]).slice(2)];
    f.grow('run-1', grown);
    const events = f.gw.events.bind(f.gw);
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    f.gw.events = async (id, after, limit) => {
      const page = await events(id, after, limit);
      await held;
      return page;
    };
    const reading = s.get('run-1');
    await s.follow('run-1', new AbortController().signal, () => undefined, () => undefined);
    expect(s.foldOf('run-1')?.seq).toBe(4);
    release();
    await expect(reading).resolves.toBeDefined();
    expect(s.foldOf('run-1')?.seq).toBe(4);
  });

  it('commands go to the run; a refusal is thrown in the Gateway’s words', async () => {
    const f = fakeGateway({ 'run-1': { mine: {}, events: log } });
    const s = new RunsSource(f.gw);
    await s.command('run-1', 'resume', {});
    await expect(s.command('run-1', 'stop', {})).rejects.toThrow('It already stopped.');
    expect(f.commands.map((c) => c.type)).toEqual(['resume', 'stop']);
  });

  it('a command whose answer never came is sent again with the same key, so the engine does it once; a new one gets a new key (QA P15-3)', async () => {
    const f = fakeGateway({ 'run-1': { mine: {}, events: log } });
    const keys: string[] = [];
    const answers = [fail('unavailable', 'The Gateway did not answer within 30 s.'), ok({ runId: 'run-1', seq: 9 }), ok({ runId: 'run-1', seq: 10 })];
    f.gw.command = (_runId, key) => {
      keys.push(key);
      return Promise.resolve(answers.shift() ?? ok({ runId: 'run-1', seq: 11 }));
    };
    const s = new RunsSource(f.gw);
    await expect(s.command('run-1', 'retry', { inst: 'main:write' })).rejects.toThrow('did not answer');
    await s.command('run-1', 'retry', { inst: 'main:write' });
    await s.command('run-1', 'retry', { inst: 'main:write' });
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('Restart starts the same version, place and inputs again, linked to the old run', async () => {
    const f = fakeGateway({ 'run-1': { mine: {}, events: log } });
    const s = new RunsSource(f.gw);
    expect(await s.restart('run-1')).toBe('run-2');
    expect(f.starts[0]).toMatchObject({ project: 'p1', version: 3, inputs: { request: 'Add CSV export\nmore' }, restartOf: 'run-1' });
  });

  it('reads at most two pages of the list; a refusal of the list is thrown', async () => {
    const f = fakeGateway({ 'run-1': { mine: {}, events: log } }, 2, 'run-1');
    expect(await new RunsSource(f.gw).list()).toHaveLength(1);
    const g = fakeGateway({});
    g.gw.runs = () => Promise.resolve(fail('unavailable', 'The Gateway is down.'));
    await expect(new RunsSource(g.gw).list()).rejects.toThrow('The Gateway is down.');
    g.gw.me = () => Promise.resolve(fail('refused', 'Sign in.'));
    expect(await new RunsSource(fakeGateway({ 'run-1': { mine: {}, events: log } }).gw).list()).toHaveLength(1);
  });

  it('a finished run is read once; a stream that ends refused says why', async () => {
    const done = logOf([...log.map(({ seq: _s, at: _a, ...b }) => b), { type: 'RunEnded', result: 'success', notice: 'Done.' }]);
    const f = fakeGateway({ 'run-1': { mine: {}, events: done } }, 10);
    const s = new RunsSource(f.gw);
    await s.list();
    await s.list();
    expect(f.pages).toEqual([0]);
    // a finished run is not followed: its engine no longer holds it, and nothing more will come
    let streamed = 0;
    f.gw.stream = async function* (): AsyncGenerator<EngineEvent, Result<null>> {
      streamed++;
      yield* [];
      return Promise.resolve(fail('not_found', 'No such run.'));
    };
    await s.follow('run-1', new AbortController().signal, () => undefined, () => undefined);
    expect(streamed).toBe(0);
    const live = fakeGateway({ 'run-2': { mine: {}, events: log } });
    live.gw.stream = f.gw.stream;
    await expect(new RunsSource(live.gw).follow('run-2', new AbortController().signal, () => undefined, () => undefined)).rejects.toThrow('No such run.');
    expect(s.foldOf('run-9')).toBeUndefined();
  });

  it('a person\'s commit of a finished run is drawn from its own event: over the stream, else from the log (QA P10-1)', async () => {
    const ended = [...log.map(({ seq: _s, at: _a, ...b }) => b), { type: 'RunEnded', result: 'success', notice: 'Done.' } as EngineEventBody];
    const fact: EngineEventBody = { type: 'WorkCommitted', message: 'Keep it', by: 'ana', work: { kind: 'work', dirty: 0, commit: 'a'.repeat(40) } };
    const f = fakeGateway({ 'run-1': { mine: {}, events: logOf(ended) } }, 10);
    const s = new RunsSource(f.gw);
    await s.get('run-1');
    f.grow('run-1', logOf([...ended, fact]));
    f.gw.command = (runId) => Promise.resolve(ok({ runId, seq: 4 }));
    const seq = await s.commandAt('run-1', 'commitWork', { message: 'Keep it' });
    let drawn = 0;
    await s.followTo('run-1', seq, () => drawn++);
    expect(drawn).toBe(1);
    expect(s.foldOf('run-1')?.summary()).toMatchObject({ state: 'done', engineStatus: 'ended', committed: { by: 'ana', message: 'Keep it' } });
    // caught up already: nothing to read
    await s.followTo('run-1', seq, () => drawn++);
    expect(drawn).toBe(1);

    // an engine that no longer holds the run refuses the stream: the fact is read from the log
    const g = fakeGateway({ 'run-2': { mine: {}, events: logOf(ended) } }, 10);
    const t = new RunsSource(g.gw);
    await t.get('run-2');
    g.grow('run-2', logOf([...ended, fact]));
    g.gw.stream = async function* (_id, _after, _signal, _link, wait): AsyncGenerator<EngineEvent, Result<null>> {
      yield* [];
      await wait?.(1);
      return Promise.resolve(ok(null));
    };
    let again = 0;
    await t.followTo('run-2', 4, () => again++);
    expect(again).toBe(1);
    expect(t.foldOf('run-2')?.seq).toBe(4);

    // a run not read yet is found first; a line of a type a newer engine added keeps its place and draws nothing
    const h = fakeGateway({ 'run-3': { mine: {}, events: logOf([...ended, fact]) } }, 10);
    h.gw.stream = async function* (_id, after, _signal, link): AsyncGenerator<EngineEvent, Result<null>> {
      link?.('open');
      for (const e of logOf([...ended, fact])) if (e.seq > after) yield e.seq === 3 ? ({ unknownType: 'Future', seq: 3, at: e.at } as unknown as EngineEvent) : e;
      return Promise.resolve(ok(null));
    };
    const u = new RunsSource(h.gw);
    let drawn3 = 0;
    await u.followTo('run-3', 4, () => drawn3++);
    expect(u.foldOf('run-3')?.seq).toBe(4);
    // the run's start, its first step and the commit are drawn; the newer line is not
    expect(drawn3).toBe(3);
  });

  it('a long run opens whole the first time, even from an engine whose last named only its page', async () => {
    const bodies: EngineEventBody[] = [started(plan, { request: 'Add CSV export' }), { type: 'InstanceReady', inst: 'main:design', attempt: 1 }];
    for (let i = 0; i < 1100; i++) bodies.push(i % 2 ? { type: 'Resumed' } : { type: 'Stopped' });
    bodies.push({ type: 'RunEnded', result: 'success', notice: 'Done.' });
    const all = logOf(bodies);
    const f = fakeGateway({ 'run-1': { mine: {}, events: all } }, 1000);
    // engine-api/1.3: `last` was the page's own last event
    f.gw.events = (_id, after) => {
      const page = all.filter((e) => e.seq > (after ?? 0)).slice(0, 1000);
      return Promise.resolve(ok({ events: page, last: page.at(-1)?.seq ?? after ?? 0 }));
    };
    const { run } = await new RunsSource(f.gw).get('run-1');
    expect(run.state).toBe('done');
    expect(run.endedAt).toBe(all.at(-1)?.at);
  });

  it('follows new events as they come, and a run that is not held is found first', async () => {
    const f = fakeGateway({ 'run-1': { mine: {}, events: log } });
    const seen: number[] = [];
    await new RunsSource(f.gw).follow('run-1', new AbortController().signal, (e) => seen.push(e.seq), () => undefined);
    expect(seen).toEqual([1, 2]);
  });

  it('an answer becomes the command its item takes; one it does not take is refused', async () => {
    const asked = { type: 'AskedPerson' as const, item: 'q1', inst: 'main:design', kind: 'question' as const, question: 'Which colour?', answers: ['reply'], commentOn: ['reply'], show: [] };
    const f = fakeGateway({ 'run-1': { mine: {}, events: logOf([...log.map(({ seq: _s, at: _a, ...b }) => b), asked]) } }, 1000);
    const s = new RunsSource(f.gw);
    const { run } = await s.get('run-1');
    const item = run.items.find((i) => !i.answered);
    expect(item?.kind).toBe('question');
    await s.answer('run-1', item?.id ?? '', 'reply', 'Blue.');
    expect(f.commands[0]).toMatchObject({ type: 'answer', body: { item: item?.id } });
    await expect(s.answer('run-1', 'nope', 'reply')).rejects.toThrow(/no longer open/);
    await expect(new RunsSource(f.gw).answer('run-9', 'x', 'y')).rejects.toThrow(/not one of yours/);
  });

  it("taking run files off the branch sends the person's author with the halt's way on (ADR-0049 amendment 2)", async () => {
    const tracked = { branch: 'flowbench/run-1', commit: 'a'.repeat(40), paths: ['.work/engine/fb.sh'] };
    const halt = { type: 'Halted' as const, inst: 'main:design', kind: 'worker' as const, why: 'files', tracked };
    const f = fakeGateway({ 'run-1': { mine: {}, events: logOf([...log.map(({ seq: _s, at: _a, ...b }) => b), halt]) } }, 1000);
    const s = new RunsSource(f.gw);
    const { run } = await s.get('run-1');
    const item = run.items.find((i) => i.kind === 'halt' && !i.answered);
    const dana = { name: 'Dana Q', email: 'dana@example.com' };
    await s.answer('run-1', item?.id ?? '', 'untrack', undefined, dana);
    expect(f.commands[0]).toMatchObject({ type: 'resumeHalt', body: { halt: item?.id, action: 'untrack', author: dana } });
  });

  it('words go to the lane’s agent while it works, else to the first working; none working is refused', async () => {
    const turn = { type: 'EffectRequested' as const, id: 'e1', inst: 'main:design', input: { kind: 'turn' as const, inst: 'main:design', agent: 'a-design', step: 'design', fresh: true, prompt: 'Do design.', outputs: ['.work/runs/r1/design.md'] } };
    const working = logOf([...log.map(({ seq: _s, at: _a, ...b }) => b), turn, { type: 'EffectStarted', id: 'e1' }]);
    const f = fakeGateway({ 'run-1': { mine: {}, events: working } }, 1000);
    const s = new RunsSource(f.gw);
    const { run } = await s.get('run-1');
    await s.message('run-1', 'Keep the API.', run.lanes[0]?.id);
    await s.message('run-1', 'And the tests.');
    expect(f.commands.map((c) => c.body)).toEqual([
      { inst: 'main:design', text: 'Keep the API.' },
      { inst: 'main:design', text: 'And the tests.' },
    ]);
    const idle = new RunsSource(fakeGateway({ 'run-1': { mine: {}, events: log } }).gw);
    await expect(idle.message('run-1', 'hi')).rejects.toThrow(/No agent is working/);
  });

  it('Restart of an imported run takes the version its start names, and refuses one that names none', async () => {
    const { version: _v, ...bare } = started(plan) as EngineEventBody & { version?: number };
    const f = fakeGateway({ 'run-1': { mine: { version: undefined }, events: logOf([{ ...started(plan), version: 5 } as EngineEventBody]) }, 'run-2': { mine: { version: undefined }, events: logOf([bare]) } });
    const s = new RunsSource(f.gw);
    await s.restart('run-1');
    expect(f.starts[0]).toMatchObject({ version: 5, workflow: 'main' });
    await expect(s.restart('run-2')).rejects.toThrow(/names no saved version/);
  });

  it('an imported run is read once, whole, from its own lines: listed (also with no project), shown, never followed or changed', async () => {
    const start = { type: 'RunImported', contract: IMPORT_CONTRACT, runId: 'old-1', from: { kind: 'studio', rid: 'a-r1', runId: 'r1', folder: '/repos/notes' }, repo: 'notes', workflow: 'Mini', workflowId: 'main', command: '/mini', startedAt: '2026-01-05T10:00:00Z', end: 'done', result: 'success', steps: [], items: [], lines: 0, lost: [], plan: { compiled: false, why: 'gone' } };
    const lines = [{ ...start, seq: 1, at: AT }] as unknown as EngineEvent[];
    const f = fakeGateway({ 'old-1': { mine: { imported: true, project: undefined, version: undefined }, events: lines }, 'run-1': { mine: {}, events: log } });
    const s = new RunsSource(f.gw);
    const all = await s.list('p1');
    expect(all.map((r) => [r.runId, r.state]).sort()).toEqual([['old-1', 'done'], ['r1', 'running']]);
    expect((await s.get('old-1')).run).toMatchObject({ runId: 'old-1', imported: { from: 'studio', plan: 'gone' } });
    expect(s.now('old-1')).toMatchObject({ summary: { runId: 'old-1' }, run: { runId: 'old-1' } });
    await s.follow('old-1', new AbortController().signal, () => undefined, () => undefined);
    await expect(s.restart('old-1')).rejects.toThrow(READ_ONLY);
    await expect(s.answer('old-1', 'x', 'y')).rejects.toThrow(READ_ONLY);
    expect(f.pages).toEqual([0]);
  });

  it('a run that has not started cannot start again', async () => {
    const s = new RunsSource(fakeGateway({ 'run-1': { mine: {}, events: [] } }).gw);
    await expect(s.restart('run-1')).rejects.toThrow(/has not started/);
  });

  it('a review reads the whole log again from the start, page by page, and leaves the page’s fold as it was', async () => {
    const whole = logOf([started(plan), { type: 'InstanceDone', inst: 'main:start' }, { type: 'InstanceReady', inst: 'main:design', attempt: 1 }, { type: 'InstanceDone', inst: 'main:design' }, { type: 'InstanceDone', inst: 'main:end' }, { type: 'ScopeEnded', scope: 'main', result: 'success' }, { type: 'RunEnded', result: 'success', notice: 'Done.' }]);
    const f = fakeGateway({ 'run-1': { mine: {}, events: whole } });
    const s = new RunsSource(f.gw);
    await s.get('run-1');
    const held = s.foldOf('run-1')?.seq;
    f.pages.length = 0;
    const r = await s.review('run-1');
    expect(f.pages).toEqual([0, 2, 4, 6]);
    expect(r).toMatchObject({ runId: 'r1', workflow: 'Feature', end: 'done' });
    expect(r.checks.every((c) => c.ok)).toBe(true);
    expect(r.steps.map((x) => [x.id, x.state, x.runs])).toEqual([
      ['design', 'done', 1],
      ['end', 'done', 1],
    ]);
    expect(s.foldOf('run-1')?.seq).toBe(held);
  });

  it('an imported run has no engine log to review; a run not yours is said so', async () => {
    const s = new RunsSource(fakeGateway({ 'run-old': { mine: { imported: true }, events: [] } }).gw);
    await expect(s.review('run-old')).rejects.toMatchObject({ code: 'refused' });
    await expect(s.review('run-9')).rejects.toThrow(/not one of yours/);
  });

  it('waits longer after each dropped link, up to a minute', () => {
    expect([1, 2, 3, 7, 30].map(backoffMs)).toEqual([2000, 4000, 8000, 60000, 60000]);
    vi.useFakeTimers();
    let done = false;
    void backoff(1).then(() => (done = true));
    vi.advanceTimersByTime(1999);
    expect(done).toBe(false);
    vi.useRealTimers();
  });
});
