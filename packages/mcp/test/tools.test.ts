/** One block of tests per tool, through callTool (the same handler the server registers). */
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { TOOLS, callTool, serialize, type ToolResult } from '../src/index.js';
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
        'update_library_entry', 'remove_library_entry', 'set_harness', 'add_workflow', 'add_step', 'update_step',
        'remove_step', 'connect', 'disconnect', 'set_loop', 'validate', 'compile_preview', 'diff',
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
    expect(callTool({ cwd }, 'get_example', { name: 'nope' })).toMatchObject({ ok: false, valid: names });
  });
  it('an unknown tool is refused with the list', () => {
    expect(callTool({ cwd }, 'nope')).toMatchObject({ ok: false });
  });
});

describe('new_workflow', () => {
  it('creates a trigger and an end, and refuses to overwrite', () => {
    const r = ok('new_workflow', { name: 'demo' });
    expect(r).toMatchObject({ created: true, valid: false });
    expect(doc().workflows[0].steps.map((s: { kind: string }) => s.kind)).toEqual(['trigger', 'end']);
    expect(doc().workflows[0].steps[0].command).toBe('demo');
    expect(call('new_workflow', { name: 'demo' })).toMatchObject({ ok: false });
    expect(ok('new_workflow', { name: 'again', overwrite: true }).ok).toBe(true);
    expect(doc().harness.name).toBe('again');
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
  beforeEach(() => buildTo(6));
  it('list_library lists by kind and by name', () => {
    const all = ok('list_library').library as Record<string, Array<{ name: string }>>;
    expect(all.artifacts!.map((a) => a.name)).toEqual(['request', 'change', 'report']);
    expect(ok('list_library', { kind: 'agent', name: 'coder' }).entry).toMatchObject({ name: 'coder', model: 'sonnet' });
    expect(call('list_library', { name: 'zzz' })).toMatchObject({ ok: false });
  });
  it('add_library_entry refuses duplicates and unknown references, listing valid names', () => {
    expect(call('add_library_entry', { kind: 'artifact', entry: { name: 'request' } })).toMatchObject({ ok: false });
    const r = call('add_library_entry', { kind: 'agent', entry: { name: 'x', description: '', system: '', skills: ['nope'] } });
    expect(r).toMatchObject({ ok: false, valid: [] });
    expect(String(r.error)).toContain('add_library_entry');
    const r2 = call('add_library_entry', { kind: 'rule', entry: { name: 'r', text: 'Be kind.', appliesTo: ['ghost'] } });
    expect(r2).toMatchObject({ ok: false, valid: ['coder'] });
  });
  it('add_library_entry fills required fields and refuses a bad shape (S0)', () => {
    ok('add_library_entry', { kind: 'skill', entry: { name: 'house-style' } });
    expect(doc().library.skills[0]).toEqual({ name: 'house-style', description: '', instructions: '' });
    const bad = call('add_library_entry', { kind: 'artifact', entry: { name: 'x', format: 'pdf' } });
    expect(bad.ok).toBe(false);
    expect(doc().library.artifacts).toHaveLength(3);
  });
  it('update_library_entry merges, removes with null and renames every reference', () => {
    ok('add_step', MINIMAL_CALLS[6]![1]);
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
    ok('add_step', MINIMAL_CALLS[6]![1]);
    const r = ok('remove_library_entry', { kind: 'agent', name: 'coder' });
    expect(r.notes).toEqual(['Still named by step main › code: change or remove it.']);
    expect((r.diagnostics as string[]).some((d) => d.includes('F1'))).toBe(true);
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
  it('adds a nested workflow a workflow block can run, with synced ports', () => {
    ok('add_library_entry', { kind: 'artifact', entry: { name: 'plan', description: '', format: 'markdown' } });
    expect(ok('add_workflow', { name: 'Build' }).workflow).toBe('build');
    ok('update_step', { workflow: 'build', step: 'start', set: { outputs: [{ name: 'plan', artifact: 'plan' }] } });
    ok('add_step', { kind: 'workflow', name: 'Build it', fields: { workflow: 'build' } });
    expect(doc().workflows[0].steps.find((s: { id: string }) => s.id === 'build-it').inputs).toEqual([{ name: 'plan', artifact: 'plan' }]);
    ok('connect', { workflow: 'build', from: 'start.plan', to: 'done.plan' });
    expect(doc().workflows[0].steps.find((s: { id: string }) => s.id === 'build-it').outputs).toEqual([{ name: 'plan', artifact: 'plan' }]);
    expect(call('add_step', { kind: 'workflow', name: 'X', fields: { workflow: 'ghost' } })).toMatchObject({ ok: false, valid: ['build'] });
  });
});

describe('steps', () => {
  beforeEach(() => buildTo(6));
  it('add_step slugs the id, keeps Ends last and refuses unknown names with the valid list', () => {
    expect(ok('add_step', MINIMAL_CALLS[6]![1]).step).toBe('code');
    expect(doc().workflows[0].steps.map((s: { id: string }) => s.id)).toEqual(['start', 'code', 'done']);
    expect(call('add_step', { kind: 'agent', name: 'Plan', agent: 'planer', task: '' })).toMatchObject({ ok: false, valid: ['coder'] });
    expect(call('add_step', { kind: 'check', name: 'T', script: 'nope' })).toMatchObject({ ok: false, valid: ['run-tests'] });
    expect(call('add_step', { kind: 'agent', name: 'P', agent: 'coder', inputs: [{ name: 'x', artifact: 'nope' }] })).toMatchObject({ ok: false, valid: ['request', 'change', 'report'] });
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
    ok('add_step', MINIMAL_CALLS[6]![1]);
    expect(doc().workflows[0].layout.positions).toEqual({ start: { x: 0, y: 40 }, done: { x: 300, y: 40 }, code: { x: 540, y: 40 } });
    ok('add_step', { kind: 'gate', name: 'Ok', question: '?', position: { x: 10.4, y: 20.6 } });
    expect(doc().workflows[0].layout.positions.ok).toEqual({ x: 10, y: 21 });
  });
  it('update_step merges, renames everywhere, and refuses a kind change', () => {
    buildTo(MINIMAL_CALLS.length, 6);
    ok('update_step', { step: 'code', set: { id: 'implement', task: 'Do it.' } });
    const d = doc().workflows[0];
    expect(d.connections.filter((c: { to: { step: string } }) => c.to.step === 'implement')).toHaveLength(3);
    expect(JSON.stringify(d)).not.toContain('"code"');
    expect(call('update_step', { step: 'implement', set: { kind: 'gate' } }).ok).toBe(false);
    expect(call('update_step', { step: 'ghost', set: {} })).toMatchObject({ ok: false, valid: ['start', 'implement', 'tests', 'approve', 'done'] });
    ok('update_step', { step: 'implement', set: { description: null } });
    expect(call('update_step', { step: 'implement', set: { doneWhen: [{ text: 't', judgedBy: 'implement' }] } })).toMatchObject({ ok: false, valid: ['tests', 'approve'] });
  });
  it('remove_step drops its connections and references', () => {
    buildTo(MINIMAL_CALLS.length, 6);
    const r = ok('remove_step', { step: 'tests' });
    expect(r.did).toContain('c2, c3, c4');
    expect(doc().workflows[0].steps.find((s: { id: string }) => s.id === 'code').doneWhen).toEqual([{ text: 'The tests pass' }, { text: 'A human approves the change', judgedBy: 'approve' }]);
    expect(r.valid).toBe(false);
  });
});

describe('connections', () => {
  beforeEach(() => buildTo(9));
  it('connect creates missing ports typed from the other end, or refuses with the ports', () => {
    const r = ok('connect', { from: 'start.request', to: 'code.request' });
    expect(r.notes).toEqual(['Added output "request" (request) to "start".']);
    expect(r.connection).toBe('c1');
    expect(call('connect', { from: 'start.request', to: 'code.request' })).toMatchObject({ ok: false });
    expect(call('connect', { from: 'code.change', to: 'tests.input' })).toMatchObject({ ok: false, valid: ['in'] });
    expect(call('connect', { from: 'tests.maybe', to: 'approve.change' })).toMatchObject({ ok: false, valid: ['pass', 'fail'] });
    expect(call('connect', { from: 'code.extra', to: 'approve.extra' })).toMatchObject({ ok: false, valid: ['request', 'change', 'report'] });
    expect(ok('connect', { from: 'code.extra', to: 'approve.extra', artifact: 'report' }).notes).toHaveLength(2);
  });
  it('connect fills a side with exactly one port, and checks kind-only fields', () => {
    expect(ok('connect', { from: 'code', to: 'tests' }).connection).toBe('c1');
    expect(doc().workflows[0].connections[0]).toEqual({ id: 'c1', kind: 'handoff', from: { step: 'code', port: 'change' }, to: { step: 'tests', port: 'in' } });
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
    ok('set_loop', { connection: 'c2', maxAttempts: 4, onExhausted: 'done' });
    expect(doc().workflows[0].connections[1]).toMatchObject({ kind: 'loop', maxAttempts: 4, onExhausted: 'done' });
    ok('set_loop', { from: 'tests.fail', to: 'code', maxAttempts: 5, onExhausted: null });
    expect(doc().workflows[0].connections[1]).not.toHaveProperty('onExhausted');
    expect(ok('set_loop', { from: 'approve.reject', to: 'code.request', maxAttempts: 2 }).connection).toBe('c3');
    expect(call('set_loop', { connection: 'zz', maxAttempts: 2 })).toMatchObject({ ok: false, valid: ['c1', 'c2', 'c3'] });
    const r = ok('set_loop', { connection: 'c1', maxAttempts: 25 });
    expect(r.notes).toEqual(['Connection "c1" was a handoff; it is a loop now.']);
    expect((r.diagnostics as string[]).some((d) => d.includes('C2'))).toBe(true);
  });
  it('disconnect by id or by ends', () => {
    ok('connect', { from: 'code', to: 'tests' });
    ok('connect', { from: 'start.request', to: 'code.request' });
    expect(ok('disconnect', { from: 'code', to: 'tests' }).did).toContain('c1');
    expect(ok('disconnect', { connection: 'c2' }).ok).toBe(true);
    expect(call('disconnect', { connection: 'c2' }).ok).toBe(false);
    expect(call('disconnect', {}).ok).toBe(false);
  });
});

describe('read-only tools', () => {
  beforeEach(() => buildTo());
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
    expect((r.files as Array<{ path: string }>).map((f) => f.path)).toContain('payload/claude/skills/review-loop/SKILL.md');
    expect((r.content as Record<string, string>)['payload/claude/agents/coder.md']).toContain('name: coder');
    expect(call('compile_preview', { content: ['nope'] }).ok).toBe(false);
    ok('disconnect', { connection: 'c6' });
    expect(call('compile_preview')).toMatchObject({ ok: false, valid: false });
  });
  it('diff against another workflow', () => {
    writeFileSync(join(cwd, 'before.json'), text());
    expect(ok('diff', { against: 'before.json' })).toMatchObject({ same: true });
    ok('update_step', { step: 'code', set: { task: 'Something else.' } });
    const r = ok('diff', { against: 'before.json' });
    expect(r.same).toBe(false);
    expect(r.changes).toContain('~ payload/claude/flowbench/jobs/main/code.md → .claude/flowbench/jobs/main/code.md');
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
