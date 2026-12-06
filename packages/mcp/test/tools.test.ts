/** One block of tests per tool, through callTool (the same handler the server registers). */
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { RULES, workflowPorts } from '@flowbench/core';
import { STEP_FIELDS, TOOLS, callTool, serialize, type ToolResult } from '../src/index.js';
import { FIELD_DOCS } from '../src/fields.js';
import { RULE_HELP } from '../src/rulehelp.js';
import { MINIMAL_CALLS } from './build-minimal.js';

let cwd: string;
const F = 'wf.json';
const call = (tool: string, args: Record<string, unknown> = {}): ToolResult => callTool({ cwd }, tool, { file: F, ...args });
const ok = (tool: string, args: Record<string, unknown> = {}): ToolResult => {
  const r = call(tool, args);
  if (!r.ok) throw new Error(`${tool} refused: ${String(r.error)} ${JSON.stringify(r.diagnostics ?? '')}`);
  return r;
};
const text = (): string => readFileSync(join(cwd, F), 'utf8');
const doc = () => JSON.parse(text());
/** Build the minimal example up to (not including) the call at index `n`. */
const buildTo = (n = MINIMAL_CALLS.length, from = 0): void => {
  for (const [t, a] of MINIMAL_CALLS.slice(from, n)) ok(t, a);
};

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'fb-mcp-'));
});

describe('catalogue', () => {
  it('has every tool the brief names', () => {
    expect(TOOLS.map((t) => t.name).sort()).toEqual(
      [
        'get_schema', 'list_examples', 'get_example', 'new_workflow', 'describe', 'list_library', 'add_library_entry',
        'update_library_entry', 'remove_library_entry', 'set_harness', 'add_workflow', 'split_workflow', 'add_step', 'update_step',
        'remove_step', 'connect', 'disconnect', 'set_loop', 'validate', 'compile_preview', 'explain_rule', 'diff',
      ].sort(),
    );
  });
  it('get_schema returns the JSON Schema', () => {
    const r = callTool({ cwd }, 'get_schema');
    expect((r.schema as { $schema: string }).$schema).toContain('2020-12');
  });
  it('list_examples / get_example serve valid workflows', () => {
    const names = (callTool({ cwd }, 'list_examples').examples as Array<{ name: string }>).map((e) => e.name);
    expect(names).toEqual(['minimal', 'pad-like']);
    for (const n of names) {
      const ex = callTool({ cwd }, 'get_example', { name: n });
      writeFileSync(join(cwd, `${n}.json`), serialize(ex.workflow));
      expect(callTool({ cwd }, 'validate', { file: `${n}.json` }).errors).toBe(0);
    }
    expect(callTool({ cwd }, 'get_example', { name: 'nope' })).toMatchObject({ ok: false, validNames: names });
  });
  it('explains every rule and describes every block field', () => {
    for (const id of Object.keys(RULES)) expect(RULE_HELP, id).toHaveProperty(id);
    const part: Record<string, string> = { agent: 'agent-step', script: 'script-step', workflow: 'workflow-step' };
    for (const [k, fs] of Object.entries(STEP_FIELDS))
      for (const f of fs) expect(FIELD_DOCS[`${part[k] ?? k}.${f}`] ?? FIELD_DOCS[`step.${f}`], `${k}.${f}`).toBeDefined();
  });
  it('an unknown tool is refused with the list', () => {
    expect(callTool({ cwd }, 'nope')).toMatchObject({ ok: false });
  });
});

describe('new_workflow', () => {
  it('creates a trigger and an end joined by a hand-off of the request, and refuses to overwrite', () => {
    const r = ok('new_workflow', { name: 'demo' });
    // a Trigger and an End alone do nothing yet: not valid until a step goes between them (F31)
    expect(r).toMatchObject({ created: true, valid: false });
    expect(doc().workflows[0].steps.map((s: { kind: string }) => s.kind)).toEqual(['trigger', 'end']);
    expect(doc().workflows[0].steps[0].command).toBe('demo');
    expect(doc().workflows[0].connections).toEqual([{ id: 'start-done', kind: 'handoff', from: { step: 'start', port: 'request' }, to: { step: 'done', port: 'request' } }]);
    expect(call('new_workflow', { name: 'demo' })).toMatchObject({ ok: false });
    expect(ok('new_workflow', { name: 'again', overwrite: true }).ok).toBe(true);
    expect(doc().harness.name).toBe('again');
  });
  it('refuses a second Trigger in one workflow (C26)', () => {
    ok('new_workflow', { name: 'demo' });
    const r = call('add_step', { kind: 'trigger', name: 'Setup', fields: { on: 'manual', command: 'setup' } });
    expect(r).toMatchObject({ ok: false });
    expect(JSON.stringify(r)).toContain('a workflow starts at one');
  });
  it('refuses a name that is not a slug (S0) and writes nothing', () => {
    const r = call('new_workflow', { name: 'Not A Slug' });
    expect(r.ok).toBe(false);
    expect(String((r.diagnostics as string[])[0])).toContain('S0');
    expect(existsSync(join(cwd, F))).toBe(false);
  });
  it('a mutating tool on a missing file starts a blank one named after it', () => {
    const r = callTool({ cwd }, 'add_library_entry', { file: 'my-flow.workflow.json', kind: 'artifact', entry: { name: 'note', description: '', format: 'markdown' } });
    expect(r).toMatchObject({ ok: true, created: true });
    expect(JSON.parse(readFileSync(join(cwd, 'my-flow.workflow.json'), 'utf8')).harness.name).toBe('my-flow');
  });
});

describe('library tools', () => {
  beforeEach(() => buildTo(5));
  it('list_library lists by kind and by name', () => {
    const all = ok('list_library').library as Record<string, Array<{ name: string }>>;
    expect(all.artifacts!.map((a) => a.name)).toEqual(['request', 'change', 'report']);
    expect(ok('list_library', { kind: 'agent', name: 'coder' }).entry).toMatchObject({ name: 'coder', model: 'sonnet' });
    expect(call('list_library', { name: 'zzz' })).toMatchObject({ ok: false });
  });
  it('add_library_entry refuses duplicates and unknown references, listing valid names', () => {
    expect(call('add_library_entry', { kind: 'artifact', entry: { name: 'request' } })).toMatchObject({ ok: false });
    const r = call('add_library_entry', { kind: 'agent', entry: { name: 'x', description: '', system: '', skills: ['nope'] } });
    expect(r).toMatchObject({ ok: false, validNames: [] });
    expect(String(r.error)).toContain('add_library_entry');
    const r2 = call('add_library_entry', { kind: 'rule', entry: { name: 'r', text: 'Be kind.', appliesTo: ['ghost'] } });
    expect(r2).toMatchObject({ ok: false, validNames: ['coder'] });
  });
  it('add_library_entry fills required fields and refuses a bad shape (S0)', () => {
    ok('add_library_entry', { kind: 'skill', entry: { name: 'house-style' } });
    expect(doc().library.skills[0]).toEqual({ name: 'house-style', description: '', instructions: '' });
    const bad = call('add_library_entry', { kind: 'artifact', entry: { name: 'x', format: 'pdf' } });
    expect(bad.ok).toBe(false);
    expect(doc().library.artifacts).toHaveLength(3);
  });
  it('update_library_entry merges, removes with null and renames every reference', () => {
    ok('add_step', MINIMAL_CALLS[5]![1]);
    ok('update_library_entry', { kind: 'agent', name: 'coder', set: { model: 'opus', tools: null } });
    expect(doc().library.agents[0]).not.toHaveProperty('tools');
    expect(doc().library.agents[0].model).toBe('opus');
    ok('update_library_entry', { kind: 'agent', name: 'coder', set: { name: 'builder' } });
    expect(doc().workflows[0].steps.find((s: { id: string }) => s.id === 'code').agent).toBe('builder');
    ok('update_library_entry', { kind: 'artifact', name: 'change', set: { name: 'patch' } });
    expect(JSON.stringify(doc())).not.toContain('"artifact":"change"');
    expect(doc().workflows[0].steps.find((s: { id: string }) => s.id === 'code').outputs).toEqual([{ name: 'change', artifact: 'patch' }]);
  });
  it('remove_library_entry notes what still uses it', () => {
    ok('add_step', MINIMAL_CALLS[5]![1]);
    const r = ok('remove_library_entry', { kind: 'agent', name: 'coder' });
    expect(r.notes).toEqual(['Still named by step main › code: change or remove it.']);
    expect((r.diagnostics as string[]).some((d) => d.includes('F1'))).toBe(true);
  });
  it('remove_library_entry also notes blocks that had it through their agent or a rule for every agent', () => {
    ok('add_step', MINIMAL_CALLS[5]![1]);
    ok('add_library_entry', { kind: 'rule', entry: { name: 'be-brief', text: 'Be brief.' } });
    const r = ok('remove_library_entry', { kind: 'rule', name: 'be-brief' });
    expect(r.notes).toEqual(['Was used by step main › code (applies to every agent).']);
  });
});

describe('set_harness and add_workflow', () => {
  beforeEach(() => buildTo(1));
  it('sets meta and upserts params', () => {
    ok('set_harness', { version: '0.2.0', namespace: 'fb-', params: [{ name: 'test_command', description: 'Tests', scope: 'target', value: 'npm test' }] });
    ok('set_harness', { params: [{ name: 'test_command', description: 'Runs tests', scope: 'target' }], namespace: null });
    expect(doc().harness).toMatchObject({ version: '0.2.0' });
    expect(doc().harness).not.toHaveProperty('namespace');
    expect(doc().params).toEqual([{ name: 'test_command', description: 'Runs tests', scope: 'target', value: 'npm test' }]);
    expect(call('set_harness', { version: 'v1' }).ok).toBe(false);
  });
  it('adds a nested workflow a workflow block can run; its ports come from that workflow (ADR-0052)', () => {
    ok('add_library_entry', { kind: 'artifact', entry: { name: 'plan', description: '', format: 'markdown' } });
    expect(ok('add_workflow', { name: 'Build' }).workflow).toBe('build');
    ok('update_step', { workflow: 'build', step: 'start', set: { outputs: [{ name: 'plan', artifact: 'plan' }] } });
    ok('add_step', { kind: 'workflow', name: 'Build it', fields: { workflow: 'build' } });
    const shown = () => workflowPorts(doc().workflows[0], doc()).get('build-it');
    expect(shown()?.inputs.map((p) => [p.name, p.artifact])).toEqual([['plan', 'plan']]);
    ok('connect', { workflow: 'build', from: 'start.plan', to: 'done.plan' });
    expect(shown()?.outputs.map((p) => [p.name, p.artifact])).toEqual([['plan', 'plan']]);
    expect(doc().workflows[0].steps.find((s: { id: string }) => s.id === 'build-it').inputs).toBeUndefined();
    expect(call('add_step', { kind: 'workflow', name: 'X', fields: { workflow: 'ghost' } })).toMatchObject({ ok: false, validNames: ['build'] });
  });
});

describe('split_workflow and the structure in describe', () => {
  const FIX = join(import.meta.dirname, '../../../fixtures/invalid/c26-two-triggers.json');
  beforeEach(() => writeFileSync(join(cwd, F), readFileSync(FIX, 'utf8')));
  it('moves a second Trigger into its own workflow, keeping its command', () => {
    expect(String(ok('describe').summary)).toContain('ship "Ship a ticket" (main) /start /setup (2 Triggers)');
    const r = ok('split_workflow', { workflow: 'ship', trigger: 'setup' });
    expect(r).toMatchObject({ workflow: 'setup', moved: ['setup', 'prepare', 'ready'], shared: [], cut: [], errors: 0 });
    expect(doc().workflows.map((w: { id: string }) => w.id)).toEqual(['ship', 'setup']);
    const s = String(ok('describe').summary);
    expect(s).toContain('Started workflows (each is a slash command):\n    ship "Ship a ticket" (main) /start\n    setup "Setup" /setup');
    expect(s).toContain('Sub-workflows (run only as a block): (none)');
  });
  it('refuses a step that is not a Trigger, with the Triggers to pick from', () => {
    expect(call('split_workflow', { workflow: 'ship', trigger: 'plan' })).toMatchObject({ ok: false, validNames: ['start', 'setup'] });
  });
});

describe('steps', () => {
  beforeEach(() => buildTo(5));
  it('add_step slugs the id, keeps Ends last and refuses unknown names with the valid list', () => {
    expect(ok('add_step', MINIMAL_CALLS[5]![1]).step).toBe('code');
    expect(doc().workflows[0].steps.map((s: { id: string }) => s.id)).toEqual(['start', 'code', 'done']);
    expect(call('add_step', { kind: 'agent', name: 'Plan', agent: 'planer', task: '' })).toMatchObject({ ok: false, validNames: ['coder'] });
    expect(call('add_step', { kind: 'check', name: 'T', script: 'nope' })).toMatchObject({ ok: false, validNames: ['run-tests'] });
    expect(call('add_step', { kind: 'agent', name: 'P', agent: 'coder', inputs: [{ name: 'x', artifact: 'nope' }] })).toMatchObject({ ok: false, validNames: ['request', 'change', 'report'] });
    expect(call('add_step', { kind: 'agent', name: 'Code', id: 'code', agent: 'coder' })).toMatchObject({ ok: false });
  });
  it('add_step refuses fields the kind does not take', () => {
    const r = call('add_step', { kind: 'check', name: 'T', script: 'run-tests', inputs: [{ name: 'in' }] });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('fixed ports');
    expect(call('add_step', { kind: 'gate', name: 'G', fields: { agent: 'coder' } }).ok).toBe(false);
  });
  it('add_step keeps a complete layout complete and leaves other positions alone', () => {
    const d = doc();
    d.workflows[0].layout = { positions: { start: { x: 0, y: 40 }, done: { x: 300, y: 40 } } };
    writeFileSync(join(cwd, F), serialize(d));
    ok('add_step', MINIMAL_CALLS[5]![1]);
    expect(doc().workflows[0].layout.positions).toEqual({ start: { x: 0, y: 40 }, done: { x: 300, y: 40 }, code: { x: 540, y: 40 } });
    ok('add_step', { kind: 'gate', name: 'Ok', question: '?', position: { x: 10.4, y: 20.6 } });
    expect(doc().workflows[0].layout.positions.ok).toEqual({ x: 10, y: 21 });
  });
  it('update_step merges, renames everywhere, and refuses a kind change', () => {
    buildTo(MINIMAL_CALLS.length, 5);
    ok('update_step', { step: 'code', set: { id: 'implement', task: 'Do it.' } });
    const d = doc().workflows[0];
    expect(d.connections.filter((c: { to: { step: string } }) => c.to.step === 'implement')).toHaveLength(3);
    expect(JSON.stringify(d)).not.toContain('"code"');
    expect(call('update_step', { step: 'implement', set: { kind: 'gate' } }).ok).toBe(false);
    expect(call('update_step', { step: 'ghost', set: {} })).toMatchObject({ ok: false, validNames: ['start', 'implement', 'tests', 'approve', 'done'] });
    ok('update_step', { step: 'implement', set: { description: null } });
    expect(call('update_step', { step: 'implement', set: { doneWhen: [{ text: 't', judgedBy: 'implement' }] } })).toMatchObject({ ok: false, validNames: ['tests', 'approve'] });
    // A judge may be named before it is added: a note now, F1 until it exists.
    const r = ok('update_step', { step: 'implement', set: { doneWhen: [{ text: 'Reviewed', judgedBy: 'review' }] } });
    expect(r.notes).toEqual(['"review" (judge of "implement") is not in "main" yet: add a check or gate with that id, after "implement".']);
    expect((r.diagnostics as string[]).some((d) => d.includes('F1'))).toBe(true);
  });
  it('update_step sets and clears what an agent step needs', () => {
    buildTo(MINIMAL_CALLS.length, 5);
    ok('update_step', { step: 'code', set: { needs: ['tracker'] } });
    expect(doc().workflows[0].steps.find((s: { id: string }) => s.id === 'code').needs).toEqual(['tracker']);
    ok('update_step', { step: 'code', set: { needs: [{ capability: 'tracker', optional: true }] } });
    expect(doc().workflows[0].steps.find((s: { id: string }) => s.id === 'code').needs).toEqual([{ capability: 'tracker', optional: true }]);
    ok('update_step', { step: 'code', set: { needs: null } });
    expect(doc().workflows[0].steps.find((s: { id: string }) => s.id === 'code').needs).toBeUndefined();
  });
  it('remove_step drops its connections and references', () => {
    buildTo(MINIMAL_CALLS.length, 5);
    const r = ok('remove_step', { step: 'tests' });
    expect(r.did).toContain('c2, c3, c4');
    expect(doc().workflows[0].steps.find((s: { id: string }) => s.id === 'code').doneWhen).toEqual([{ text: 'The tests pass' }, { text: 'A human approves the change', judgedBy: 'approve' }]);
    expect(r.valid).toBe(false);
  });
});

describe('connections', () => {
  beforeEach(() => {
    buildTo(6);
    ok('add_step', { kind: 'check', name: 'Tests pass?', id: 'tests', script: 'run-tests' });
    ok('add_step', { kind: 'gate', name: 'Approve change', id: 'approve', question: 'Ship this change?' });
  });
  it('connect creates missing ports typed from the other end, or refuses with the ports', () => {
    ok('update_step', { step: 'start', set: { outputs: [] } });
    const r = ok('connect', { from: 'start.request', to: 'code.request' });
    expect(r.notes).toEqual(['Added output "request" (request) to "start".']);
    expect(r.did).toBe('Connected start.request → code.request (handoff, id "c1"); added output "request" (request) to "start".');
    expect(r.connection).toBe('c1');
    expect(call('connect', { from: 'start.request', to: 'code.request' })).toMatchObject({ ok: false });
    expect(call('connect', { from: 'code.change', to: 'tests.input' })).toMatchObject({ ok: false, validNames: ['in'] });
    expect(call('connect', { from: 'tests.maybe', to: 'approve.change' })).toMatchObject({ ok: false, validNames: ['pass', 'fail'] });
    expect(call('connect', { from: 'code.extra', to: 'approve.extra' })).toMatchObject({ ok: false, validNames: ['request', 'change', 'report'] });
    expect(ok('connect', { from: 'code.extra', to: 'approve.extra', artifact: 'report' }).notes).toHaveLength(2);
  });
  it('connect names a new input after the artifact it carries, not the sender port', () => {
    ok('connect', { from: 'code', to: 'tests' });
    ok('connect', { from: 'tests.pass', to: 'approve' });
    const r = ok('connect', { from: 'approve.approve', to: 'done' });
    expect(doc().workflows[0].connections.at(-1)).toMatchObject({ to: { step: 'done', port: 'change' } });
    expect(r.did).toContain('added input "change" (change) to "done"');
    // The new workflow's starting hand-off start → done was a placeholder: it goes, with its End input.
    expect(r.did).toContain('Removed the starting hand-off start.request → done.request');
    expect(doc().workflows[0].connections.some((c: { id: string }) => c.id === 'start-done')).toBe(false);
    expect(doc().workflows[0].steps.find((s: { id: string }) => s.id === 'done').inputs).toEqual([{ name: 'change', artifact: 'change' }]);
  });
  it('a multi-word gate decision ("not-merged") is a port the tools connect', () => {
    ok('update_step', { step: 'approve', set: { decisions: ['merged', 'not-merged'] } });
    ok('connect', { from: 'code', to: 'tests' });
    ok('connect', { from: 'tests.pass', to: 'approve' });
    ok('connect', { from: 'approve.merged', to: 'done' });
    ok('connect', { from: 'approve.not-merged', to: 'code', kind: 'loop', maxAttempts: 2 });
    expect(doc().workflows[0].connections.at(-1)).toMatchObject({ kind: 'loop', from: { step: 'approve', port: 'not-merged' } });
    expect(call('connect', { from: 'approve.not_merged', to: 'code', kind: 'loop', maxAttempts: 2 })).toMatchObject({ ok: false, validNames: ['merged', 'not-merged'] });
  });
  it('connect picks the one input of the carried type', () => {
    ok('update_step', { step: 'code', set: { inputs: [{ name: 'request', artifact: 'request' }, { name: 'notes', artifact: 'report', required: false }] } });
    ok('connect', { from: 'code', to: 'tests' });
    ok('connect', { from: 'tests.fail', to: 'code', kind: 'loop', maxAttempts: 2 });
    expect(doc().workflows[0].connections.at(-1)).toMatchObject({ to: { step: 'code', port: 'notes' } });
  });
  it('add_step can connect the new block in the same call', () => {
    const r = ok('add_step', { kind: 'end', name: 'Shipped', connectFrom: 'code.change' });
    expect(r.did).toContain('connected code.change → shipped.change');
    expect(doc().workflows[0].steps.find((s: { id: string }) => s.id === 'shipped').inputs).toEqual([{ name: 'change', artifact: 'change' }]);
  });
  it('edits return only new or changed diagnostics unless allDiagnostics', () => {
    ok('connect', { from: 'code', to: 'tests' });
    const r = ok('connect', { from: 'tests.pass', to: 'approve' });
    expect(r.diagnosticsShown).toBe('new');
    expect(r.resolved).toBeGreaterThan(0);
    expect((r.diagnostics as string[]).length).toBeLessThan(Number(r.errors) + Number(r.warnings));
    const all = ok('update_step', { step: 'code', set: { task: 'Do it.' }, allDiagnostics: true });
    expect(all).toMatchObject({ diagnosticsShown: 'all' });
    expect((all.diagnostics as string[]).length).toBe(Number(all.errors) + Number(all.warnings));
  });
  it('connect fills a side with exactly one port, and checks kind-only fields', () => {
    expect(ok('connect', { from: 'code', to: 'tests' }).connection).toBe('c1');
    expect(doc().workflows[0].connections[1]).toEqual({ id: 'c1', kind: 'handoff', from: { step: 'code', port: 'change' }, to: { step: 'tests', port: 'in' } });
    expect(call('connect', { from: 'tests.fail', to: 'code.request', kind: 'loop' }).ok).toBe(false);
    expect(call('connect', { from: 'tests.pass', to: 'approve.change', maxAttempts: 2 }).ok).toBe(false);
    expect(call('connect', { from: 'start', to: 'code', kind: 'after' }).ok).toBe(true);
    expect(call('connect', { from: 'start.x', to: 'code', kind: 'after' }).ok).toBe(false);
  });
  it('a loop from an agent step is allowed while building, and reported (C1)', () => {
    ok('connect', { from: 'code', to: 'tests' });
    const r = ok('connect', { from: 'code.change', to: 'code.request', kind: 'loop', maxAttempts: 2 });
    expect((r.diagnostics as string[]).some((d) => d.includes('C1'))).toBe(true);
  });
  it('set_loop converts a connection, tunes it, and adds one', () => {
    ok('connect', { from: 'code', to: 'tests' });
    ok('connect', { from: 'tests.fail', to: 'code.request', kind: 'loop', maxAttempts: 1 });
    ok('set_loop', { id: 'c2', maxAttempts: 4, onExhausted: 'done' });
    const c2 = () => doc().workflows[0].connections.find((c: { id: string }) => c.id === 'c2');
    expect(c2()).toMatchObject({ kind: 'loop', maxAttempts: 4, onExhausted: 'done' });
    ok('set_loop', { from: 'tests.fail', to: 'code', maxAttempts: 5, onExhausted: null });
    expect(c2()).not.toHaveProperty('onExhausted');
    expect(ok('set_loop', { from: 'approve.reject', to: 'code.request', maxAttempts: 2 }).connection).toBe('c3');
    expect(call('set_loop', { connection: 'zz', maxAttempts: 2 })).toMatchObject({ ok: false, validNames: ['start-done', 'c1', 'c2', 'c3'] });
    const r = ok('set_loop', { connection: 'c1', maxAttempts: 25 });
    expect(r.notes).toEqual(['Connection "c1" was a handoff; it is a loop now.']);
    expect((r.diagnostics as string[]).some((d) => d.includes('C2'))).toBe(true);
  });
  it('disconnect by id or by ends', () => {
    ok('connect', { from: 'code', to: 'tests' });
    ok('connect', { from: 'start.request', to: 'code.request' });
    expect(ok('disconnect', { from: 'code', to: 'tests' }).did).toContain('c1');
    expect(ok('disconnect', { id: 'c2' }).ok).toBe(true);
    expect(call('disconnect', { connection: 'c2' }).ok).toBe(false);
    expect(call('disconnect', {}).ok).toBe(false);
  });
});

describe('read-only tools', () => {
  beforeEach(() => buildTo());
  it('describe shows sub-workflows under the workflows that use them', () => {
    ok('add_workflow', { name: 'Build' });
    ok('add_step', { kind: 'workflow', name: 'Build it', fields: { workflow: 'build' } });
    const s = String(ok('describe').summary);
    expect(s).toMatch(/\(main\) \/review-loop\n {6}↳ build "Build" as block build-it\n/);
    expect(s).toContain('Sub-workflows (run only as a block):\n    build "Build"');
  });
  it('describe summarises steps, ports, connections and checks', () => {
    const s = String(ok('describe').summary);
    expect(s).toContain('tests · check "Tests pass?" script=run-tests  in: in:change  out: pass:change fail:report');
    expect(s).toContain('c4 loop tests.fail → code.request (max 3)');
    expect(s).toContain('Checks: 0 errors, 0 warnings');
  });
  it('describe and validate report a file that does not parse', () => {
    writeFileSync(join(cwd, F), '{"format": "flowbench.workflow/v1"}\n');
    expect(ok('describe').valid).toBe(false);
    expect(ok('validate').diagnostics).not.toHaveLength(0);
    writeFileSync(join(cwd, F), 'nope');
    expect(call('validate')).toMatchObject({ ok: false });
    expect(call('add_step', { kind: 'end', name: 'x' })).toMatchObject({ ok: false });
  });
  it('validate gives CLI-shaped diagnostics', () => {
    ok('disconnect', { connection: 'c6' });
    const r = ok('validate');
    expect(r.valid).toBe(false);
    expect((r.details as Array<{ rule: string }>).map((d) => d.rule)).toContain('C22');
    expect((r.diagnostics as string[])[0]).toMatch(/^ERROR +C22 main › approve\.reject: /);
  });
  it('compile_preview lists files with the hash and returns content on request', () => {
    const r = ok('compile_preview', { content: ['payload/claude/agents/coder.md'] });
    expect(r.hash).toMatch(/^[0-9a-f]{64}$/);
    expect((r.files as Array<{ path: string }>).map((f) => f.path)).toContain('payload/claude/agents/coder.md');
    expect((r.content as Record<string, string>)['payload/claude/agents/coder.md']).toContain('name: coder');
    expect(call('compile_preview', { content: ['nope'] }).ok).toBe(false);
    ok('disconnect', { connection: 'c6' });
    expect(call('compile_preview')).toMatchObject({ ok: false, valid: false });
  });
  it('explain_rule and get_schema field descriptions', () => {
    expect(callTool({ cwd }, 'explain_rule', { id: 'c22' })).toMatchObject({ ok: true, id: 'C22', level: 'error' });
    expect(callTool({ cwd }, 'explain_rule', { id: 'X9' })).toMatchObject({ ok: false });
    expect((callTool({ cwd }, 'get_schema', { part: 'connection' }).fields as Record<string, string>)['connection.forEach']).toContain('OUTPUT PORT');
  });
  it('diff against another workflow', () => {
    writeFileSync(join(cwd, 'before.json'), text());
    expect(ok('diff', { against: 'before.json' })).toMatchObject({ same: true });
    ok('update_step', { step: 'code', set: { task: 'Something else.' } });
    const r = ok('diff', { against: 'before.json' });
    expect(r.same).toBe(false);
    expect(r.changes).toContain('~ payload/flowbench/manifest.json → .flowbench/manifest.json');
  });
});

describe('writes', () => {
  it('are atomic (no temp files left) and in the web app format', () => {
    buildTo();
    expect(readdirSync(cwd)).toEqual([F]);
    expect(text()).toBe(JSON.stringify(doc(), null, 2) + '\n');
  });
  it('keep key order and unknown-to-the-tool bytes of untouched parts', () => {
    writeFileSync(join(cwd, F), readFileSync(new URL('../../../fixtures/pad-like/workflow.json', import.meta.url), 'utf8'));
    const before = text();
    ok('update_step', { step: 'plan', set: { task: 'Plan it.' } });
    const a = before.split('\n');
    const b = text().split('\n');
    expect(b.length).toBe(a.length);
    expect(a.filter((l, i) => l !== b[i])).toHaveLength(1);
  });
});
