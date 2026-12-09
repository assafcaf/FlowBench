/** Settings › Runs (ADR-0046): each harness in words, never "works" when FlowBench cannot tell; the calls through the Gateway. */
import { GATEWAY_CONTRACT, type HarnessReadiness, type MachineReadiness, type Result, type SetupView } from '@flowbench/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createEditor, editor, installEditor } from '../../src/store/editor';
import { exampleDoc } from '../../src/store/persist';
import { entityHref } from '../../src/store/route';
import { defineInLibrary } from '../../src/library/Shared';
import { RegistryError } from '../../src/registry/client';
import type { LibraryClient } from '../../src/library/service';
import { NO_SIGN_IN, OWN_HEADER, capacityLines, elsewhereLine, forgetSignIn, signInReturn, startSignIn, harnessRow, libraryDefOf, serverRow, serviceRows, unlistedRows, readElsewhere, readReadiness, readServices, removeSecret, resetHarness, saveCapacity, saveHarness, saveSecret, type MachinePort } from '../../src/settings/machine';

const at = '2026-12-06T10:00:00.000Z';
const h = (o: Partial<HarnessReadiness> = {}): HarnessReadiness => ({ harness: 'codex', command: 'codex-acp', found: true, started: true, version: '0.16.0', transports: { http: true, sse: false }, authMethods: [], signIn: 'signed-in', signInBy: 'command', from: 'environment', checkedAt: at, ...o });

describe('harnessRow', () => {
  it('says signed in only when the agent or its readiness command says so', () => {
    expect(harnessRow(h())).toEqual({ harness: 'codex', name: 'Codex', detail: 'codex-acp · version 0.16.0', state: 'Signed in', tone: 'done' });
    expect(harnessRow(h({ signedInWith: ['OPENAI_API_KEY'] }))).toMatchObject({ state: 'Signed in', note: 'Signed in with OPENAI_API_KEY (checked when a step first runs).' });
    expect(harnessRow(h({ signedInWith: [] })).note).toBeUndefined();
    expect(harnessRow(h({ signIn: 'signed-out', reason: 'it asks for a sign-in: set OPENAI_API_KEY for the engine' }))).toMatchObject({ todo: 'Codex asks for a sign-in: set OPENAI_API_KEY for the engine. Then check again.' });
    expect(harnessRow(h({ signIn: 'signed-out' }))).toMatchObject({ state: 'Not signed in', tone: 'failed', todo: 'Sign Codex in where FlowBench runs it (docs/docker.md, "Sign in"), then check again.' });
  });

  it('says, whatever its state, when the harness runs no hooks in a run (QA P15-5)', () => {
    expect(harnessRow(h({ hooks: 'none' })).limit).toBe('Codex runs no hooks in a run, so an agent with hooks does not compile for it. Keep such a rule as a permission, or run that agent on another harness.');
    expect(harnessRow(h({ hooks: 'none', found: false })).limit).toBeDefined();
    expect(harnessRow(h({ harness: 'pi', hooks: 'enforced' })).limit).toBeUndefined();
  });

  it("says can't tell, with how to make it tell, when the agent does not say", () => {
    expect(harnessRow(h({ signIn: 'unknown', signInBy: 'none' }))).toMatchObject({ state: "Can't tell", tone: 'neutral', todo: expect.stringContaining('Give it a readiness command') as string });
    expect(harnessRow(h({ signIn: 'unknown', signInBy: 'command', reason: 'its check did not answer in time' })).todo).toBe('its check did not answer in time');
  });

  it('names a program that is not installed, or an agent that did not start', () => {
    expect(harnessRow(h({ found: false, started: false, signIn: 'unknown' }))).toMatchObject({ state: 'Not installed', tone: 'failed' });
    expect(harnessRow(h({ started: false, signIn: 'unknown', reason: 'it exited with 1' }))).toMatchObject({ state: "Didn't start", todo: 'it exited with 1' });
  });
});

describe('the Runs calls', () => {
  it('reads readiness and writes the setup through the Gateway, a secret only one way', async () => {
    const calls: unknown[][] = [];
    const view: SetupView = { harnesses: [], secrets: [{ name: 'JIRA_TOKEN', from: 'setup' }] };
    const okView = (...a: unknown[]): Promise<Result<SetupView>> => {
      calls.push(a);
      return Promise.resolve({ ok: true, value: view });
    };
    const port: MachinePort = {
      engineReadiness: (ask) => {
        calls.push(['readiness', ask]);
        return Promise.resolve({ ok: true, value: { harnesses: [], secrets: [], programs: [], servers: [], checkedAt: at } });
      },
      engineSetup: () => okView('setup'),
      putHarness: (harness, def) => okView('put', harness, def),
      removeHarness: (harness) => okView('remove', harness),
      putSecret: (name, v) => okView('secret', name, v),
      removeSecret: (name) => okView('unset', name),
      putCapacity: (slots) => okView('capacity', slots),
      runsElsewhere: () => Promise.resolve({ ok: true, value: { runs: [] } }),
      signInStart: (server, def, redirectUri) => {
        calls.push(['sign-in', server, def, redirectUri]);
        return Promise.resolve({ ok: true, value: { authorizationUrl: 'https://auth.example/authorize?x=1' } });
      },
      signInForget: (url) => {
        calls.push(['sign-out', url]);
        return Promise.resolve({ ok: true, value: {} });
      },
    };
    await readReadiness(true, [], port);
    // a server with its definition: a page load reads its kept check, Check checks it now (P7-3)
    const gh = { name: 'gh', transport: 'stdio' as const, secrets: ['GH_TOKEN'], program: 'gh-mcp', def: { transport: 'stdio' as const, command: 'gh-mcp', args: [], env: { T: '${GH_TOKEN}' } } };
    await readReadiness(false, [gh, { name: 'facts-only', transport: 'http', secrets: [] }], port);
    await readReadiness(true, [gh], port);
    const tools = { servers: [{ server: 'gh', def: gh.def }] };
    expect(calls.slice(1, 3)).toEqual([
      ['readiness', { fresh: false, secrets: ['GH_TOKEN'], programs: ['gh-mcp'], tools: { ...tools, check: 'kept' } }],
      ['readiness', { fresh: true, secrets: ['GH_TOKEN'], programs: ['gh-mcp'], tools: { ...tools, check: 'now' } }],
    ]);
    calls.splice(1, 2);
    await saveHarness('codex', { command: 'codex-acp', args: [], env: {}, readiness: { command: 'codex', args: ['login', 'status'] } }, port);
    await resetHarness('codex', port);
    expect(await saveSecret('JIRA_TOKEN', 's3cret', port)).toEqual(view);
    await removeSecret('JIRA_TOKEN', port);
    // ADR-0057: a sign-in returns to the door's callback on the page's own origin; the engine keeps it
    const linear = { transport: 'http' as const, url: 'https://mcp.linear.app/mcp', headers: {} };
    expect(signInReturn('http://127.0.0.1:5180')).toBe('http://127.0.0.1:5180/__flowbench/gateway/v1/engine/oauth/callback');
    expect(await startSignIn('linear', linear, 'http://127.0.0.1:5180', port)).toBe('https://auth.example/authorize?x=1');
    await forgetSignIn('https://mcp.linear.app/mcp', port);
    expect(calls.slice(-2)).toEqual([
      ['sign-in', 'linear', linear, 'http://127.0.0.1:5180/__flowbench/gateway/v1/engine/oauth/callback'],
      ['sign-out', 'https://mcp.linear.app/mcp'],
    ]);
    calls.splice(-2, 2);
    expect(calls.map((c) => c[0])).toEqual(['readiness', 'put', 'remove', 'secret', 'unset']);
    await saveCapacity(3, port);
    await saveCapacity(null, port);
    expect(calls.slice(-2)).toEqual([['capacity', 3], ['capacity', null]]);
    calls.splice(-2, 2);
    expect(calls[0]).toEqual(['readiness', { fresh: true, secrets: [], programs: [] }]);
    const refused: MachinePort = { ...port, putSecret: () => Promise.resolve({ ok: false, error: { code: 'invalid', message: 'a secret name is letters', retryable: false } }) };
    await expect(saveSecret('bad name', 'x', refused)).rejects.toThrow('a secret name is letters');
  });
});

describe('runs kept in another engine store (QA P6-4)', () => {
  const port = (page: { runs: Array<{ runId: string; project?: string; createdAt: string; elsewhere: true; engine: null }>; count?: number }): Pick<MachinePort, 'runsElsewhere'> => ({ runsElsewhere: () => Promise.resolve({ ok: true, value: page }) });
  const full = (p: Pick<MachinePort, 'runsElsewhere'>): MachinePort => ({ ...p, engineReadiness: never, engineSetup: never, putHarness: never, removeHarness: never, putSecret: never, removeSecret: never, signInStart: never, signInForget: never, putCapacity: never });
  const never = (): never => {
    throw new Error('not asked');
  };

  it('reads how many there are in all and the newest page, through the Gateway', async () => {
    const r = { runId: 'run-a', project: 'p1', createdAt: at, elsewhere: true as const, engine: null };
    const imported = { runId: 'run-b', createdAt: at, elsewhere: true as const, engine: null };
    expect(await readElsewhere(full(port({ runs: [r, imported], count: 120 })))).toEqual({
      count: 120,
      runs: [
        { rid: 'run-a', project: 'p1', createdAt: at },
        { rid: 'run-b', createdAt: at },
      ],
    });
    // a Gateway that names no count: the page is all of them
    expect((await readElsewhere(full(port({ runs: [r] })))).count).toBe(1);
    const refused: MachinePort = { ...full(port({ runs: [] })), runsElsewhere: () => Promise.resolve({ ok: false, error: { code: 'unavailable', message: 'The engine does not answer.', retryable: true } }) };
    await expect(readElsewhere(refused)).rejects.toThrow('The engine does not answer.');
  });

  it('says it in one line, and nothing when there are none', () => {
    expect(elsewhereLine(0)).toBeNull();
    expect(elsewhereLine(1)).toBe('1 run belongs to another engine store');
    expect(elsewhereLine(3)).toBe('3 runs belong to another engine store');
  });
});

describe('serverRow (ADR-0047)', () => {
  const r = (o: Partial<MachineReadiness> = {}): MachineReadiness => ({ harnesses: [], secrets: [{ name: 'JIRA_TOKEN', present: false }], programs: [{ command: 'gh-mcp', found: true }], servers: [], checkedAt: at, ...o });
  it('says what a Library server needs of this machine: each secret set or not, its program found or not', () => {
    expect(serverRow({ name: 'atlassian', plugin: 'jira', transport: 'http', secrets: ['JIRA_TOKEN'] }, r())).toEqual({ server: 'atlassian', plugin: 'jira', transport: 'Remote (HTTP)', secrets: [{ name: 'JIRA_TOKEN', set: false }], overridden: false, state: 'Missing something', tone: 'failed' });
    expect(serverRow({ name: 'gh', plugin: 'github', transport: 'stdio', secrets: [], program: 'gh-mcp' }, r({ toolChecks: [{ server: 'gh', state: 'reachable', tools: 2 }] }))).toMatchObject({ transport: 'Local program', program: { command: 'gh-mcp', found: true }, state: 'Ready', tone: 'done' });
  });

  it('says Ready only once a client listed its tools; a refusal or no answer says what to do (P7-3)', () => {
    const gh = { name: 'gh', plugin: 'github', transport: 'stdio' as const, secrets: [], program: 'gh-mcp' };
    const checked = (c: NonNullable<MachineReadiness['toolChecks']>[number]) => serverRow(gh, r({ toolChecks: [c] }));
    expect(checked({ server: 'gh', state: 'reachable', tools: 3 })).toMatchObject({ state: 'Ready', tone: 'done', note: 'Lists 3 tools.' });
    expect(checked({ server: 'gh', state: 'reachable', tools: 1 }).note).toBe('Lists 1 tool.');
    expect(checked({ server: 'gh', state: 'reachable' }).note).toBe('Lists 0 tools.');
    const withToken = (c: NonNullable<MachineReadiness['toolChecks']>[number]) => serverRow({ ...gh, secrets: ['GH_TOKEN'] }, r({ secrets: [{ name: 'GH_TOKEN', present: true }], toolChecks: [c] }));
    // P15-2: one with a token of its own lists its tools with any token: never plain Ready
    expect(withToken({ server: 'gh', state: 'reachable', tools: 2 })).toMatchObject({ state: 'Answers', tone: 'done', note: 'Lists 2 tools. Its sign-in (GH_TOKEN) is checked by the service on first use.' });
    expect(withToken({ server: 'gh', state: 'needs-sign-in', reason: 'it answers HTTP 401' })).toMatchObject({ state: 'Needs sign-in', tone: 'failed', note: 'It answers HTTP 401. Set its token, then check again.' });
    expect(withToken({ server: 'gh', state: 'needs-sign-in' }).note).toBe('It refused FlowBench. Set its token, then check again.');
    // P14-2: a server that reads no token (OAuth, like Atlassian's own) is never "Ready", and says what to use instead
    expect(checked({ server: 'gh', state: 'needs-sign-in', reason: 'it answers HTTP 401' })).toMatchObject({ state: 'Needs sign-in', tone: 'failed', note: `It answers HTTP 401. ${NO_SIGN_IN}` });
    expect(checked({ server: 'gh', state: 'unreachable', reason: 'connect ECONNREFUSED' })).toMatchObject({ state: "Can't reach", tone: 'failed', note: 'Connect ECONNREFUSED. Check that it runs and its address, then check again.' });
    expect(checked({ server: 'gh', state: 'unreachable' }).note).toBe('It did not answer. Check that it runs and its address, then check again.');
    expect(checked({ server: 'gh', state: 'unchecked', reason: 'not checked yet: press Check' })).toMatchObject({ state: 'Not checked', tone: 'neutral', note: 'Press Check again to connect to it and list its tools.' });
    expect(checked({ server: 'gh', state: 'unchecked', reason: 'it is checked before the step that needs it' }).note).toBe('It is checked before the step that needs it');
    expect(serverRow(gh, r())).toMatchObject({ state: 'Not checked' });
    // an SSE server: never Ready, never a failure
    expect(checked({ server: 'gh', state: 'unchecked', reason: "this server's transport can't be checked (SSE, which MCP replaced with Streamable HTTP); it is given to the step as it is" })).toMatchObject({ state: 'Not checked', tone: 'neutral', note: expect.stringMatching(/^This server's transport can't be checked/u) as string });
  });

  it('offers a remote server that needs a sign-in a Sign in through the browser, and a signed-in one Sign out (ADR-0057)', () => {
    const def = { transport: 'http' as const, url: 'https://mcp.linear.app/mcp', headers: {} };
    const linear = { name: 'linear', plugin: 'linear', transport: 'http' as const, secrets: [], def };
    const checked = (c: NonNullable<MachineReadiness['toolChecks']>[number]) => serverRow(linear, r({ toolChecks: [c] }));
    const refused = { server: 'linear', state: 'needs-sign-in' as const, reason: 'it answers HTTP 401' };
    expect(checked({ ...refused, signIn: { state: 'offered' } })).toMatchObject({ state: 'Needs sign-in', tone: 'failed', note: expect.stringMatching(/^It signs in through your browser/u) as string, signIn: { act: 'sign-in' } });
    expect(checked({ ...refused, signIn: { state: 'lapsed', issuer: 'linear.app' } })).toMatchObject({ state: 'Needs sign-in', note: expect.stringMatching(/^Its sign-in on linear\.app lapsed\. Sign in again/u) as string, signIn: { act: 'sign-in' } });
    // condition 4: the plugin's own Authorization header wins; no sign-in is offered over it
    expect(checked({ ...refused, signIn: { state: 'conflict' } })).toEqual(expect.objectContaining({ state: 'Needs sign-in', note: `It answers HTTP 401. ${OWN_HEADER}` }));
    expect(checked({ ...refused, signIn: { state: 'conflict' } }).signIn).toBeUndefined();
    const until = '2026-12-07T12:00:00.000Z';
    const ready = checked({ server: 'linear', state: 'reachable', tools: 4, signIn: { state: 'signed-in', issuer: 'linear.app', until } });
    expect(ready).toMatchObject({ state: 'Ready', tone: 'done', note: `Lists 4 tools. Signed in on linear.app, until ${new Date(until).toLocaleString()}.`, signIn: { act: 'sign-out', url: 'https://mcp.linear.app/mcp' } });
    // a token the server no longer takes: sign out and in again
    expect(checked({ ...refused, signIn: { state: 'signed-in', issuer: 'linear.app' } })).toMatchObject({ state: 'Needs sign-in', note: 'It answers HTTP 401, though signed in on linear.app. Sign out and sign in again.', signIn: { act: 'sign-out' } });
    // a local server is never offered one
    expect(checked({ ...refused }).signIn).toBeUndefined();
  });

  it('reads a server this machine defines itself as its own definition', () => {
    const row = serverRow({ name: 'atlassian', plugin: 'jira', transport: 'http', secrets: ['JIRA_TOKEN'] }, r({ servers: [{ name: 'atlassian', transport: 'stdio', secrets: [], program: 'gh-mcp' }] }));
    expect(row).toMatchObject({ overridden: true, transport: 'Local program', secrets: [], state: 'Not checked' });
  });
});

describe('a server only the engine defines (P13-2, ADR-0047)', () => {
  const r = (servers: MachineReadiness['servers']): MachineReadiness => ({ harnesses: [], secrets: [], programs: [], servers, checkedAt: at });
  it('is listed with what is wrong, and the Library definition it offers: program or bare address, each name read as a slot, no value', () => {
    const rows = unlistedRows(r([
      { name: 'mock-tracker', transport: 'stdio', secrets: [], program: 'node', keys: ['TRACKER_TOKEN'] },
      { name: 'remote', transport: 'http', secrets: [], url: 'https://h/mcp', keys: ['X-Api-Key'] },
      { name: 'jira', transport: 'http', secrets: [] },
    ]), ['jira']);
    expect(rows.map((x) => [x.server, x.transport, x.def])).toEqual([
      ['mock-tracker', 'Local program', { name: 'mock-tracker', transport: 'stdio', command: 'node', env: { TRACKER_TOKEN: '${TRACKER_TOKEN}' } }],
      ['remote', 'Remote (HTTP)', { name: 'remote', transport: 'http', url: 'https://h/mcp', headers: { 'X-Api-Key': '${X_API_KEY}' } }],
    ]);
    expect(rows[0]?.message).toMatch(/^"mock-tracker" is set on the engine but no Library plugin defines it, so no step can use it\./u);
  });

  it('offers no definition for a name the Library cannot take, and says to rename it on the engine', () => {
    expect(unlistedRows(r([{ name: 'My_Server', transport: 'stdio', secrets: [] }]), [])).toEqual([
      expect.objectContaining({ server: 'My_Server', todo: expect.stringContaining('Rename "My_Server" on the engine first') }),
    ]);
  });

  it('fills what the engine did not say so the Library names the gap: a program by its name, an address left empty, a slot not starting with a digit', () => {
    expect(libraryDefOf({ name: 's', transport: 'stdio', secrets: [] })).toEqual({ name: 's', transport: 'stdio', command: 's' });
    expect(libraryDefOf({ name: 'h', transport: 'sse', secrets: [], keys: ['1st'] })).toEqual({ name: 'h', transport: 'sse', url: '', headers: { '1st': '${_1ST}' } });
  });
});

describe('Define it in the Library (P13-2)', () => {
  const server = { name: 'mock-tracker', transport: 'stdio' as const, command: 'node', env: { T: '${T}' } };
  it('creates the plugin in the Library as the person, takes a copy into the draft and opens it', async () => {
    vi.stubGlobal('location', { hash: '' });
    try {
      const doc = exampleDoc();
      doc.library.plugins = [{ name: 'mock-tracker', description: '', servers: [] }];
      installEditor(createEditor(doc, { requireDraft: true }));
      const made: unknown[] = [];
      const c: Pick<LibraryClient, 'create'> = {
        create: (kind, definition, note) => {
          made.push({ kind, definition, note });
          return Promise.resolve({ kind: 'plugin', name: 'mock-tracker-2', description: '', revision: 1, latest: 1, hash: `sha256:${'a'.repeat(64)}`, createdAt: at, updatedAt: at });
        },
      };
      await defineInLibrary(server, c);
      // the plugin name is free; the server keeps the engine's, so the engine's entry replaces it by name
      expect(made).toEqual([{ kind: 'plugin', definition: expect.objectContaining({ name: 'mock-tracker-2', servers: [server] }), note: 'Defined from the engine\'s own tool server "mock-tracker" in Settings › Runs.' }]);
      const st = editor().getState();
      expect(st.draft).not.toBeNull();
      expect(st.doc.library.plugins?.at(-1)).toMatchObject({ name: 'mock-tracker-2', servers: [server] });
      expect(st.doc.library.from?.plugins?.['mock-tracker-2']).toEqual({ version: 1, hash: `sha256:${'a'.repeat(64)}` });
      expect(location.hash).toBe(entityHref('plugin', 'mock-tracker-2'));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('says a refusal and adds nothing', async () => {
    installEditor(createEditor(exampleDoc(), { requireDraft: true }));
    const before = editor().getState().doc;
    const c: Pick<LibraryClient, 'create'> = { create: () => Promise.reject(new RegistryError({ code: 'refused', message: 'A plugin called mock-tracker is in the Library.', retryable: false })) };
    await defineInLibrary(server, c);
    expect(editor().getState().doc).toBe(before);
    expect(editor().getState().ui.toast?.text).toBe('Not defined in the Library. A plugin called mock-tracker is in the Library.');
  });
});

describe('steps at once on the machine (ADR-0061)', () => {
  const cap = { slots: 4, from: 'derived' as const, derived: { slots: 4, cores: 8, memoryMb: 16 * 1024 }, memoryFloorMb: 1024, availableMb: 9 * 1024, busy: 4, waiting: 1 };
  it('says the number, where it comes from, and the load now', () => {
    expect(capacityLines(cap)).toEqual({ steps: '4 steps', why: 'Worked out for this machine: 4 steps from 8 cores and 16 GB. A step also waits while less than 1.0 GB of memory is free.', now: '4 of 4 busy · 1 waiting · 9.0 GB free' });
    expect(capacityLines({ ...cap, slots: 1, from: 'setup', busy: 0, waiting: 0 })).toMatchObject({ steps: '1 step', why: 'Set by you (this machine would take 4 steps from 8 cores and 16 GB).', now: '0 of 1 busy · 9.0 GB free' });
  });
});

describe('serviceRows (ADR-0055)', () => {
  const ready = (o: object = {}) => ({ service: 'gateway', version: '0.1.0', ready: true, checks: [{ name: 'store', ok: true }, { name: 'engine', ok: true }, { name: 'registry', ok: false, reason: 'The Registry speaks registry 1, the Gateway needs 2: restart the Registry so both run the same FlowBench version.' }], contracts: [GATEWAY_CONTRACT], ...o });
  it('names each service the Gateway relies on, ready or not and why, and whether this app and the Gateway agree', () => {
    expect(serviceRows(200, ready())).toEqual([
      { name: 'This app and the Gateway', ok: true },
      { name: "The Gateway's database", ok: true },
      { name: 'The engine', ok: true },
      { name: 'The Registry', ok: false, reason: expect.stringContaining('restart the Registry') as string },
    ]);
    const older = serviceRows(503, ready({ contracts: ['gateway/0.9'] }));
    expect(older[0]).toMatchObject({ ok: false, reason: expect.stringContaining('restart') as string });
  });

  it('never says fine when the answer could not be read', async () => {
    expect(serviceRows(502, 'not json')).toEqual([{ name: 'The Gateway', ok: false, reason: expect.stringContaining('HTTP 502') as string }]);
    expect(await readServices(() => Promise.resolve({ status: 200, body: ready({ checks: [] }) }))).toEqual([{ name: 'This app and the Gateway', ok: true }]);
  });
});
