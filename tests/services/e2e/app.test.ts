/**
 * The app as a whole, end to end, the way a person and their tools meet it: every call goes through
 * the gateway (services doc: "Clients talk only to the gateway"), the engine runs in its own
 * process, agents are the mock ACP agent (no model, no cost), and a real git repository holds the
 * work. Commands use the engine contract (`engine.<command>` with the bodies of
 * packages/contracts EngineCommands); events are read from the run's stream with `since`.
 *
 * Switches on when @flowbench/gateway exports `startApp` (sut.ts).
 */
import { checkEvent } from '@flowbench/contracts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mockLaunch, mockScript, openOf, type LogEvent, type MockScript } from '@flowbench/testkit';
import { missing, needed, startApp, type AppHandle, type ServiceClient } from '../sut.js';
import { holds, paramsOf, scenario, type Compiled } from '../support/plans.js';
import { makeRepo, type Repo } from '../support/repo.js';
import { first, nth } from '../support/harness.js';

const SECRET = 'sk-test-FB-SENTINEL-7f3a9c';
const live: Array<{ app: AppHandle; repo: Repo; dir: string }> = [];
afterEach(async () => {
  for (const x of live.splice(0)) {
    await x.app.stop().catch(() => undefined);
    x.repo.dispose();
    rmSync(x.dir, { recursive: true, force: true });
  }
});

async function boot(s: MockScript = {}, o: { dirName?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), o.dirName ?? 'fb-e2e-'));
  const repo = makeRepo();
  const m = mockScript(s);
  const launch = mockLaunch(m.path);
  const app = await needed(startApp, '@flowbench/gateway startApp')({ dataDir: dir, env: { FLOWBENCH_DATA_DIR: dir }, repo: repo.root, agent: { ...launch, env: { ...launch.env, ANTHROPIC_API_KEY: SECRET } } });
  live.push({ app, repo, dir });
  const web = await app.client({ client: 'web', person: 'tester' });
  const hi = await web.hello({ service: 'engine', contract: 'engine/1', client: 'web', capabilities: [] });
  expect(hi.ok, 'the gateway welcomes engine/1').toBe(true);
  return { app, repo, dir, web, mock: m };
}

let keys = 0;
const key = () => `k-${process.pid}-${++keys}`;
async function cmd(c: ServiceClient, type: string, body: unknown, idempotencyKey = key()) {
  return c.call({ type: `engine.${type}`, body, idempotencyKey, by: { client: 'test', person: 'tester' } });
}
async function start(c: ServiceClient, x: Compiled, runId: string) {
  const r = await cmd(c, 'start', { runId, plan: x.plan, versionHash: `hash-${x.name}`, version: 1, workflow: x.workflow, inputs: { request: 'Write the note.' }, params: paramsOf(x.plan) });
  expect(r.ok, JSON.stringify(r)).toBe(true);
}

/**
 * Read the run's events through the gateway, answering what is asked, until it ends or `until`
 * holds. Each read waits on the gateway for new events (a long poll), so nothing here sleeps; a run
 * that never ends fails by the test's own timeout. Every line is proven against engine/1 first.
 */
/** Events read back through the gateway, each proven against engine/1. */
async function proven(c: ServiceClient, stream: string, since: number, o: { wait?: boolean } = {}): Promise<LogEvent[]> {
  return (await c.events(stream, since, o)).map((raw) => {
    const e = checkEvent(raw);
    if (!e.ok) throw new Error(`the gateway served an event outside engine/1: ${e.error.message}`);
    return e.value;
  });
}

async function follow(c: ServiceClient, runId: string, o: { answer?: boolean; until?: (ev: LogEvent[]) => boolean } = {}): Promise<LogEvent[]> {
  const evs: LogEvent[] = [];
  const answered = new Set<string>();
  for (;;) {
    evs.push(...(await proven(c, runId, evs.length, { wait: true })));
    if (o.until?.(evs) === true || openOf(evs).ended !== undefined) return evs;
    if (o.answer !== false)
      for (const q of openOf(evs).items)
        if (!answered.has(q.item)) {
          answered.add(q.item);
          await cmd(c, 'answer', { item: q.item, answer: q.kind === 'gate' ? (q.answers.includes('approve') ? 'approve' : nth(q.answers, 0, 'one')) : 'Yes, go on.' });
        }
  }
}

describe.skipIf(!startApp)(`the app end to end${startApp ? '' : ` (${missing('@flowbench/gateway startApp')})`}`, () => {
  it('a run goes from start to end through the gateway alone, and its log keeps every guarantee', async () => {
    const { web } = await boot();
    const x = scenario('mini');
    await start(web, x, 'e2e-1');
    const evs = await follow(web, 'e2e-1');
    expect(openOf(evs).ended).toBe('success');
    holds(x, evs);
  });

  it('events since seq n are exactly the events after n, gap-free, for any client', async () => {
    const { web, app } = await boot();
    const x = scenario('mini');
    await start(web, x, 'e2e-2');
    const all = await follow(web, 'e2e-2');
    const cli = await app.client({ client: 'cli' });
    await cli.hello({ service: 'engine', contract: 'engine/1', client: 'cli', capabilities: [] });
    for (const n of [0, 1, Math.floor(all.length / 2), all.length - 1, all.length]) {
      const tail = await proven(cli, 'e2e-2', n);
      expect(tail.map((e) => e.seq)).toEqual(all.slice(n).map((e) => e.seq));
    }
  });

  it('the same command sent twice with one idempotency key is done once (a double-click on Approve)', async () => {
    const { web } = await boot();
    const x = scenario('mini');
    await start(web, x, 'e2e-3');
    const evs = await follow(web, 'e2e-3', { answer: false, until: (e) => openOf(e).items.length > 0 });
    const q = first(openOf(evs).items, 'an open question');
    expect(q, 'the run asks the person something').toBeDefined();
    const k = key();
    const body = { item: q.item, answer: q.kind === 'gate' ? 'approve' : 'Yes.' };
    const [a, b] = await Promise.all([cmd(web, 'answer', body, k), cmd(web, 'answer', body, k)]);
    expect(a.ok && b.ok, 'both callers hear it was done').toBe(true);
    const after = await follow(web, 'e2e-3');
    expect(after.filter((e) => e.type === 'Answered' && e.item === q.item)).toHaveLength(1);
  });

  it('S04: two people answer the same question at once from two clients: one answer counts, the other hears conflict', async () => {
    const { web, app } = await boot();
    const x = scenario('mini');
    await start(web, x, 'e2e-4');
    const evs = await follow(web, 'e2e-4', { answer: false, until: (e) => openOf(e).items.length > 0 });
    const q = first(openOf(evs).items, 'an open question');
    const cli = await app.client({ client: 'cli', person: 'other' });
    await cli.hello({ service: 'engine', contract: 'engine/1', client: 'cli', capabilities: [] });
    const answer = q.kind === 'gate' ? 'approve' : 'Yes.';
    const rs = await Promise.all([cmd(web, 'answer', { item: q.item, answer }), cmd(cli, 'answer', { item: q.item, answer })]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    const lost = rs.find((r) => !r.ok) as { ok: false; error: { code: string } };
    expect(lost.error.code).toBe('conflict');
    const all = await follow(web, 'e2e-4');
    expect(all.filter((e) => e.type === 'Answered' && e.item === q.item)).toHaveLength(1);
  });

  it('the engine restarting mid-run (a crash or an update) loses nothing, and the run goes on to its end', async () => {
    const { web, app } = await boot({ default: [{ delayMs: 400, write: 'outputs' }] });
    const x = scenario('mini');
    await start(web, x, 'e2e-5');
    await follow(web, 'e2e-5', { answer: false, until: (e) => e.some((v) => v.type === 'EffectRequested') });
    await app.restartEngine();
    const evs = await follow(web, 'e2e-5');
    expect(openOf(evs).ended).toBe('success');
    holds(x, evs);
  });

  it('the web server restarting (5175) never touches a working run; the client catches up with since', async () => {
    const { web, app } = await boot({ default: [{ delayMs: 400, write: 'outputs' }] });
    const x = scenario('mini');
    await start(web, x, 'e2e-6');
    const before = await follow(web, 'e2e-6', { answer: false, until: (e) => e.some((v) => v.type === 'EffectRequested') });
    await app.restartGateway();
    const again = await app.client({ client: 'web', person: 'tester' });
    await again.hello({ service: 'engine', contract: 'engine/1', client: 'web', capabilities: [] });
    const rest = await proven(again, 'e2e-6', before.length);
    expect(rest[0]?.seq ?? before.length + 1).toBe(before.length + 1);
    const evs = await follow(again, 'e2e-6');
    expect(openOf(evs).ended).toBe('success');
    holds(x, evs);
  });

  it('a secret given to the agent never enters the run log or an event', async () => {
    const { web } = await boot();
    const x = scenario('mini');
    await start(web, x, 'e2e-7');
    const evs = await follow(web, 'e2e-7');
    expect(JSON.stringify(evs)).not.toContain(SECRET);
  });

  it('a start that does not hold to the contract is refused as invalid and leaves no run behind', async () => {
    const { web } = await boot();
    const r = await cmd(web, 'start', { runId: 'e2e-8', versionHash: '', workflow: '' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('invalid');
    expect(await web.events('e2e-8', 0)).toEqual([]);
  });

  it('S32: a data folder and repository path with spaces and non-Latin letters work like any other', async () => {
    const { web } = await boot({}, { dirName: 'fb e2e – ünïcödé 日本 ' });
    const x = scenario('mini');
    await start(web, x, 'e2e-9');
    expect(openOf(await follow(web, 'e2e-9')).ended).toBe('success');
  });

  it('a command records who did it', async () => {
    const { web } = await boot();
    const x = scenario('mini');
    await start(web, x, 'e2e-10');
    const evs = await follow(web, 'e2e-10');
    for (const e of evs.filter((v) => v.type === 'Answered')) expect(e.by, JSON.stringify(e)).toBeTruthy();
  });
});
