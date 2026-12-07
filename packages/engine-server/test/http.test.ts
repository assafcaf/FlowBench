import { ENGINE_API_CONTRACT, ENGINE_API_LIMITS, ENGINE_CONTRACT, OAUTH_CALLBACK_PATH, checkEvent, type EngineEvent, type StartRunInput } from '@flowbench/contracts';
import type { TurnCall } from '@flowbench/engine-node';
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TOKEN, agent, clone, command, engine, infos, oauthProvider, placeOf, settled, sh, startBody, testTools, writingRunner } from './support.js';

const types = (events: unknown): string[] =>
  (events as unknown[]).map((l) => {
    const e = checkEvent(l);
    if (!e.ok) throw new Error(e.error.message);
    return e.value.type;
  });

describe('the engine over HTTP', () => {
  it('signs a remote tool server in: starts, takes the return once, refuses what it did not start, and forgets (ADR-0057, ES29e)', async () => {
    const e = await engine({ signInFetch: oauthProvider() });
    try {
      const def = { transport: 'http', url: 'https://mcp.tracker.example/mcp', headers: {} };
      const redirectUri = `http://127.0.0.1:5180/__flowbench/gateway${OAUTH_CALLBACK_PATH}`;
      const started = await e.post('/v1/oauth/start', { server: 'tracker', def, redirectUri });
      expect(started.status).toBe(200);
      const at = new URL((started.body as { authorizationUrl: string }).authorizationUrl);
      expect(at.origin + at.pathname).toBe('https://mcp.tracker.example/authorize');
      const state = at.searchParams.get('state') ?? '';
      expect(await e.post('/v1/oauth/callback', { state, code: 'good-code' })).toEqual({ status: 200, body: { server: 'tracker', url: 'https://mcp.tracker.example/mcp' } });
      // a state is used once
      expect(await e.post('/v1/oauth/callback', { state, code: 'good-code' })).toMatchObject({ body: { code: 'refused' } });
      expect((await e.post('/v1/oauth/callback', { code: 'x' })).status).toBe(400);
      expect((await e.post('/v1/oauth/start', { server: 'tracker', def, redirectUri: 'http://evil.example/cb' })).status).toBe(400);
      expect(await e.post('/v1/oauth/start', { server: 'tracker', def: { ...def, url: 'https://elsewhere.example/mcp' }, redirectUri })).toMatchObject({ body: { code: 'refused' } });
      expect(await e.post('/v1/oauth/forget', { url: 'https://mcp.tracker.example/mcp' })).toEqual({ status: 200, body: {} });
      expect((await e.post('/v1/oauth/forget', {})).status).toBe(400);
      expect((await e.get('/v1/oauth/forget')).status).toBe(405);
    } finally {
      await e.close();
    }
  });

  it('starts a run, runs it to its end in its own folder, and serves its events and its summary', async () => {
    const e = await engine();
    try {
      const r = await e.send(command('start', 'run1', startBody(e.clone.base)));
      expect(r).toEqual({ status: 200, body: { runId: 'run1', seq: expect.any(Number) as number, store: expect.any(String) as string } });
      await settled(e, 'run1');
      const page = await e.get('/v1/runs/run1/events');
      expect(page.status).toBe(200);
      const evs = (page.body as { events: EngineEvent[] }).events;
      expect(types(evs)[0]).toBe('RunStarted');
      expect(types(evs).at(-1)).toBe('RunEnded');
      expect((page.body as { last: number }).last).toBe(evs.at(-1)?.seq);
      const list = await e.get('/v1/runs');
      // the run's folder on the engine's disk is named for an operator (ADR-0049)
      expect(list.body).toEqual({ runs: [{ runId: 'run1', status: 'ended', seq: evs.length, workflow: 'main', project: 'p1', startedAt: evs[0]?.at, folder: placeOf(e.cfg.dataDir, 'run1') }] });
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
      expect(r.body).toMatchObject({ code: 'refused', message: 'This workflow runs agents on Pi, and this machine runs no Pi agent. Add it in Settings › Runs (or FLOWBENCH_ENGINE_AGENTS). Then start the run again.' });
      const two = await plain.send(command('start', 'r3', startBody(c.base, [{ ...agent('write'), harness: 'pi' }, { ...agent('polish'), harness: 'codex' }])));
      expect(two.body).toMatchObject({ code: 'refused', message: 'This workflow runs agents on Pi, and this machine runs no Pi agent. Add it in Settings › Runs (or FLOWBENCH_ENGINE_AGENTS). This workflow runs agents on Codex, and this machine runs no Codex agent. Add it in Settings › Runs (or FLOWBENCH_ENGINE_AGENTS). Then start the run again.' });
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

  it('answers one readiness for the machine: each harness checked in an empty folder of its own, the secrets and programs asked (ADR-0046)', async () => {
    const asked: string[] = [];
    const e = await engine({
      cfg: { agents: { codex: { command: 'codex-acp', args: [], env: {} } } },
      env: { JIRA_TOKEN: 'from-env' },
      missing: ['gh-mcp'],
      probe: (harness, cmd, cwd) => {
        asked.push(cwd);
        return Promise.resolve({ harness, command: cmd.command, found: true, started: true, transports: { http: harness === 'claude', sse: false }, authMethods: [], signIn: harness === 'claude' ? 'signed-out' : 'unknown', signInBy: harness === 'claude' ? 'agent' : 'none' });
      },
    });
    try {
      const r = await e.post('/v1/readiness', { secrets: ['JIRA_TOKEN', 'GH_TOKEN'], programs: ['gh-mcp', 'node'] });
      expect(r).toMatchObject({
        status: 200,
        body: {
          harnesses: [
            { harness: 'claude', command: 'my-agent', signIn: 'signed-out', signInBy: 'agent', from: 'environment' },
            { harness: 'codex', command: 'codex-acp', signIn: 'unknown', signInBy: 'none', from: 'environment' },
          ],
          secrets: [{ name: 'JIRA_TOKEN', present: true, from: 'environment' }, { name: 'GH_TOKEN', present: false }],
          programs: [{ command: 'gh-mcp', found: false }, { command: 'node', found: true }],
          servers: [],
        },
      });
      expect(asked.length).toBeGreaterThan(0);
      for (const cwd of asked) expect(cwd).toMatch(/[\\/]readiness$/u);
      expect(existsSync(asked[0] ?? '')).toBe(true);
      expect((await e.post('/v1/readiness', { fresh: 'yes' })).status).toBe(400);
    } finally {
      await e.close();
    }
  });

  it('keeps the steps at once the person sets, goes back to the derived number on null, and refuses a number out of range (ADR-0061)', async () => {
    const e = await engine();
    try {
      expect((await e.put('/v1/setup/capacity', { slots: 3 })).body).toMatchObject({ capacity: { slots: 3, from: 'setup', derived: { slots: 32 } } });
      expect((await e.get('/v1/setup')).body).toMatchObject({ capacity: { slots: 3, from: 'setup' } });
      expect((await e.put('/v1/setup/capacity', { slots: 0 })).status).toBe(400);
      expect((await e.put('/v1/setup/capacity', { slots: null })).body).toMatchObject({ capacity: { slots: 32, from: 'derived' } });
      expect((await e.get('/v1/setup/capacity')).status).toBe(405);
    } finally {
      await e.close();
    }
  });

  it('keeps the machine\'s agents and secrets in its own setup, never answers a secret\'s value, and falls back to the environment when one is removed (ADR-0046)', async () => {
    const e = await engine({ env: { GH_TOKEN: 'from-env' } });
    try {
      expect((await e.put('/v1/setup/harnesses/codex', { command: 'codex-acp', args: ['--x'], env: {} })).body).toMatchObject({ harnesses: [{ harness: 'claude' }, { harness: 'codex', from: 'setup' }] });
      const view = await e.put('/v1/setup/secrets/GH_TOKEN', { value: 's3cret' });
      expect(view).toEqual({
        status: 200,
        body: {
          harnesses: [
            { harness: 'claude', command: 'my-agent', args: [], from: 'environment' },
            { harness: 'codex', command: 'codex-acp', args: ['--x'], from: 'setup' },
          ],
          secrets: [{ name: 'GH_TOKEN', from: 'setup' }],
          capacity: { slots: 32, from: 'derived', derived: { slots: 32, cores: 64, memoryMb: 262144 }, memoryFloorMb: 1024, availableMb: 131072, busy: 0, waiting: 0 },
        },
      });
      expect(await e.get('/v1/setup')).toEqual(view);
      expect(JSON.stringify(view)).not.toContain('s3cret');
      expect(await e.get('/v1/agent')).toEqual({ status: 200, body: { target: 'claude', harnesses: ['claude', 'codex'] } });
      expect((await e.del('/v1/setup/secrets/GH_TOKEN')).body).toMatchObject({ secrets: [] });
      expect((await e.post('/v1/readiness', { secrets: ['GH_TOKEN'] })).body).toMatchObject({ secrets: [{ name: 'GH_TOKEN', present: true, from: 'environment' }] });
      expect((await e.del('/v1/setup/harnesses/codex')).body).toMatchObject({ harnesses: [{ harness: 'claude' }] });
      expect(await e.get('/v1/agent')).toEqual({ status: 200, body: { target: 'claude', harnesses: ['claude'] } });
      expect((await e.put('/v1/setup/secrets/bad-name', { value: 'x' })).status).toBe(400);
      expect((await e.put('/v1/setup/harnesses/Codex', { command: 'x', args: [], env: {} })).status).toBe(400);
      expect((await e.get('/v1/setup/secrets/GH_TOKEN')).status).toBe(405);
      expect((await e.put('/v1/setup/harnesses/codex', { command: '' })).status).toBe(400);
      expect((await e.put('/v1/setup/secrets/X', { value: '' })).status).toBe(400);
      expect((await e.get('/v1/readiness')).status).toBe(405);
      expect((await e.post('/v1/setup', {})).status).toBe(405);
    } finally {
      await e.close();
    }
  });

  it('refuses a start whose agent is signed out or whose program is missing, saying what to do, before any step runs (ADR-0046)', async () => {
    const c = clone();
    const e = await engine({ clone: c, probe: (harness, cmd) => Promise.resolve({ harness, command: cmd.command, found: true, started: true, transports: { http: true, sse: true }, authMethods: [], signIn: 'signed-out', signInBy: 'agent' }) });
    try {
      const r = await e.send(command('start', 'r1', startBody(c.base)));
      expect(r.body).toMatchObject({ code: 'refused', message: 'Claude Code is not signed in where FlowBench runs it. Sign it in (docs/docker.md, "Sign in"), then check again in Settings › Runs. Then start the run again.' });
      expect((await e.get('/v1/runs')).body).toEqual({ runs: [] });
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
      expect(none.body).toMatchObject({ code: 'refused', message: 'The run\'s tracker is the tool server "linear-mcp", and neither the workflow version nor this machine defines it. Publish the version again, or add "linear-mcp" to FLOWBENCH_ENGINE_SERVERS. Then start the run again.' });
      const unset = await e.send(command('start', 'r2', bound(['jira-mcp'])));
      expect(unset.body).toMatchObject({ code: 'refused', message: 'The tool server "jira-mcp" (the run\'s tracker) needs JIRA_TOKEN, and this machine has no value for it. Set JIRA_TOKEN in Settings › Runs. Then start the run again.' });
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

  it('refuses a start whose tool server, checked as an MCP client, needs a sign-in, naming it; a young check is not made again (P7-3)', async () => {
    const c = clone();
    const needs = [{ ...agent('write'), needs: [{ capability: 'tracker', optional: false }] }];
    const bound = startBody(c.base, needs, { bindings: [{ capability: 'tracker', servers: ['jira-mcp'] }] });
    const servers = { 'jira-mcp': { type: 'http' as const, url: 'https://jira.example/mcp', headers: { Authorization: 'Bearer ${JIRA_TOKEN}' } } };
    const asked: unknown[] = [];
    let state: 'needs-sign-in' | 'reachable' = 'needs-sign-in';
    const tools = testTools((spec) => (asked.push(spec), Promise.resolve(state === 'reachable' ? { state, tools: 2 } : { state, reason: 'it answers HTTP 401 without a sign-in it takes' })));
    const e = await engine({ clone: c, cfg: { servers }, env: { JIRA_TOKEN: 'old' }, tools });
    try {
      const refused = await e.send(command('start', 'r1', bound));
      expect(refused.body).toMatchObject({ code: 'refused', message: 'The tool server "jira-mcp" (the run\'s tracker) needs a sign-in: it answers HTTP 401 without a sign-in it takes. Set its token in Settings › Runs, then check again. Then start the run again.' });
      // checked exactly as a step would be given it: the machine's definition, its value filled
      expect(asked).toEqual([{ type: 'http', name: 'jira-mcp', url: 'https://jira.example/mcp', headers: [{ name: 'Authorization', value: 'Bearer old' }] }]);
      expect((await e.get('/v1/runs')).body).toEqual({ runs: [] });
      // Check in Settings: checked now, then a start reads the young check
      state = 'reachable';
      const fresh = await e.post('/v1/readiness', { tools: { servers: [{ server: 'jira-mcp', def: { transport: 'http', url: 'https://other.example/mcp', headers: {} } }], check: 'now' } });
      expect(fresh.body).toMatchObject({ toolChecks: [{ server: 'jira-mcp', state: 'reachable', tools: 2 }] });
      expect((await e.send(command('start', 'r2', bound))).status).toBe(200);
      expect(asked).toHaveLength(2);
      await settled(e, 'r2');
    } finally {
      await e.close();
    }
  });

  it('gives a turn its agent\'s own plugins\' servers as the version pins them, filling only ${NAME}, and refuses a start without the value (ADR-0047)', async () => {
    const c = clone();
    const jira = { transport: 'http' as const, url: 'https://jira.example/mcp', headers: { Authorization: 'Bearer ${JIRA_TOKEN}' } };
    const body = (): Omit<StartRunInput, 'runId'> => {
      const b = startBody(c.base, [{ ...agent('write'), servers: ['jira'] }]);
      return { ...b, plan: { ...b.plan, servers: { jira } } };
    };
    const without = await engine({ clone: c });
    try {
      const r = await without.send(command('start', 'r1', body()));
      expect(r.body).toMatchObject({ code: 'refused', message: 'The tool server "jira" (a plugin of the run\'s agents) needs JIRA_TOKEN, and this machine has no value for it. Set JIRA_TOKEN in Settings › Runs. Then start the run again.' });
    } finally {
      await without.close();
    }
    const calls: TurnCall[] = [];
    const e = await engine({ clone: c, env: { JIRA_TOKEN: 't' }, runner: writingRunner(calls) });
    try {
      expect((await e.send(command('start', 'r2', body()))).status).toBe(200);
      await settled(e, 'r2');
      expect(calls.map((x) => x.servers)).toEqual([[{ as: 'jira', server: 'jira', def: jira }]]);
    } finally {
      await e.close();
    }
  });

  it("lists what a run's agents act as and limits a server to the run's repository, which only the engine names (ADR-0047 amendment 1)", async () => {
    const c = clone();
    const gh = { transport: 'stdio' as const, command: 'github-mcp-server', args: ['stdio', '--repository', '${FLOWBENCH_REPOSITORY}'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${GITHUB_TOKEN}' } };
    const body = (repository?: string): Omit<StartRunInput, 'runId'> => {
      const b = startBody(c.base, [{ ...agent('write'), servers: ['github'] }]);
      return { ...b, plan: { ...b.plan, servers: { github: gh } }, ...(repository !== undefined ? { repository } : {}) };
    };
    const calls: TurnCall[] = [];
    // shaped like a classic token, never a real one
    const e = await engine({ clone: c, env: { GITHUB_TOKEN: `ghp_${'a'.repeat(36)}` }, runner: writingRunner(calls) });
    try {
      // no origin on a host: nothing to limit it to, so the run is refused, never given a stand-in
      const none = await e.post('/v1/check', { repo: 'demo', plan: body().plan, bindings: [] });
      expect((none.body as { problems: string[] }).problems).toEqual([expect.stringContaining('github is limited to the run\'s repository, but demo has no origin on a host')]);
      expect((await e.send(command('start', 'r0', body()))).body).toMatchObject({ code: 'refused' });
      sh(c.dir, 'remote', 'add', 'origin', 'git@github.com:acme/shop.git');
      const checked = await e.post('/v1/check', { repo: 'demo', plan: body().plan, bindings: [] });
      expect(checked).toEqual({
        status: 200,
        // an SSH origin: git asks no credential for it, so nothing can be granted for a push (ADR-0048 amendment 5)
        body: { problems: [], repository: 'acme/shop', credentials: [{ server: 'github', usedBy: "a plugin of the run's agents", secrets: [{ name: 'GITHUB_TOKEN', reach: 'every repository its owner can reach' }], limitedTo: 'acme/shop' }], push: { origin: 'git@github.com:acme/shop.git', secrets: [] } },
      });
      // what a client names is replaced by the engine's own reading
      expect((await e.send(command('start', 'r1', body('someone/else')))).status).toBe(200);
      await settled(e, 'r1');
      const first = (await e.get('/v1/runs/r1/events?limit=1')).body as { events: Array<{ repository?: string }> };
      expect(first.events[0]?.repository).toBe('acme/shop');
      expect(calls.map((x) => x.repository)).toEqual(['acme/shop']);
    } finally {
      await e.close();
    }
  });

  const SHAPED = `lin_api_${'c'.repeat(32)}`;
  it('keeps the plugin a start picked for each need and each setting it gave, for its project and repository, and a check of that project gives them back (P17-1)', async () => {
    const c = clone();
    const jira = { transport: 'http' as const, url: 'https://jira.example/mcp', headers: { Authorization: 'Bearer ${JIRA_TOKEN}' } };
    const picked = { capability: 'tracker', servers: ['jira'], plugin: 'atlassian' };
    const body = (): Omit<StartRunInput, 'runId'> => {
      const b = startBody(c.base, [{ ...agent('write'), needs: [{ capability: 'tracker', optional: false }] }], { bindings: [picked], params: { test_command: 'npm run gate', api_key: SHAPED } });
      return { ...b, plan: { ...b.plan, servers: { jira } } };
    };
    const without = await engine({ clone: c });
    try {
      // a refused start keeps nothing
      expect((await without.send(command('start', 'r0', body()))).body).toMatchObject({ code: 'refused' });
      const none = (await without.post('/v1/check', { repo: 'demo', project: 'p1', plan: body().plan, bindings: [] })).body as { picks?: unknown; values?: unknown };
      expect(none.picks).toBeUndefined();
      expect(none.values).toBeUndefined();
    } finally {
      await without.close();
    }
    const e = await engine({ clone: c, env: { JIRA_TOKEN: 't' }, runner: writingRunner([]) });
    try {
      const started = await e.send(command('start', 'r1', body()));
      expect(started.body).toMatchObject({ runId: 'r1' });
      await settled(e, 'r1');
      const mine = await e.post('/v1/check', { repo: 'demo', project: 'p1', plan: body().plan, bindings: [] });
      expect((mine.body as { picks?: unknown }).picks).toEqual([{ capability: 'tracker', plugin: 'atlassian' }]);
      // a credential-shaped value is never kept, and the start's log line names it, never its value
      expect((mine.body as { values?: unknown }).values).toEqual([{ name: 'test_command', value: 'npm run gate' }]);
      expect(infos).toContain("Did not keep 1 setting of p1's start on demo for the Run dialog, as it is or names a secret: api_key.");
      expect(infos.join('\n')).not.toContain(SHAPED);
      // another project, or no project named: none
      const p2 = (await e.post('/v1/check', { repo: 'demo', project: 'p2', plan: body().plan, bindings: [] })).body as { picks?: unknown; values?: unknown };
      expect(p2.picks).toBeUndefined();
      expect(p2.values).toBeUndefined();
      expect(((await e.post('/v1/check', { repo: 'demo', plan: body().plan, bindings: [] })).body as { picks?: unknown }).picks).toBeUndefined();
    } finally {
      await e.close();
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
      expect(await r.json()).toEqual({ service: 'engine', version: '0.1.0', ready: false, checks: [{ name: 'store', ok: true }, { name: 'runs', ok: true }, { name: 'runner', ok: false, reason: 'No agent is installed.' }], contracts: [ENGINE_API_CONTRACT, ENGINE_CONTRACT], store: { id: expect.any(String) as string, createdAt: expect.any(String) as string }, working: 0 });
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
      const big = await fetch(`${e.url}/v1/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': ENGINE_API_CONTRACT }, body: 'x'.repeat(ENGINE_API_LIMITS.commandBytes + 1) });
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

  it('answers one run with the store it is in, or refuses by its reason, naming the store; a start\'s answer and /readyz name the store too (engine-api 1.17)', async () => {
    const e = await engine();
    try {
      const ready = (await fetch(`${e.url}/readyz`).then((r) => r.json())) as { store: { id: string; createdAt: string } };
      expect(ready.store).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string, createdAt: expect.any(String) as string });
      expect(await e.send(command('start', 'run1', startBody(e.clone.base)))).toMatchObject({ status: 200, body: { runId: 'run1', store: ready.store.id } });
      await settled(e, 'run1');
      expect(await e.get('/v1/runs/run1')).toMatchObject({ status: 200, body: { run: { runId: 'run1', status: 'ended' }, store: ready.store } });
      const none = { status: 404, body: { code: 'not_found', message: 'There is no run nobody.', retryable: false, reason: 'no-such-run', details: { store: ready.store } } };
      expect(await e.get('/v1/runs/nobody')).toEqual(none);
      // a run's files: the same answer for a run it has no trace of
      expect(await e.get('/v1/runs/nobody/files?path=')).toEqual(none);
      const put = await fetch(`${e.url}/v1/runs/run1`, { method: 'PUT', headers: { authorization: `Bearer ${TOKEN}`, 'flowbench-contract': ENGINE_API_CONTRACT } });
      expect([put.status, put.headers.get('allow')]).toEqual([405, 'GET, DELETE']);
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
        await e.send(command('start', id, startBody(e.clone.base, undefined, { place: { repo: 'demo', base: e.clone.base, branch: `flowbench/b-${id}` } })));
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
