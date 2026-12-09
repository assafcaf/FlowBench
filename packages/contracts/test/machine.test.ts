import { describe, expect, it } from 'vitest';
import { OAuthStart, OAUTH_CALLBACK_PATH, redirectAllowed, bareUrl, factsOfServer, machineServerFacts, unlistedServers, MachineReadiness, ReadinessAsk, SetupHarness, machineGaps, type HarnessReadiness, type MachineDemand } from '../src/index.js';

const at = '2026-12-06T10:00:00.000Z';
const harness = (h: string, o: Partial<HarnessReadiness> = {}): HarnessReadiness => ({ harness: h, command: `${h}-acp`, found: true, started: true, transports: { http: true, sse: false }, authMethods: [], signIn: 'signed-in', signInBy: 'agent', from: 'environment', checkedAt: at, ...o });
const ready = (o: Partial<MachineReadiness> = {}): MachineReadiness => ({ harnesses: [harness('claude')], secrets: [], programs: [], servers: [], checkedAt: at, ...o });
const tracker = (o: Partial<MachineDemand['servers'][number]> = {}): MachineDemand['servers'][number] => ({ server: 'jira-mcp', usedBy: "the run's tracker", transport: 'http', harnesses: ['claude'], secrets: [], ...o });

describe('what stops a version on a machine (ADR-0046)', () => {
  it('finds nothing when every harness is there and signed in, and every server and secret is', () => {
    expect(machineGaps({ harnesses: ['claude'], servers: [tracker({ secrets: ['JIRA_TOKEN'] })] }, ready({ secrets: [{ name: 'JIRA_TOKEN', present: true, from: 'setup' }] }))).toEqual([]);
  });

  it('names a harness the machine runs no agent for, and a program that is not there, as errors with their fix', () => {
    const gaps = machineGaps({ harnesses: ['codex', 'pi'], servers: [] }, ready({ harnesses: [harness('claude'), harness('pi', { found: false, command: 'pi-acp' })] }));
    expect(gaps).toEqual([
      { level: 'error', kind: 'harness', harness: 'codex', message: 'This workflow runs agents on Codex, and this machine runs no Codex agent. Add it in Settings › Runs (or FLOWBENCH_ENGINE_AGENTS).' },
      { level: 'error', kind: 'program', harness: 'pi', message: 'Pi\'s agent program "pi-acp" is not on this machine. Install it, or change its program in Settings › Runs.' },
    ]);
  });

  it('says signed out as an error and "can\'t tell" as a warning, never as ready', () => {
    const gaps = machineGaps({ harnesses: ['claude', 'codex', 'pi'], servers: [] }, ready({ harnesses: [harness('claude', { signIn: 'signed-out' }), harness('codex', { signIn: 'unknown', signInBy: 'none' }), harness('pi', { signIn: 'unknown', signInBy: 'command', reason: 'its check did not answer in time' })] }));
    expect(gaps.map((g) => [g.level, g.harness])).toEqual([['error', 'claude'], ['warning', 'codex'], ['warning', 'pi']]);
    expect(gaps[1]?.message).toBe("FlowBench can't tell if Codex is signed in. If it is not, its first step stops. Give it a readiness command in Settings › Runs to check.");
    expect(gaps[2]?.message).toBe("FlowBench can't tell if Pi is signed in (its check did not answer in time). If it is not, its first step stops.");
  });

  it('names a remote server an agent cannot reach, a missing secret once, and a local server whose program is missing', () => {
    const d: MachineDemand = {
      harnesses: ['claude', 'pi'],
      servers: [tracker({ harnesses: ['claude', 'pi'], secrets: ['JIRA_TOKEN'] }), tracker({ server: 'jira-2', secrets: ['JIRA_TOKEN'] }), tracker({ server: 'gh', transport: 'stdio', program: 'gh-mcp' })],
    };
    const r = ready({ harnesses: [harness('claude'), harness('pi', { transports: { http: false, sse: false } })], secrets: [{ name: 'JIRA_TOKEN', present: false }], programs: [{ command: 'gh-mcp', found: false }] });
    expect(machineGaps(d, r).map((g) => `${g.kind} ${g.server ?? ''}`)).toEqual(['transport jira-mcp', 'secret jira-mcp', 'server-program gh']);
    // a harness that never answered is judged by its own gap, not on transports
    expect(machineGaps({ harnesses: [], servers: [tracker({ harnesses: ['pi'] })] }, ready({ harnesses: [harness('pi', { started: false, transports: undefined, signIn: 'unknown' })] }))).toEqual([]);
  });
});

describe('the readiness contract', () => {
  it('asks for nothing by default and refuses what is not a name', () => {
    expect(ReadinessAsk.parse({})).toEqual({ secrets: [], programs: [], fresh: false });
    expect(ReadinessAsk.safeParse({ secrets: ['has space'] }).success).toBe(false);
    expect(ReadinessAsk.safeParse({ harnesses: ['Claude'] }).success).toBe(false);
    expect(SetupHarness.safeParse({ command: 'codex-acp', args: [], env: {}, readiness: { command: 'codex', args: ['login', 'status'] } }).success).toBe(true);
    expect(MachineReadiness.safeParse({ ...ready(), extra: 1 }).success).toBe(false);
  });
});

describe('a pinned server definition as facts (ADR-0047)', () => {
  it('secrets are slots with no default, never the step folder; a local server names its program', () => {
    expect(factsOfServer('t', { transport: 'stdio', command: 'tracker-mcp', args: ['--root', '${FLOWBENCH_STEP_DIR}', '${MODE:-ro}'], env: { TOKEN: '${TRACKER_TOKEN}', AGAIN: '${TRACKER_TOKEN}' } })).toEqual({ name: 't', transport: 'stdio', secrets: ['TRACKER_TOKEN'], program: 'tracker-mcp' });
    expect(factsOfServer('j', { transport: 'sse', url: 'https://x/${SITE}', headers: { Authorization: 'Bearer ${JIRA_TOKEN}' } })).toEqual({ name: 'j', transport: 'sse', secrets: ['SITE', 'JIRA_TOKEN'] });
  });

  it('a harness that takes no tool servers is an error for any server it is given', () => {
    const gaps = machineGaps({ harnesses: ['pi'], servers: [tracker({ harnesses: ['pi'] })] }, ready({ harnesses: [harness('pi', { toolServers: 'none' })] }));
    expect(gaps.filter((g) => g.level === 'error').map((g) => g.kind)).toContain('transport');
  });

  it('a harness\'s own folder slot is no secret where its configuration maps it, and is one elsewhere (ADR-0026)', () => {
    const fs = tracker({ server: 'fs', transport: 'stdio', secrets: ['CLAUDE_PROJECT_DIR'] });
    const claude = harness('claude', { folderSlots: ['CLAUDE_PROJECT_DIR'] });
    expect(machineGaps({ harnesses: ['claude'], servers: [fs] }, ready({ harnesses: [claude] }))).toEqual([]);
    const both = machineGaps({ harnesses: ['claude', 'codex'], servers: [{ ...fs, harnesses: ['claude', 'codex'] }] }, ready({ harnesses: [claude, harness('codex')] }));
    expect(both.map((g) => [g.kind, g.secret])).toEqual([['secret', 'CLAUDE_PROJECT_DIR']]);
  });

  it('a harness declared to take only local servers is given no remote one, whatever it announced', () => {
    const gaps = machineGaps({ harnesses: ['claude'], servers: [tracker()] }, ready({ harnesses: [harness('claude', { toolServers: 'stdio' })] }));
    expect(gaps.map((g) => g.kind)).toEqual(['transport']);
  });

  it('a server checked and found needing a sign-in or unreachable is an error; reachable or unchecked is none (P7-3)', () => {
    const check = (state: 'reachable' | 'needs-sign-in' | 'unreachable' | 'unchecked', reason?: string) => ready({ toolChecks: [{ server: 'jira-mcp', state, ...(reason !== undefined ? { reason } : {}), checkedAt: at }] });
    expect(machineGaps({ harnesses: ['claude'], servers: [tracker({ secrets: ['JIRA_TOKEN'] })] }, { ...check('needs-sign-in', 'it answers HTTP 401'), secrets: [{ name: 'JIRA_TOKEN', present: true }] })).toEqual([{ level: 'error', kind: 'server-check', server: 'jira-mcp', message: 'The tool server "jira-mcp" (the run\'s tracker) needs a sign-in: it answers HTTP 401. Set its token in Settings › Runs, then check again.' }]);
    // P14-2: one that reads no token (an OAuth server, Atlassian's own) can't be signed in here yet
    expect(machineGaps({ harnesses: ['claude'], servers: [tracker()] }, check('needs-sign-in', 'it answers HTTP 401'))[0]?.message).toBe('The tool server "jira-mcp" (the run\'s tracker) needs a sign-in: it answers HTTP 401. It reads no token, so it signs in some other way (such as OAuth in a browser), which this machine can\'t do yet. Use a token-based server for it.');
    expect(machineGaps({ harnesses: ['claude'], servers: [tracker()] }, check('unreachable'))).toEqual([{ level: 'error', kind: 'server-check', server: 'jira-mcp', message: 'The tool server "jira-mcp" (the run\'s tracker) cannot be reached. Check that it runs and its address, then check again.' }]);
    expect(machineGaps({ harnesses: ['claude'], servers: [tracker()] }, check('reachable'))).toEqual([]);
    expect(machineGaps({ harnesses: ['claude'], servers: [tracker()] }, check('unchecked'))).toEqual([]);
    expect(ReadinessAsk.safeParse({ tools: { servers: [{ server: 'jira-mcp', def: { transport: 'http', url: 'https://j/mcp', headers: {} } }], check: 'due' } }).success).toBe(true);
    expect(ReadinessAsk.safeParse({ tools: { servers: [], check: 'sometimes' } }).success).toBe(false);
  });
});

describe('a server only the machine defines (P13-2, ADR-0047)', () => {
  it('is a warning naming it, when no Library plugin defines it', () => {
    const r = { servers: [{ name: 'mock-tracker', transport: 'stdio' as const, secrets: [] }, { name: 'jira', transport: 'http' as const, secrets: [] }] };
    expect(unlistedServers(r, ['jira'])).toEqual([{ level: 'warning', kind: 'server-unlisted', server: 'mock-tracker', message: '"mock-tracker" is set on the engine but no Library plugin defines it, so no step can use it. Define it in the Library (Settings › Runs offers it), and the engine\'s entry replaces that definition when a step runs.' }]);
    expect(unlistedServers(r, new Set(['jira', 'mock-tracker']))).toEqual([]);
  });

  it('says its bare address and the names of its variables or headers, never a value', () => {
    expect(bareUrl('https://me:secret@host:8443/mcp/?token=v#frag')).toBe('https://host:8443/mcp/');
    expect(bareUrl('not a url')).toBeUndefined();
    expect(machineServerFacts('t', { transport: 'http', url: 'http://h/mcp?k=v', headers: { 'X-Key': '${K}' } })).toEqual({ name: 't', transport: 'http', secrets: ['K'], url: 'http://h/mcp', keys: ['X-Key'] });
    expect(machineServerFacts('t', { transport: 'http', url: '${URL}', headers: {} })).toEqual({ name: 't', transport: 'http', secrets: ['URL'], keys: [] });
    expect(machineServerFacts('s', { transport: 'stdio', command: 'node', args: ['--token', 'v'], env: { A: 'v' } })).toEqual({ name: 's', transport: 'stdio', secrets: [], program: 'node', keys: ['A'] });
  });
});

describe('a sign-in returns only to the Gateway\'s callback (ADR-0057)', () => {
  it('takes https anywhere and http on this machine only, at the callback path, with no query, fragment or user', () => {
    const at = (base: string, tail = '') => `${base}${OAUTH_CALLBACK_PATH}${tail}`;
    expect(redirectAllowed(at('https://flowbench.example/__flowbench/gateway'))).toBe(true);
    for (const host of ['127.0.0.1:5180', 'localhost:5180', '[::1]:5180']) expect(redirectAllowed(at(`http://${host}`))).toBe(true);
    expect(redirectAllowed(at('http://flowbench.example'))).toBe(false);
    expect(redirectAllowed(at('https://flowbench.example', '?next=x'))).toBe(false);
    expect(redirectAllowed(at('https://flowbench.example', '#x'))).toBe(false);
    expect(redirectAllowed(at('https://me:pw@flowbench.example'))).toBe(false);
    expect(redirectAllowed('https://flowbench.example/elsewhere')).toBe(false);
    expect(redirectAllowed('not a url')).toBe(false);
    const http = { transport: 'http', url: 'https://mcp.example/mcp', headers: {} };
    expect(OAuthStart.safeParse({ server: 'tracker', def: http, redirectUri: at('http://127.0.0.1:5180') }).success).toBe(true);
    expect(OAuthStart.safeParse({ server: 'tracker', def: { transport: 'stdio', command: 'x', args: [], env: {} }, redirectUri: at('http://127.0.0.1:5180') }).error?.issues[0]?.message).toContain('Only a server reached over HTTP');
  });
});
