import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { Machine, SetupStore, machineOf, secretNames } from '../src/index.js';
import { readyProbe, testTools } from './support.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'fb-machine-'));
const AGENT = { command: 'claude-acp', args: [], env: {} };

function machine(o: { store?: SetupStore; probe?: ConstructorParameters<typeof Machine>[0]['probe'] } = {}) {
  const dir = tmp();
  return new Machine({ agent: AGENT, agents: {}, env: { FROM_ENV: 'e' }, store: o.store ?? new SetupStore(':memory:', false), servers: [], tools: testTools(), probe: o.probe ?? readyProbe, programFound: () => Promise.resolve(true), cwd: join(dir, 'readiness'), now: () => '2026-12-06T10:00:00.000Z' });
}

describe('stopping the machine (bug 16)', () => {
  it('ends a readiness check in flight and waits for it to finish before it closes the store', async () => {
    const order: string[] = [];
    let started: () => void = () => undefined;
    const running = new Promise<void>((r) => {
      started = r;
    });
    // a probe that ends only when the engine stops, then still has to wait for its process to exit
    const m = machine({
      probe: (harness, cmd, _cwd, signal) =>
        new Promise((resolve) => {
          started();
          signal.addEventListener('abort', () => {
            void Promise.resolve().then(() => {
              order.push('probe ended');
              resolve({ harness, command: cmd.command, found: true, started: false, authMethods: [], signIn: 'unknown', signInBy: 'none', reason: 'the engine is stopping' });
            });
          }, { once: true });
        }),
    });
    const checked = m.readiness({ fresh: true });
    await running;
    await m.stop();
    order.push('stopped');
    expect(order).toEqual(['probe ended', 'stopped']);
    expect(m.closed()).toBe(true);
    await checked;
    // stopping or closing again is harmless
    await m.stop();
    m.close();
  });
});

describe('the machine\'s setup store (ADR-0046, ES30)', () => {
  it('keeps agents and secrets across a restart, readable by the engine\'s user only', () => {
    const file = join(tmp(), 'setup.db');
    const a = new SetupStore(file, true);
    a.putHarness('codex', { command: 'codex-acp', args: [], env: {} });
    a.putSecret('JIRA_TOKEN', 'v1');
    a.putSecret('JIRA_TOKEN', 'v2');
    a.close();
    const b = new SetupStore(file, true);
    expect([...b.harnesses().keys()]).toEqual(['codex']);
    expect(b.secret('JIRA_TOKEN')).toBe('v2');
    expect(b.removeHarness('codex')).toBe(true);
    expect(b.removeHarness('codex')).toBe(false);
    expect(b.removeSecret('JIRA_TOKEN')).toBe(true);
    b.close();
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('refuses a store of another schema, naming both', () => {
    const file = join(tmp(), 'setup.db');
    const db = new Database(file);
    db.exec("CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL); INSERT INTO meta VALUES ('schema', '9');");
    db.close();
    expect(() => new SetupStore(file, false)).toThrow(`The setup store ${file} has schema 9; this engine reads schema 1.`);
  });
});

describe('the machine (ADR-0046, ES29)', () => {
  it('runs an agent the setup adds for a harness the environment has none for, and checks a changed one again', async () => {
    let probes = 0;
    const m = machine({
      probe: (harness, cmd, cwd) => {
        probes += 1;
        return readyProbe(harness, cmd, cwd, new AbortController().signal);
      },
    });
    await m.readiness();
    expect(probes).toBe(1);
    m.putHarness('pi', { command: 'pi-acp', args: ['-a'], env: {}, readiness: { command: 'pi', args: ['--version'] } });
    expect(m.agents().get('pi')).toMatchObject({ command: 'pi-acp', args: ['-a'], readiness: { command: 'pi', args: ['--version'] }, target: 'pi' });
    const r = await m.readiness();
    expect(r.harnesses.map((h) => [h.harness, h.from])).toEqual([['claude', 'environment'], ['pi', 'setup']]);
    expect(probes).toBe(2);
    // kept: asked again without fresh, nothing new is started
    await m.readiness();
    expect(probes).toBe(2);
    await m.readiness({ fresh: true });
    expect(probes).toBe(4);
    await m.readiness({ harnesses: ['pi'] });
    expect(probes).toBe(5);
    m.putHarness('claude', { command: 'other-acp', args: [], env: {} });
    await m.readiness();
    expect(probes).toBe(6);
    expect(m.removeHarness('claude')).toBe(true);
    expect(m.agents().get('claude')?.command).toBe('claude-acp');
    expect(m.view().harnesses.map((h) => h.from)).toEqual(['environment', 'setup']);
  });

  it('shares one check among asks at once', async () => {
    let probes = 0;
    let done: () => void = () => undefined;
    const m = machine({
      probe: (harness, cmd, cwd) => {
        probes += 1;
        return new Promise((r) => (done = () => void readyProbe(harness, cmd, cwd, new AbortController().signal).then(r)));
      },
    });
    const both = Promise.all([m.readiness({ fresh: true }), m.readiness({ fresh: true })]);
    done();
    await both;
    expect(probes).toBe(1);
  });

  it('a stored agent keeps the environment\'s readiness command unless it names its own, and the view shows which', () => {
    const dir = tmp();
    const m = new Machine({ agent: { ...AGENT, readiness: { command: 'claude-status', args: [] } }, agents: {}, env: {}, store: new SetupStore(':memory:', false), servers: [], tools: testTools(), probe: readyProbe, programFound: () => Promise.resolve(true), cwd: join(dir, 'readiness'), now: () => '2026-12-06T10:00:00.000Z' });
    m.putHarness('claude', { command: 'claude-acp-2', args: [], env: {} });
    m.putHarness('codex', { command: 'codex-acp', args: [], env: {}, readiness: { command: 'codex', args: ['login', 'status'] } });
    expect(m.view().harnesses).toEqual([
      { harness: 'claude', command: 'claude-acp-2', args: [], readiness: { command: 'claude-status', args: [] }, from: 'setup' },
      { harness: 'codex', command: 'codex-acp', args: [], readiness: { command: 'codex', args: ['login', 'status'] }, from: 'setup' },
    ]);
  });

  it('a stored agent keeps the environment\'s tool servers word unless it declares its own (ADR-0047)', () => {
    const dir = tmp();
    const m = new Machine({ agent: AGENT, agents: { pi: { command: 'pi-acp', args: [], env: {}, toolServers: 'none', folderSlots: ['PI_DIR'] } }, env: {}, store: new SetupStore(':memory:', false), servers: [], tools: testTools(), probe: readyProbe, programFound: () => Promise.resolve(true), cwd: join(dir, 'readiness'), now: () => '2026-12-06T10:00:00.000Z' });
    m.putHarness('pi', { command: 'pi-acp-2', args: [], env: {} });
    expect(m.agents().get('pi')).toMatchObject({ toolServers: 'none', folderSlots: ['PI_DIR'] });
    m.putHarness('pi', { command: 'pi-acp-3', args: [], env: {}, toolServers: 'stdio', folderSlots: ['STEP'] });
    expect(m.view().harnesses.find((h) => h.harness === 'pi')).toMatchObject({ command: 'pi-acp-3', toolServers: 'stdio', folderSlots: ['STEP'] });
  });

  it('answers the programs and secrets it is asked about, and only its own when asked nothing', async () => {
    const m = machine();
    expect(await m.readiness({ secrets: [], programs: ['tracker-mcp'] })).toMatchObject({ programs: [{ command: 'tracker-mcp', found: true }], secrets: [] });
    expect(await m.readiness({})).toMatchObject({ programs: [], secrets: [] });
  });

  it('answers a secret from the setup over the environment, and an empty one as none', async () => {
    const m = machine();
    m.putSecret('FROM_ENV', 'mine');
    m.putSecret('EMPTY', '');
    expect([m.value('FROM_ENV'), m.value('EMPTY')]).toEqual(['mine', undefined]);
    expect(m.removeSecret('FROM_ENV')).toBe(true);
    expect((await m.readiness({ secrets: ['FROM_ENV'] })).secrets).toEqual([
      { name: 'FROM_ENV', present: true, from: 'environment' },
      { name: 'EMPTY', present: false },
    ]);
    m.putSecret('STORED', 'v');
    expect((await m.readiness({ secrets: ['STORED'] })).secrets[0]).toEqual({ name: 'STORED', present: true, from: 'setup' });
  });

  it('is built for a real engine from its data folder, its servers named as facts', async () => {
    const dataDir = tmp();
    const m = machineOf({ dataDir, agent: { command: 'no-such-agent-program', args: [], env: {} }, agents: {}, servers: { gh: { type: 'stdio', command: 'no-such-server-program', args: [], env: { T: '${GH_TOKEN}' } } } }, { PATH: '' }, process.platform);
    try {
      const r = await m.readiness();
      expect(r.harnesses).toMatchObject([{ harness: 'claude', found: false, started: false, signIn: 'unknown' }]);
      expect(r.servers).toEqual([{ name: 'gh', transport: 'stdio', secrets: ['GH_TOKEN'], program: 'no-such-server-program', keys: ['T'] }]);
      expect(r.secrets).toEqual([{ name: 'GH_TOKEN', present: false }]);
      expect(r.programs).toEqual([{ command: 'no-such-server-program', found: false }]);
    } finally {
      m.close();
    }
  });

  it('a stopping engine ends its checks in flight at once: an agent that does not answer cannot keep it alive', async () => {
    let seen: AbortSignal | undefined;
    const m = machine({
      probe: (harness, cmd, _cwd, signal) => {
        seen = signal;
        return new Promise((r) => {
          signal.addEventListener('abort', () => { r({ harness, command: cmd.command, found: true, started: false, authMethods: [], signIn: 'unknown', signInBy: 'none', reason: 'it did not start: the engine is stopping' }); });
        });
      },
    });
    const checking = m.readiness({ fresh: true });
    expect(m.closed()).toBe(false);
    m.close();
    expect(seen?.aborted).toBe(true);
    expect(m.closed()).toBe(true);
    // the check ends; what it would have read from the closed store is refused, never awaited forever
    await expect(checking).rejects.toThrow();
    m.close();
  });

  it('answers tool servers asked about: kept, due or now, as a step is given them; one it cannot fill is left to the step (P7-3)', async () => {
    let now = 0;
    let calls = 0;
    const seen: unknown[] = [];
    const tools = testTools((spec) => (calls += 1, seen.push(spec), Promise.resolve({ state: 'reachable', tools: calls })), () => now);
    const dir = tmp();
    const m = new Machine({ agent: { ...AGENT, folderSlots: ['CLAUDE_PROJECT_DIR'] }, agents: {}, env: { TOKEN: 't' }, store: new SetupStore(':memory:', false), servers: [], tools, probe: readyProbe, programFound: () => Promise.resolve(true), cwd: join(dir, 'readiness'), now: () => '2026-12-06T10:00:00.000Z' });
    const tracker = { server: 'tracker', def: { transport: 'stdio' as const, command: 'tracker-mcp', args: ['${CLAUDE_PROJECT_DIR}'], env: { T: '${TOKEN}' } } };
    expect((await m.readiness({ tools: { servers: [tracker], check: 'kept' } })).toolChecks).toEqual([{ server: 'tracker', state: 'unchecked', reason: 'not checked yet: press Check' }]);
    expect((await m.readiness({ tools: { servers: [tracker], check: 'due' } })).toolChecks).toEqual([{ server: 'tracker', state: 'reachable', tools: 1, checkedAt: new Date(0).toISOString() }]);
    expect(seen).toEqual([{ name: 'tracker', command: 'tracker-mcp', args: [join(dir, 'readiness')], env: [{ name: 'T', value: 't' }] }]);
    expect((await m.readiness({ tools: { servers: [tracker], check: 'kept' } })).toolChecks?.[0]).toMatchObject({ state: 'reachable', tools: 1 });
    expect((await m.readiness({ tools: { servers: [tracker], check: 'due' } })).toolChecks?.[0]).toMatchObject({ tools: 1 });
    expect((await m.readiness({ tools: { servers: [tracker], check: 'now' } })).toolChecks?.[0]).toMatchObject({ tools: 2 });
    // older than the window: kept is unchecked again, due checks again
    now = 11 * 60_000;
    expect((await m.readiness({ tools: { servers: [tracker], check: 'kept' } })).toolChecks?.[0]).toMatchObject({ state: 'unchecked' });
    expect((await m.checkTool({ name: 'tracker', command: 'tracker-mcp', args: [join(dir, 'readiness')], env: [{ name: 'T', value: 't' }] })).tools).toBe(3);
    // a value the machine lacks, or a run's own secret: the step's check, not this one
    const lacks = { server: 'jira', def: { transport: 'http' as const, url: 'https://j/mcp', headers: { A: '${JIRA}' } } };
    const param = { server: 'gh', def: { transport: 'http' as const, url: 'https://g/mcp', headers: { A: '{param:gh}' } } };
    // ADR-0047 amendment 1: one limited to a run's repository has none until a run gives it one
    const scoped = { server: 'github', def: { transport: 'stdio' as const, command: 'github-mcp-server', args: ['--repository', '${FLOWBENCH_REPOSITORY}'], env: {} } };
    const r = await m.readiness({ tools: { servers: [lacks, param, scoped], check: 'now' } });
    expect(r.toolChecks).toEqual([
      { server: 'jira', state: 'unchecked', reason: 'it is checked before the step that needs it: The tool server "jira" needs JIRA, and this machine has no value for it. Set JIRA in Settings › Runs.' },
      { server: 'gh', state: 'unchecked', reason: expect.stringContaining('it is checked before the step that needs it') as string },
      { server: 'github', state: 'unchecked', reason: "it is limited to each run's repository, so the step that needs it checks it" },
    ]);
    expect((await m.readiness({})).toolChecks).toBeUndefined();
  });

  it('checks a server with the token the engine keeps for its address, and says whether it is signed in, offered one, lapsed or holds its own header (ADR-0057)', async () => {
    const store = new SetupStore(':memory:', false);
    const seen: unknown[] = [];
    // a server answers 401 unless it is given the kept token
    const tools = testTools((spec) => {
      seen.push(spec);
      const auth = 'headers' in spec ? spec.headers.find((h) => h.name === 'Authorization')?.value : undefined;
      return Promise.resolve(auth === 'Bearer access-1' || auth === 'Bearer own' ? { state: 'reachable', tools: 1 } : { state: 'needs-sign-in', reason: 'it answered 401' });
    });
    const m = new Machine({ agent: AGENT, agents: {}, env: {}, store, servers: [], tools, probe: readyProbe, programFound: () => Promise.resolve(true), cwd: join(tmp(), 'readiness'), now: () => '2026-12-07T10:00:00.000Z', nowMs: () => 1_000 });
    store.putToken({ url: 'https://mcp.linear.example/mcp', issuer: 'https://auth.linear.example', redirectUri: 'http://127.0.0.1:5180/v1/engine/oauth/callback', access: 'access-1', expiresAt: 1_000 + 3600_000 });
    // expired, with no refresh token: lapses at the check, before any step's turn
    store.putToken({ url: 'https://mcp.sentry.example/mcp', issuer: 'https://sentry.example', redirectUri: 'http://127.0.0.1:5180/v1/engine/oauth/callback', access: 'old', expiresAt: 500 });
    const http = (server: string, url: string, headers: Record<string, string> = {}) => ({ server, def: { transport: 'http' as const, url, headers } });
    const r = await m.readiness({ tools: { check: 'now', servers: [http('linear', 'https://mcp.linear.example/mcp'), http('sentry', 'https://mcp.sentry.example/mcp'), http('notion', 'https://mcp.notion.example/mcp'), http('own', 'https://mcp.own.example/mcp', { Authorization: 'Bearer x' })] } });
    expect(r.toolChecks?.map((c) => [c.server, c.state, c.signIn])).toEqual([
      ['linear', 'reachable', { state: 'signed-in', issuer: 'auth.linear.example', until: new Date(1_000 + 3600_000).toISOString() }],
      ['sentry', 'needs-sign-in', { state: 'lapsed', issuer: 'sentry.example' }],
      ['notion', 'needs-sign-in', { state: 'offered' }],
      ['own', 'needs-sign-in', { state: 'conflict' }],
    ]);
    // the plugin's own header wins: no token is added beside it
    expect(seen.find((x) => typeof x === 'object' && x !== null && 'name' in x && x.name === 'own')).toMatchObject({ headers: [{ name: 'Authorization', value: 'Bearer x' }] });
    expect(m.forgetSignIn('https://mcp.linear.example/mcp')).toBe(true);
    expect((await m.readiness({ tools: { check: 'now', servers: [http('linear', 'https://mcp.linear.example/mcp')] } })).toolChecks?.[0]).toMatchObject({ state: 'needs-sign-in', signIn: { state: 'offered' } });
    // a token never shows in what the machine answers
    expect(JSON.stringify(r)).not.toContain('access-1');
  });

  it("says how far a secret's token reaches from its shape, never its value (ADR-0047 amendment 1)", async () => {
    const classic = `ghp_${'a'.repeat(36)}`;
    const m = new Machine({ agent: AGENT, agents: {}, env: { WIDE: classic, NARROW: `github_pat_${'b'.repeat(40)}` }, store: new SetupStore(':memory:', false), servers: [], tools: testTools(), probe: readyProbe, programFound: () => Promise.resolve(true), cwd: join(tmp(), 'readiness'), now: () => '2026-12-06T10:00:00.000Z' });
    const r = await m.readiness({ secrets: ['WIDE', 'NARROW'] });
    expect(r.secrets).toEqual([
      { name: 'WIDE', present: true, from: 'environment', reach: 'every repository its owner can reach' },
      { name: 'NARROW', present: true, from: 'environment' },
    ]);
    expect(JSON.stringify(r)).not.toContain(classic);
  });
});

describe('the plugin picked for each need and each setting\'s value, kept per project and repository (P17-1)', () => {
  it('keeps a pick across a restart, one per need, the newest winning, and only for its own project and repository', () => {
    const file = join(tmp(), 'setup.db');
    const a = machine({ store: new SetupStore(file, false) });
    a.keepPicks('dogfood', 'flowbench', [{ capability: 'tracker', plugin: 'jira' }, { capability: 'chat' }]);
    a.keepPicks('dogfood', 'flowbench', [{ capability: 'tracker', plugin: 'atlassian' }, { capability: 'docs', plugin: 'notion' }]);
    a.keepPicks('other', 'flowbench', [{ capability: 'tracker', plugin: 'linear' }]);
    a.close();
    const b = machine({ store: new SetupStore(file, false) });
    // a binding with no plugin keeps nothing, and a need not picked now keeps its earlier pick
    expect(b.picks('dogfood', 'flowbench')).toEqual([
      { capability: 'docs', plugin: 'notion' },
      { capability: 'tracker', plugin: 'atlassian' },
    ]);
    expect(b.picks('other', 'flowbench')).toEqual([{ capability: 'tracker', plugin: 'linear' }]);
    expect(b.picks('dogfood', 'another-repo')).toEqual([]);
    b.close();
  });

  it('keeps each setting\'s value across a restart, the newest winning, never an empty or multi-line one, only for its own project and repository', () => {
    const file = join(tmp(), 'setup.db');
    const a = machine({ store: new SetupStore(file, false) });
    const none = new Set<string>();
    expect(a.keepValues('dogfood', 'flowbench', { test_command: 'npm test', use_tracker: 'atlassian', lint: 'npm run lint' }, none)).toEqual([]);
    expect(a.keepValues('dogfood', 'flowbench', { test_command: 'npm run gate', lint: '', notes: 'one\ntwo', long: 'x'.repeat(1001) }, none)).toEqual([]);
    a.keepValues('other', 'flowbench', { test_command: 'make test' }, none);
    a.close();
    const b = machine({ store: new SetupStore(file, false) });
    expect(b.values('dogfood', 'flowbench')).toEqual([
      { name: 'lint', value: 'npm run lint' },
      { name: 'test_command', value: 'npm run gate' },
      { name: 'use_tracker', value: 'atlassian' },
    ]);
    expect(b.values('other', 'flowbench')).toEqual([{ name: 'test_command', value: 'make test' }]);
    expect(b.values('dogfood', 'another-repo')).toEqual([]);
    b.close();
  });

  it('never keeps a secret: a param the plan marks secret, one given as a secret, one naming a ${NAME} slot, or a credential-shaped value, and says which by name', () => {
    const m = machine();
    const token = `ghp_${'a'.repeat(36)}`;
    const plan = { workflows: { main: { steps: { write: { brief: { params: [{ name: 'deploy_key', secret: true }, { name: 'test_command' }] } }, gate: {} } } } };
    const unkept = m.keepValues('dogfood', 'flowbench', { test_command: 'npm test', deploy_key: 'plain-looking', api: `curl -H "Authorization: token ${token}"`, url: 'https://x.example/?token=abc123', slot: 'Bearer ${JIRA_TOKEN}', given: 'v' }, secretNames(plan, { given: 'GIVEN_SECRET' }));
    expect(unkept).toEqual(['deploy_key', 'api', 'url', 'slot', 'given']);
    expect(m.values('dogfood', 'flowbench')).toEqual([{ name: 'test_command', value: 'npm test' }]);
    expect(JSON.stringify(m.values('dogfood', 'flowbench'))).not.toContain(token);
    m.close();
  });

  it('carries the picks of earlier runs forward once, from each run\'s start, the newest winning', async () => {
    const m = machine();
    const start = (project: string, repo: string, bindings: unknown[], params: Record<string, string>) => ({ type: 'RunStarted', project, place: { repo, base: 'b', branch: 'flowbench/run-1' }, bindings, params });
    const starts = [
      start('dogfood', 'flowbench', [{ capability: 'tracker', servers: ['jira'] }], { use_tracker: 'jira' }),
      // the grill run: picked before bindings named their plugin, so read from its use_tracker setting
      start('dogfood', 'flowbench', [{ capability: 'tracker', servers: ['atlassian'] }], { use_tracker: ' atlassian ', test_command: 'npm run gate', key: `sk-${'b'.repeat(30)}` }),
      start('other', 'flowbench', [{ capability: 'tracker', servers: ['linear'], plugin: 'linear' }], {}),
      // a need with no setting, and a line that is not a start the engine can read: nothing to carry
      start('quiet', 'flowbench', [{ capability: 'tracker', servers: ['x'] }], {}),
      { type: 'RunStarted', project: 'broken' },
    ];
    let asked = 0;
    const read = () => {
      asked++;
      return Promise.resolve(starts);
    };
    expect(await m.seedPicks(read)).toEqual({ picks: 3, values: 3 });
    expect(m.values('dogfood', 'flowbench')).toEqual([{ name: 'test_command', value: 'npm run gate' }, { name: 'use_tracker', value: ' atlassian ' }]);
    expect(m.picks('dogfood', 'flowbench')).toEqual([{ capability: 'tracker', plugin: 'atlassian' }]);
    expect(m.picks('other', 'flowbench')).toEqual([{ capability: 'tracker', plugin: 'linear' }]);
    expect(m.picks('quiet', 'flowbench')).toEqual([]);
    // once per store: a pick the person changes later is never put back
    m.keepPicks('dogfood', 'flowbench', [{ capability: 'tracker', plugin: 'jira' }]);
    expect(await m.seedPicks(read)).toEqual({ picks: 0, values: 0 });
    expect(asked).toBe(1);
    expect(m.picks('dogfood', 'flowbench')).toEqual([{ capability: 'tracker', plugin: 'jira' }]);
    m.close();
  });
});
