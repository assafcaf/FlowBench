import type { HarnessReadiness, MachineReadiness } from '@flowbench/contracts';
import type { WorkflowFile } from '@flowbench/schema';
import { describe, expect, it } from 'vitest';
import { libraryServers, machineDemand, validate } from '../../src/index.js';
import { load } from './helpers.js';

const at = '2026-12-06T10:00:00.000Z';
const harness = (h: string, o: Partial<HarnessReadiness> = {}): HarnessReadiness => ({ harness: h, command: `${h}-acp`, found: true, started: true, transports: { http: true, sse: true }, authMethods: [], signIn: 'signed-in', signInBy: 'agent', from: 'environment', checkedAt: at, ...o });
const ready = (o: Partial<MachineReadiness> = {}): MachineReadiness => ({ harnesses: [harness('claude')], secrets: [], programs: [], servers: [], checkedAt: at, ...o });

/** A step that needs a tracker, on Claude Code; the Jira plugin's server reads JIRA_TOKEN. */
function file(agentHarness?: string): WorkflowFile {
  const f = load('invalid/t9-needs-on-pi.json');
  const a = f.library.agents[0];
  if (a === undefined) throw new Error('the fixture has an agent');
  delete a.harness;
  if (agentHarness !== undefined) a.harness = agentHarness;
  const server = f.library.plugins?.[0]?.servers[0];
  if (server === undefined) throw new Error('the fixture has a server');
  server.headers = { Authorization: 'Bearer ${JIRA_TOKEN}' };
  return f;
}
const tracker = [{ capability: 'tracker', servers: ['atlassian'] }];

describe('a version checked against the machine it runs on (M1–M6, ADR-0046)', () => {
  it('adds nothing without a machine, nor on one that has everything', () => {
    expect(validate(file())).toEqual([]);
    expect(validate(file(), { machine: { readiness: ready({ secrets: [{ name: 'JIRA_TOKEN', present: true, from: 'setup' }] }), bindings: tracker } })).toEqual([]);
  });

  it('points a harness gap at the first step that runs on it, in the words the engine refuses a start with', () => {
    const out = validate(file(), { machine: { readiness: ready({ harnesses: [harness('claude', { signIn: 'signed-out' })] }) } });
    expect(out).toEqual([{ rule: 'M2', level: 'error', at: { workflow: 'ship', step: 'plan', pointer: '/workflows/0/steps/1/agent' }, message: 'Claude Code is not signed in where FlowBench runs it. Sign it in (docs/docker.md, "Sign in"), then check again in Settings › Runs.' }]);
    expect(validate(file('codex'), { machine: { readiness: ready() } }).filter((d) => d.rule.startsWith('M')).map((d) => [d.rule, d.level])).toEqual([['M1', 'error']]);
    const unknown = validate(file(), { machine: { readiness: ready({ harnesses: [harness('claude', { signIn: 'unknown', signInBy: 'none' })] }) } });
    expect(unknown.map((d) => [d.rule, d.level])).toEqual([['M3', 'warning']]);
  });

  it('judges a bound server by the machine\'s own definition when it has one, else the Library\'s, and points at its plugin', () => {
    const lib = validate(file(), { machine: { readiness: ready({ harnesses: [harness('claude', { transports: { http: false, sse: false } })] }), bindings: tracker } });
    expect(lib.map((d) => [d.rule, d.at])).toEqual([
      ['M4', { entity: { kind: 'plugin', name: 'jira' } }],
      ['M5', { entity: { kind: 'plugin', name: 'jira' } }],
    ]);
    // the machine runs its own local program for it: no token, but the program is missing
    const own = ready({ servers: [{ name: 'atlassian', transport: 'stdio', secrets: [], program: 'jira-mcp' }], programs: [{ command: 'jira-mcp', found: false }] });
    expect(validate(file(), { machine: { readiness: own, bindings: tracker } }).map((d) => d.rule)).toEqual(['M6']);
    expect(validate(file(), { machine: { readiness: ready(), bindings: [{ capability: 'tracker', servers: ['linear'] }] } }).map((d) => d.message)).toEqual(['The tracker this run binds is the tool server "linear", and neither this machine nor the Library defines it. Pick a plugin that provides tracker for this repository.']);
  });

  it('warns of a server only the machine defines: no step can be given it (M9, P13-2)', () => {
    const r = ready({ servers: [{ name: 'mock-tracker', transport: 'stdio', secrets: [], program: 'node' }, { name: 'atlassian', transport: 'http', secrets: [] }] });
    expect(validate(file(), { machine: { readiness: r } })).toEqual([{ rule: 'M9', level: 'warning', at: { workflow: 'ship' }, message: '"mock-tracker" is set on the engine but no Library plugin defines it, so no step can use it. Define it in the Library (Settings › Runs offers it), and the engine\'s entry replaces that definition when a step runs.' }]);
  });

  it('asks the machine for exactly the harnesses, secrets and programs a run would use', () => {
    expect(machineDemand(file(), { servers: [] }, tracker)).toEqual({
      demand: { harnesses: ['claude'], servers: [{ server: 'atlassian', usedBy: "the run's tracker", transport: 'http', harnesses: ['claude'], secrets: ['JIRA_TOKEN'] }] },
      undefinedServers: [],
    });
  });

  it('leaves a version with its own errors to them', () => {
    const f = file();
    const wf = f.workflows[0];
    if (wf === undefined) throw new Error('the fixture has a workflow');
    wf.connections = wf.connections.filter((c) => c.id !== 'c4');
    const out = validate(f, { machine: { readiness: ready({ harnesses: [] }) } });
    expect(out.some((d) => d.rule.startsWith('M'))).toBe(false);
  });
});

describe('the Library\'s servers as facts (ADR-0047, Settings › Runs)', () => {
  it('names each server once, with its plugin, its transport and the secrets it reads', () => {
    const f = file();
    expect(libraryServers(f)).toEqual([{ name: 'atlassian', plugin: f.library.plugins?.[0]?.name, transport: 'http', secrets: ['JIRA_TOKEN'], def: { transport: 'http', url: expect.any(String) as string, headers: expect.any(Object) as object } }]);
    expect(libraryServers({ ...f, library: { ...f.library, plugins: [] } })).toEqual([]);
  });
});
