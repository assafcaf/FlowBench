import { ENGINE_API_CONTRACT, ENGINE_API_LIMITS, ENGINE_CONTRACT, checkEvent, type EngineEvent } from '@flowbench/contracts';
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TOKEN, agent, clone, command, engine, settled, startBody } from './support.js';

const types = (events: unknown): string[] =>
  (events as unknown[]).map((l) => {
    const e = checkEvent(l);
    if (!e.ok) throw new Error(e.error.message);
    return e.value.type;
  });

describe('the engine over HTTP', () => {
  it('starts a run, runs it to its end in its own folder, and serves its events and its summary', async () => {
    const e = await engine();
    try {
      const r = await e.send(command('start', 'run1', startBody(e.clone.base)));
      expect(r).toEqual({ status: 200, body: { runId: 'run1', seq: expect.any(Number) as number } });
      await settled(e, 'run1');
      const page = await e.get('/v1/runs/run1/events');
      expect(page.status).toBe(200);
      const evs = (page.body as { events: EngineEvent[] }).events;
      expect(types(evs)[0]).toBe('RunStarted');
      expect(types(evs).at(-1)).toBe('RunEnded');
      expect((page.body as { last: number }).last).toBe(evs.at(-1)?.seq);
      const list = await e.get('/v1/runs');
      expect(list.body).toEqual({ runs: [{ runId: 'run1', status: 'ended', seq: evs.length, workflow: 'main', project: 'p1', startedAt: evs[0]?.at }] });
      // a page after the end is empty, and its last is where the client already is
      expect((await e.get(`/v1/runs/run1/events?after=${String(evs.length)}`)).body).toEqual({ runId: 'run1', events: [], last: evs.length });
      // a page shorter than the log names the log's last seq (1.4), so a reader knows to read on
      const first = (await e.get('/v1/runs/run1/events?limit=2')).body as { events: EngineEvent[]; last: number };
      expect(first.events.map((x) => x.seq)).toEqual([1, 2]);
      expect(first.last).toBe(evs.length);
    } finally {
      await e.close();
    }
  });

  it('refuses a start whose plan runs agents on a harness it has no agent for, naming it (ADR-0043)', async () => {
    const c = clone();
    const plain = await engine({ clone: c });
    try {
      const r = await plain.send(command('start', 'r1', startBody(c.base, [{ ...agent('write'), harness: 'pi' }])));
      expect(r.body).toMatchObject({ code: 'refused', message: 'This run\'s workflow runs agents on "pi", and this engine runs none for it (it runs "claude"). Add it to FLOWBENCH_ENGINE_AGENTS, then start the run again.' });
      const two = await plain.send(command('start', 'r3', startBody(c.base, [{ ...agent('write'), harness: 'pi' }, { ...agent('polish'), harness: 'codex' }])));
      expect(two.body).toMatchObject({ code: 'refused', message: 'This run\'s workflow runs agents on "pi", "codex", and this engine runs none for them (it runs "claude"). Add them to FLOWBENCH_ENGINE_AGENTS, then start the run again.' });
    } finally {
      await plain.close();
    }
    const both = await engine({ clone: c, cfg: { agents: { pi: { command: 'pi-acp', args: [], env: {} } } } });
    try {
      expect((await both.send(command('start', 'r2', startBody(c.base, [{ ...agent('write'), harness: 'pi' }])))).status).toBe(200);
      await settled(both, 'r2');
    } finally {
      await both.close();
    }
  });

  it('says whether each harness\'s agent is signed in, asked in an empty folder of its own (engine-api/1.6)', async () => {
    const asked: string[] = [];
    const e = await engine({
      cfg: { agents: { codex: { command: 'codex-acp', args: [], env: {} } } },
      signIn: (cwd) => {
        asked.push(cwd);
        return Promise.resolve([
          { harness: 'claude', state: 'signed-out' },
          { harness: 'codex', state: 'unknown' },
        ]);
      },
    });
    try {
      expect(await e.get('/v1/agent')).toEqual({ status: 200, body: { target: 'claude', harnesses: ['claude', 'codex'], signIn: [{ harness: 'claude', state: 'signed-out' }, { harness: 'codex', state: 'unknown' }] } });
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatch(/[\\/]sign-in$/u);
      expect(existsSync(asked[0] ?? '')).toBe(true);
    } finally {
      await e.close();
    }
  });

  it('refuses a start that binds a tool server it has no definition for, or whose ${NAME} it has no value for, before any step runs (ADR-0037)', async () => {
    const c = clone();
    const needs = [{ ...agent('write'), needs: [{ capability: 'tracker', optional: false }] }];
    const bound = (servers: string[]) => startBody(c.base, needs, { bindings: [{ capability: 'tracker', servers }] });
    const servers = { 'jira-mcp': { type: 'http' as const, url: 'https://jira.example/mcp', headers: { Authorization: 'Bearer ${JIRA_TOKEN}' } }, 'gh-mcp': { type: 'stdio' as const, command: 'gh-mcp', args: [], env: { GH_TOKEN: '${GH_TOKEN}', GH_HOST: '${GH_HOST}' } } };
    const e = await engine({ clone: c, cfg: { servers }, env: { GH_TOKEN: 'set', GH_HOST: '' } });
    try {
      const none = await e.send(command('start', 'r1', bound(['linear-mcp'])));
      expect(none.body).toMatchObject({ code: 'refused', message: 'The tracker this run binds is the tool server "linear-mcp", and this engine has none by that name. Add it to FLOWBENCH_ENGINE_SERVERS. Then start the run again.' });
      const unset = await e.send(command('start', 'r2', bound(['jira-mcp'])));
      expect(unset.body).toMatchObject({ code: 'refused', message: 'The tool server "jira-mcp" (the run\'s tracker) needs JIRA_TOKEN, and the engine\'s environment has none. Set it where the engine starts (in Docker: FLOWBENCH_TOOLS_ENV). Then start the run again.' });
      // an empty value is no value: the server would start without its host
      const empty = await e.send(command('start', 'r3', bound(['gh-mcp'])));
      expect(empty.body).toMatchObject({ code: 'refused', message: expect.stringContaining('"gh-mcp" (the run\'s tracker) needs GH_HOST,') as unknown });
      expect((await e.get('/v1/runs')).body).toEqual({ runs: [] });
    } finally {
      await e.close();
    }
    const ok = await engine({ clone: c, cfg: { servers }, env: { GH_TOKEN: 'set', GH_HOST: 'github.com' } });
    try {
      expect((await ok.send(command('start', 'r4', bound(['gh-mcp'])))).status).toBe(200);
      await settled(ok, 'r4');
    } finally {
      await ok.close();
    }
  });

  it('says which harness its agent reads, and every harness it runs an agent for, from its configuration (ES28)', async () => {
    const claude = await engine({ cfg: { agents: { codex: { command: 'codex-acp', args: [], env: {} }, pi: { command: 'pi-acp', args: [], env: {} } } } });
    try {
      expect(await claude.get('/v1/agent')).toEqual({ status: 200, body: { target: 'claude', harnesses: ['claude', 'codex', 'pi'] } });
    } finally {
      await claude.close();
    }
    const codex = await engine({ cfg: { agent: { command: 'codex-acp', args: [], env: {}, target: 'codex' } } });
    try {
      expect(await codex.get('/v1/agent')).toEqual({ status: 200, body: { target: 'codex', harnesses: ['codex'] } });
      expect((await fetch(`${codex.url}/v1/agent`)).status).toBe(401);
    } finally {
      await codex.close();
    }
  });

  it('answers the probes without a token, and names a failing readiness check', async () => {
    const e = await engine({ ready: { name: 'runner', ok: false, reason: 'No agent is installed.' } });
    try {
      expect(await fetch(`${e.url}/livez`).then((r) => r.status)).toBe(200);
      const r = await fetch(`${e.url}/readyz`);
      expect(r.status).toBe(503);
      // ADR-0055: every answer names the contract it is in
      expect(r.headers.get('flowbench-contract')).toBe(ENGINE_API_CONTRACT);
      expect(await r.json()).toEqual({ service: 'engine', version: '0.1.0', ready: false, checks: [{ name: 'store', ok: true }, { name: 'runs', ok: true }, { name: 'runner', ok: false, reason: 'No agent is installed.' }], contracts: [ENGINE_API_CONTRACT, ENGINE_CONTRACT] });
    } finally {
      await e.close();
    }
    const ok = await engine();
    try {
      expect(await fetch(`${ok.url}/readyz`).then((r) => r.status)).toBe(200);
    } finally {
      await ok.close();
    }
  });

  it('refuses a wrong token, a missing or foreign contract, and says hello only to its own major', async () => {
    const e = await engine();
    try {
      expect((await e.get('/v1/runs', { authorization: 'Bearer nope' })).status).toBe(401);
      expect((await e.get('/v1/runs', { authorization: TOKEN })).status).toBe(401);
      const none = await fetch(`${e.url}/v1/runs`, { headers: { authorization: `Bearer ${TOKEN}` } });
      expect(none.status).toBe(400);
      expect(await none.json()).toMatchObject({ code: 'incompatible' });
      expect(await e.get('/v1/runs', { 'flowbench-contract': 'engine-api/2.0' })).toMatchObject({ status: 400, body: { code: 'incompatible' } });
      const hi = (body: unknown) => fetch(`${e.url}/v1/hello`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': ENGINE_API_CONTRACT }, body: JSON.stringify(body) });
      expect(await (await hi({ service: 'engine-api', contract: 'engine-api/1.0', client: 'gateway' })).json()).toEqual({ ok: true, contract: ENGINE_API_CONTRACT, capabilities: [] });
      const far = await hi({ service: 'engine-api', contract: 'engine-api/2.0', client: 'gateway' });
      expect(far.status).toBe(400);
      expect(await far.json()).toMatchObject({ ok: false, supported: [ENGINE_API_CONTRACT] });
      expect((await hi({ service: 'engine-api' })).status).toBe(400);
      expect((await fetch(`${e.url}/v1/hello`, { headers: { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': ENGINE_API_CONTRACT } })).status).toBe(405);
    } finally {
      await e.close();
    }
  });

  it('proves every command at the door: shape, key, body, size, JSON', async () => {
    const e = await engine();
    try {
      const noKey = { ...command('stop', 'run1', {}), idempotencyKey: undefined };
      expect(await e.send(noKey as never)).toMatchObject({ status: 400, body: { code: 'invalid' } });
      expect(await e.send({ ...command('stop', 'run1', {}), type: 'explode' } as never)).toMatchObject({ status: 400, body: { code: 'invalid', message: expect.stringContaining('a command type is one of') as string } });
      expect(await e.send(command('answer', 'run1', { item: 1 }))).toMatchObject({ status: 400, body: { code: 'invalid' } });
      expect(await e.send(command('start', 'run1', 'nope'))).toMatchObject({ status: 400, body: { code: 'invalid', message: 'A start command body is an object.' } });
      expect(await e.send(command('start', 'run1', { ...startBody(e.clone.base), runId: 'other' }))).toMatchObject({ status: 400, body: { message: 'The body names run other, the command run run1.' } });
      expect(await e.send(command('start', 'bad id', {}))).toMatchObject({ status: 400 });
      // ADR-0055: a command is read strictly: a field the engine does not know (a misspelt one) is refused, never dropped
      expect(await e.send({ ...command('stop', 'run1', {}), idempotencyKeys: 'k' } as never)).toMatchObject({ status: 400, body: { code: 'invalid', message: expect.stringContaining('idempotencyKeys') as string } });
      expect(await e.send(command('retry', 'run1', { inst: 'main:x', insts: 'main:y' }))).toMatchObject({ status: 400, body: { code: 'invalid', message: expect.stringContaining('insts') as string } });
      const big = await fetch(`${e.url}/v1/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': ENGINE_API_CONTRACT }, body: 'x'.repeat(ENGINE_API_LIMITS.bodyBytes + 1) });
      expect(big.status).toBe(413);
      const bad = await fetch(`${e.url}/v1/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': ENGINE_API_CONTRACT }, body: '{nope' });
      expect(await bad.json()).toMatchObject({ code: 'invalid', message: 'The body is not JSON.' });
      expect((await e.get('/v1/commands')).status).toBe(405);
    } finally {
      await e.close();
    }
  });

  it('maps each error code to its status, and a start for a repository it lacks is refused', async () => {
    const e = await engine();
    try {
      expect(await e.send(command('stop', 'nobody', {}))).toMatchObject({ status: 409, body: { code: 'conflict' } });
      expect(await e.send(command('start', 'r2', { ...startBody(e.clone.base), place: { repo: 'other', base: e.clone.base, branch: 'b' } }))).toMatchObject({ status: 422, body: { code: 'refused' } });
      await e.send(command('start', 'r3', startBody(e.clone.base)));
      await settled(e, 'r3');
      expect(await e.send(command('retry', 'r3', { inst: 'main:nope' }))).toMatchObject({ status: 409, body: { code: 'conflict' } });
      expect((await e.get('/v1/nothing')).status).toBe(404);
      expect((await e.get('/v1/runs/r3/stream', { 'last-event-id': 'x' })).status).toBe(400);
    } finally {
      await e.close();
    }
  });

  it('gives a run up for the person who asks, saying why (Abandon)', async () => {
    let started: () => void = () => undefined;
    const working = new Promise<void>((r) => (started = r));
    const e = await engine({
      runner: (c) => {
        started();
        return new Promise((_, reject) => {
          c.ctx.signal.addEventListener('abort', () => {
            reject(new Error('Stopped.'));
          });
        });
      },
    });
    try {
      await e.send(command('start', 'run1', startBody(e.clone.base)));
      await working;
      expect((await e.send(command('abandon', 'run1', { why: 'Wrong ticket.' }))).status).toBe(200);
      await settled(e, 'run1');
      const evs = (await e.get('/v1/runs/run1/events')).body as { events: Array<{ type: string; result?: string; by?: string; why?: string }> };
      expect(evs.events.at(-1)).toMatchObject({ type: 'RunEnded', result: 'abandoned', by: 'assaf', why: 'Wrong ticket.' });
      expect(await e.send(command('abandon', 'run1', {}))).toMatchObject({ status: 400, body: { code: 'invalid' } });
    } finally {
      await e.close();
    }
  });

  it('looks up the runs it is asked about, leaving out a run with no log (the Gateway\'s view of a person\'s runs)', async () => {
    const e = await engine();
    try {
      await e.send(command('start', 'run1', startBody(e.clone.base)));
      await settled(e, 'run1');
      const post = (body: unknown) => fetch(`${e.url}/v1/runs/lookup`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': ENGINE_API_CONTRACT }, body: JSON.stringify(body) });
      const r = await post({ runs: ['nobody', 'run1'] });
      expect(await r.json()).toMatchObject({ runs: [{ runId: 'run1', status: 'ended', project: 'p1' }] });
      expect((await post({ runs: [] })).status).toBe(400);
      expect((await e.get('/v1/runs/lookup')).status).toBe(405);
      const bad = await fetch(`${e.url}/v1/runs/lookup`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': ENGINE_API_CONTRACT }, body: '{' });
      expect(bad.status).toBe(400);
    } finally {
      await e.close();
    }
  });

  it('bounds every page: a limit over the bound is refused, never clamped (ES9), and pages go on with next', async () => {
    const e = await engine();
    try {
      expect((await e.get(`/v1/runs?limit=${String(ENGINE_API_LIMITS.page + 1)}`)).status).toBe(400);
      expect((await e.get('/v1/runs/r1/events?limit=0')).status).toBe(400);
      for (const id of ['a1', 'a2', 'a3']) {
        await e.send(command('start', id, startBody(e.clone.base, undefined, { place: { repo: 'demo', base: e.clone.base, branch: `b-${id}` } })));
        await settled(e, id);
      }
      const first = await e.get('/v1/runs?limit=2');
      expect((first.body as { runs: Array<{ runId: string }>; next: string }).runs.map((r) => r.runId)).toEqual(['a1', 'a2']);
      expect((first.body as { next: string }).next).toBe('a2');
      const second = await e.get('/v1/runs?limit=2&after=a2');
      expect(second.body).toMatchObject({ runs: [{ runId: 'a3' }] });
      expect((second.body as { next?: string }).next).toBeUndefined();
    } finally {
      await e.close();
    }
  });
});
