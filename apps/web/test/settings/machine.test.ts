/** Settings › Runs (ADR-0046): each harness in words, never "works" when FlowBench cannot tell; the calls through the Gateway. */
import type { HarnessReadiness, MachineReadiness, Result, SetupView } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { elsewhereLine, harnessRow, serverRow, readElsewhere, readReadiness, removeSecret, resetHarness, saveHarness, saveSecret, type MachinePort } from '../../src/settings/machine';

const at = '2026-12-06T10:00:00.000Z';
const h = (o: Partial<HarnessReadiness> = {}): HarnessReadiness => ({ harness: 'codex', command: 'codex-acp', found: true, started: true, version: '0.16.0', transports: { http: true, sse: false }, authMethods: [], signIn: 'signed-in', signInBy: 'command', from: 'environment', checkedAt: at, ...o });

describe('harnessRow', () => {
  it('says signed in only when the agent or its readiness command says so', () => {
    expect(harnessRow(h())).toEqual({ harness: 'codex', name: 'Codex', detail: 'codex-acp · version 0.16.0', state: 'Signed in', tone: 'done' });
    expect(harnessRow(h({ signIn: 'signed-out' }))).toMatchObject({ state: 'Not signed in', tone: 'failed', todo: 'Sign Codex in where FlowBench runs it (docs/docker.md, "Sign in"), then check again.' });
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
      runsElsewhere: () => Promise.resolve({ ok: true, value: { runs: [] } }),
    };
    await readReadiness(true, [], port);
    await saveHarness('codex', { command: 'codex-acp', args: [], env: {}, readiness: { command: 'codex', args: ['login', 'status'] } }, port);
    await resetHarness('codex', port);
    expect(await saveSecret('JIRA_TOKEN', 's3cret', port)).toEqual(view);
    await removeSecret('JIRA_TOKEN', port);
    expect(calls.map((c) => c[0])).toEqual(['readiness', 'put', 'remove', 'secret', 'unset']);
    expect(calls[0]).toEqual(['readiness', { fresh: true, secrets: [], programs: [] }]);
    const refused: MachinePort = { ...port, putSecret: () => Promise.resolve({ ok: false, error: { code: 'invalid', message: 'a secret name is letters', retryable: false } }) };
    await expect(saveSecret('bad name', 'x', refused)).rejects.toThrow('a secret name is letters');
  });
});

describe('runs kept in another engine store (QA P6-4)', () => {
  const port = (page: { runs: Array<{ runId: string; project?: string; createdAt: string; elsewhere: true; engine: null }>; count?: number }): Pick<MachinePort, 'runsElsewhere'> => ({ runsElsewhere: () => Promise.resolve({ ok: true, value: page }) });
  const full = (p: Pick<MachinePort, 'runsElsewhere'>): MachinePort => ({ ...p, engineReadiness: never, engineSetup: never, putHarness: never, removeHarness: never, putSecret: never, removeSecret: never });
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
    expect(serverRow({ name: 'gh', plugin: 'github', transport: 'stdio', secrets: [], program: 'gh-mcp' }, r())).toMatchObject({ transport: 'Local program', program: { command: 'gh-mcp', found: true }, state: 'Ready', tone: 'done' });
  });

  it('reads a server this machine defines itself as its own definition', () => {
    const row = serverRow({ name: 'atlassian', plugin: 'jira', transport: 'http', secrets: ['JIRA_TOKEN'] }, r({ servers: [{ name: 'atlassian', transport: 'stdio', secrets: [], program: 'gh-mcp' }] }));
    expect(row).toMatchObject({ overridden: true, transport: 'Local program', secrets: [], state: 'Ready' });
  });
});
