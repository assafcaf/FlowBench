/** Continuing a run through the Gateway (src/start.ts): START4 and RUNS1–3, against a Gateway faked as a fetch. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { engineRuns, engineStart } from '../src/start.js';
import { sessionKeeper } from '../src/door.js';

const AT = '2026-12-02T10:00:00.000Z';
const C = 'c'.repeat(40);
const TMP = mkdtempSync(join(tmpdir(), 'fb-cont-'));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});

const PLAN = { format: 'flowbench.runplan/v1', entries: [], workflows: { main: { id: 'main', name: 'Main', isRoot: true, stages: [['start']], steps: { start: { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger' } } } } };
const started = (runId: string, continues?: string): Record<string, unknown> => ({
  seq: 1,
  at: AT,
  type: 'RunStarted',
  contract: 'engine/1.0',
  runId,
  plan: PLAN,
  project: 'p1',
  versionHash: 'h',
  version: 3,
  harness: `sha256:${'0'.repeat(64)}`,
  place: { repo: runId === 'r0' ? 'elsewhere' : 'shop', base: C, branch: `flowbench/${runId}` },
  bindings: [],
  workflow: 'main',
  inputs: {},
  params: {},
  secrets: {},
  ...(continues !== undefined ? { continues: { run: continues, commit: C, carry: ['main:start'] } } : {}),
});
const mine = (runId: string, createdAt: string) => ({ runId, project: 'p1', version: 3, createdAt, engine: null });
const RUNS = { r3: mine('r3', '2026-12-02T12:00:00.000Z'), r2: mine('r2', '2026-12-02T11:00:00.000Z'), r1: mine('r1', '2026-12-02T10:00:00.000Z'), r0: mine('r0', '2026-12-02T09:00:00.000Z') };

/** A Gateway as a fetch: r1 (two events, read one per page), r2 (newer, continues r1), r0 (older, another repository), one version. */
function gateway(o: { forgetOnce?: boolean; contract?: string } = {}) {
  const calls: Array<{ what: string; body: unknown }> = [];
  let signIns = 0;
  let forget = o.forgetOnce === true;
  const log: Record<string, unknown[]> = { r1: [started('r1'), { seq: 2, at: AT, type: 'Stopped' }], r2: [started('r2', 'r1')], r0: [started('r0')], r3: [] };
  const fetch = (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url);
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ what: `${init.method ?? 'GET'} ${u.pathname}`, body });
    const json = (v: unknown, status = 200) => Promise.resolve(Response.json(v, { status }));
    if (u.pathname === '/v1/sign-in') return json({ session: `s${String(++signIns)}`, person: 'ana', expiresAt: AT });
    if (forget) {
      forget = false;
      return json({ code: 'refused', message: 'Sign in again: no such session.', retryable: false }, 401);
    }
    const ev = /^\/v1\/runs\/(\w+)\/events$/.exec(u.pathname)?.[1];
    if (ev !== undefined) {
      const all = log[ev] ?? [];
      const after = Number(u.searchParams.get('after'));
      return json({ runId: ev, events: all.slice(after, after + 1), last: all.length });
    }
    const one = /^\/v1\/runs\/(\w+)$/.exec(u.pathname)?.[1];
    if (one !== undefined && one in RUNS) return json(RUNS[one as keyof typeof RUNS]);
    if (u.pathname === '/v1/runs' && init.method === 'POST') return json({ runId: 'run-9', seq: 1 });
    if (u.pathname === '/v1/runs') return json({ runs: [RUNS.r3, RUNS.r2, RUNS.r1, RUNS.r0] });
    if (u.pathname === '/v1/engine/readiness') return json({ harnesses: [], secrets: [{ name: 'JIRA_TOKEN', present: false }], programs: [], servers: [], checkedAt: '2026-12-06T10:00:00.000Z' });
    if (u.pathname === '/v1/registry') {
      const doc = { format: 'flowbench.workflow/v1', harness: { name: 'h' }, library: {}, workflows: [], root: 'main' };
      return json({ project: 'p1', version: 2, hash: `sha256:${'1'.repeat(64)}`, note: '', publishedAt: AT, by: 'ana', runnable: true, compiler: 'c', doc, problems: [] });
    }
    return json({ code: 'not_found', message: 'No such run.', retryable: false }, 404);
  };
  const keeper = sessionKeeper({ gateway: 'http://gw', token: () => Promise.resolve('t'), fetch });
  return { fetch, keeper, calls };
}

describe('continuing a run (START4)', () => {
  it('starts from the run it continues: its branch head is the base, and it names what it carries (ADR-0048)', async () => {
    const dir = join(TMP, 'cont');
    execFileSync('git', ['init', '-q', '-b', 'main', dir]);
    writeFileSync(join(dir, 'a.txt'), 'a\n');
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one'], { cwd: dir });
    const g = gateway();
    const start = engineStart({ gateway: 'http://gw', keeper: g.keeper, repos: { cont: dir }, random: () => 'f'.repeat(12), key: () => 'k9', fetch: g.fetch });
    expect(await start({ dir, project: 'p1', version: 3, inputs: {}, params: {}, bindings: [], continues: { run: 'r1', commit: C, carry: ['main:start'] } })).toBe('run-9');
    expect(g.calls.find((c) => c.what === 'POST /v1/runs')?.body).toEqual({
      project: 'p1',
      version: 3,
      // ADR-0059: a continued run starts from a commit, not a branch, whatever is checked out
      place: { repo: 'cont', base: C, branch: `flowbench/run-${'f'.repeat(12)}` },
      inputs: {},
      params: {},
      bindings: [],
      continues: { run: 'r1', commit: C, carry: ['main:start'] },
    });
  });
});

describe('what continuing reads (engineRuns)', () => {
  it('RUNS1–2: a run with its whole log, page by page, its folder here, and the newer run that continues it', async () => {
    const g = gateway();
    const runs = engineRuns({ gateway: 'http://gw', keeper: g.keeper, repos: { shop: '/r/shop' }, fetch: g.fetch });
    const f = await runs.run('r1');
    expect(f.events.map((e) => e.type)).toEqual(['RunStarted', 'Stopped']);
    expect(f.dir).toBe('/r/shop');
    expect(f.continuedAs).toBe('r2');
    expect(g.calls.filter((c) => c.what === 'GET /v1/runs/r1/events')).toHaveLength(2);
    // an older run cannot continue a newer one: it is not read
    expect(g.calls.some((c) => c.what === 'GET /v1/runs/r0/events')).toBe(false);
    expect((await runs.run('r2')).continuedAs).toBeUndefined();
  });

  it('RUNS1: a repository this server does not know has no folder; a refusal is thrown in its words', async () => {
    const g = gateway();
    const runs = engineRuns({ gateway: 'http://gw', keeper: g.keeper, repos: {}, fetch: g.fetch });
    expect((await runs.run('r1')).dir).toBeUndefined();
    await expect(runs.run('nope')).rejects.toThrow('No such run.');
    // a run not started yet has no log, so no repository
    expect(await runs.run('r3')).toMatchObject({ events: [] });
    expect((await runs.run('r3')).dir).toBeUndefined();
  });

  it('RUNS3: a version’s document, signing in again once when the session was forgotten', async () => {
    const g = gateway({ forgetOnce: true });
    const runs = engineRuns({ gateway: 'http://gw', keeper: g.keeper, repos: {}, fetch: g.fetch });
    expect(await runs.version('p1', 2)).toMatchObject({ root: 'main' });
    expect(g.calls.filter((c) => c.what === 'POST /v1/sign-in')).toHaveLength(2);
    expect(g.calls.find((c) => c.what === 'POST /v1/registry')?.body).toEqual({ type: 'version.get', v: 1, body: { project: 'p1', version: 2 } });
  });

  it('RUNS4: the machine\'s readiness, as the engine says through the Gateway (ADR-0046)', async () => {
    const g = gateway();
    const runs = engineRuns({ gateway: 'http://gw', keeper: g.keeper, repos: {}, fetch: g.fetch });
    expect(await runs.readiness({ secrets: ['JIRA_TOKEN'], programs: [], fresh: false })).toMatchObject({ secrets: [{ name: 'JIRA_TOKEN', present: false }] });
    expect(g.calls.find((c) => c.what === 'POST /v1/engine/readiness')?.body).toEqual({ secrets: ['JIRA_TOKEN'], programs: [], fresh: false });
  });
});
