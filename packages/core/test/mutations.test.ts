/**
 * The compiler's invariants over seeded edits of the repository's workflows. Each edit is one a
 * person could make in the designer (wire two agents as peers, drop a connection, point a port at
 * nothing, add a skill, a plugin, a parameter, a loop…), so the result may be valid or not. Whatever
 * it is, the compiler must:
 *
 * - answer, never throw;
 * - compile exactly when validation finds no error, and plan exactly when it compiles;
 * - give the same bytes for the same file whatever its key order;
 * - prove the tree it gives (sorted, each sha256 its content's, the tree hash over the files);
 * - describe every diagnostic in one line that names its rule.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AgentStep, Connection, Step, Workflow, WorkflowFile } from '@flowbench/schema';
import { parseWorkflow } from '@flowbench/schema';
import { compile, diagnosticLine, digestOf, digestText, entriesOf, hasErrors, runPlan, searchWorkflows, sha256Hex, validateWorkflow } from '../src/index.js';
import { treeHash } from '../src/compile/index.js';
import { must } from '../src/fault.js';
import { COMPILER_VERSION, KIT_STUB } from './kit-stub.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const BASES = [
  'fixtures/pad-like/workflow.json',
  'fixtures/pad-like/workflow.targets.json',
  'examples/dogfood/feature.workflow.json',
  'examples/dogfood/copies.workflow.json',
  'examples/dogfood/stress.workflow.json',
  'tests/scenarios/workflows/fruit-note.json',
  'tests/scenarios/workflows/doc-pass-v2.json',
  'fixtures/generated/wide-1.json',
  'fixtures/generated/deep-2.json',
  'fixtures/generated/chatty-1.json',
  'fixtures/generated/loopy-3.json',
  'fixtures/generated/worktrees-2.json',
];
const texts = new Map(BASES.map((rel) => [rel, readFileSync(join(ROOT, rel), 'utf8')]));
const load = (rel: string): WorkflowFile => JSON.parse(must(texts.get(rel), rel)) as WorkflowFile;

/** A small seeded generator (mulberry32), so every case is the same on every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rand = () => number;
const pick = <T>(r: Rand, xs: readonly T[]): T | undefined => xs[Math.floor(r() * xs.length)];
const agentsOf = (w: Workflow): AgentStep[] => w.steps.filter((s): s is AgentStep => s.kind === 'agent');
const anyWf = (f: WorkflowFile, r: Rand): Workflow => must(pick(r, f.workflows), 'a workflow');

/** An edit: changes the file in place, and says false when it does not apply to it. */
type Edit = (f: WorkflowFile, r: Rand) => boolean;

const EDITS: Record<string, Edit> = {
  'two agents become peers': (f, r) => {
    const w = anyWf(f, r);
    const [a, b] = [pick(r, agentsOf(w)), pick(r, agentsOf(w))];
    if (!a || !b) return false;
    a.peers = [...(a.peers ?? []), b.id];
    return true;
  },
  'an agent names a step that is not an agent as its peer': (f, r) => {
    const w = anyWf(f, r);
    const a = pick(r, agentsOf(w));
    const other = pick(r, w.steps.filter((s) => s.kind !== 'agent'));
    if (!a || !other) return false;
    a.peers = [other.id, 'ghost'];
    return true;
  },
  'a connection is dropped': (f, r) => {
    const w = anyWf(f, r);
    if (!w.connections.length) return false;
    w.connections.splice(Math.floor(r() * w.connections.length), 1);
    return true;
  },
  'a connection points at a port that does not exist': (f, r) => {
    const c = pick(r, anyWf(f, r).connections);
    if (!c) return false;
    if (r() < 0.5) c.to = { ...c.to, port: 'ghost' };
    else c.from = { ...c.from, port: 'ghost' };
    return true;
  },
  'a connection starts at a step that does not exist': (f, r) => {
    const c = pick(r, anyWf(f, r).connections);
    if (!c) return false;
    if (r() < 0.5) c.from = { step: 'ghost' };
    else c.to = { step: 'ghost' };
    return true;
  },
  'a connection is doubled': (f, r) => {
    const w = anyWf(f, r);
    const c = pick(r, w.connections);
    if (!c) return false;
    w.connections.push({ ...c, id: `${c.id}-again` });
    return true;
  },
  'a step uses a skill and a rule (one of them unknown)': (f, r) => {
    const a = pick(r, agentsOf(anyWf(f, r)));
    if (!a) return false;
    a.skills = [...(a.skills ?? []), pick(r, f.library.skills)?.name ?? 'ghost-skill'];
    a.rules = [...(a.rules ?? []), r() < 0.5 ? (pick(r, f.library.rules)?.name ?? 'ghost-rule') : 'ghost-rule'];
    return true;
  },
  'an artifact becomes JSON with its own path': (f, r) => {
    const t = pick(r, f.library.artifacts);
    if (!t) return false;
    t.format = 'json';
    t.path = r() < 0.5 ? '.work/runs/{run}/{step}-' + t.name + '.json' : '.work/runs/{run}/' + t.name + '-{item}.json';
    if (r() < 0.5) t.items = 'items';
    return true;
  },
  'a script writes its outputs to files': (f, r) => {
    const w = anyWf(f, r);
    const s = pick(r, w.steps.filter((x) => x.kind === 'script'));
    if (!s) return false;
    const out = pick(r, s.outputs ?? []);
    s.writes = { [out?.name ?? 'ghost']: r() < 0.3 ? 'stdout' : `out/{run}/${out?.name ?? 'ghost'}.txt` };
    return true;
  },
  'an agent is told about a parameter': (f, r) => {
    const a = pick(r, f.library.agents);
    if (!a) return false;
    const known = r() < 0.7;
    if (known) f.params = [...(f.params ?? []), { name: 'flavor', description: 'The flavour of the run.', scope: r() < 0.5 ? 'compile' : 'target', ...(r() < 0.5 ? { value: 'mint' } : { optional: true }) }];
    a.system = `${a.system}\n\nFlavour: {{ flavor }}. Unknown: {{${known ? 'flavor' : 'missing'}}}.`;
    return true;
  },
  'a nested workflow calls itself or a workflow that does not exist': (f, r) => {
    const w = anyWf(f, r);
    const s = pick(r, w.steps.filter((x) => x.kind === 'workflow'));
    if (!s) return false;
    s.workflow = r() < 0.5 ? w.id : 'ghost-flow';
    return true;
  },
  'a Library agent a step uses is removed': (f, r) => {
    const a = pick(r, agentsOf(anyWf(f, r)));
    if (!a) return false;
    f.library.agents = f.library.agents.filter((x) => x.name !== a.agent);
    return true;
  },
  'a hand-off becomes a message': (f, r) => {
    const c = pick(r, anyWf(f, r).connections.filter((x) => x.kind === 'handoff'));
    if (!c) return false;
    c.kind = 'message';
    return true;
  },
  'a hand-off becomes a dispatch': (f, r) => {
    const c = pick(r, anyWf(f, r).connections.filter((x) => x.kind === 'handoff'));
    if (!c) return false;
    Object.assign(c, { kind: 'dispatch', ...(c.from.port === undefined ? {} : { forEach: c.from.port }), fanOut: 3, join: r() < 0.5 ? 'all' : 'first' } satisfies Partial<Connection>);
    return true;
  },
  'a connection becomes a loop': (f, r) => {
    const c = pick(r, anyWf(f, r).connections);
    if (!c) return false;
    Object.assign(c, { kind: 'loop', maxAttempts: pick(r, [0, 1, 3, 25]) ?? 3, onExhausted: pick(r, ['halt', c.from.step, 'ghost']) ?? 'halt' } satisfies Partial<Connection>);
    return true;
  },
  'an agent uses a plugin with two servers that a step needs': (f, r) => {
    const a = pick(r, f.library.agents);
    const s = pick(r, agentsOf(anyWf(f, r)));
    if (!a || !s) return false;
    f.library.plugins = [
      ...(f.library.plugins ?? []),
      {
        name: 'tracker',
        description: 'The issue tracker.',
        provides: ['issues'],
        servers: [
          { name: 'tracker-api', transport: 'http', url: 'https://tracker.example/mcp', headers: { Authorization: 'Bearer ${TRACKER_TOKEN}' } },
          { name: 'tracker-cli', transport: 'stdio', command: 'tracker', args: ['mcp', '--port', '0'], env: { TRACKER_HOME: '/tmp' } },
        ],
      },
    ];
    a.plugins = [...(a.plugins ?? []), r() < 0.8 ? 'tracker' : 'ghost-plugin'];
    s.needs = [...(s.needs ?? []), pick(r, ['issues', { capability: 'issues' }, { capability: 'chat', optional: true }, 'chat']) ?? 'issues'];
    return true;
  },
  'a step id is used twice': (f, r) => {
    const w = anyWf(f, r);
    const [a, b] = [pick(r, w.steps), pick(r, w.steps)];
    if (!a || !b || a === b) return false;
    b.id = a.id;
    return true;
  },
  'the trigger is removed': (f, r) => {
    const w = anyWf(f, r);
    const before = w.steps.length;
    w.steps = w.steps.filter((s) => s.kind !== 'trigger');
    return w.steps.length < before;
  },
  'the harness targets every runtime, one by exec': (f, r) => {
    f.harness.targets = [{ id: 'claude' }, { id: 'codex', models: { sonnet: 'gpt-5' } }, { id: 'pi', orchestration: r() < 0.5 ? 'exec' : 'native', effort: { high: 'high' } }];
    return true;
  },
  'an agent gets tools, permissions, a hook and limits': (f, r) => {
    const a = pick(r, f.library.agents);
    const script = pick(r, f.library.scripts);
    if (!a) return false;
    a.tools = ['Read', 'Grep', 'Bash(npm test:*)'];
    a.disallowedTools = ['WebFetch'];
    a.permissions = { allow: ['Bash(git status)'], ask: ['Bash(git push:*)'], deny: ['Read(./.env)'] };
    a.hooks = [{ event: 'PreToolUse', matcher: 'Bash', script: script?.name ?? 'ghost-script' }];
    a.limits = { maxTurns: 12 };
    a.workspace = pick(r, ['shared', 'worktree', 'readonly'] as const) ?? 'shared';
    a.memory = pick(r, ['none', 'project', 'user', 'local'] as const) ?? 'none';
    a.effort = 'high';
    a.files = [{ path: 'notes/ref.md', content: '# Ref\n' }, { path: 'bin/run.sh', content: '#!/bin/sh\n', executable: true }];
    return true;
  },
  'a gate gets decisions and approvers': (f, r) => {
    const g = pick(r, anyWf(f, r).steps.filter((s) => s.kind === 'gate'));
    if (!g) return false;
    g.decisions = ['approve', 'reject', 'later'];
    g.approvers = ['lead'];
    return true;
  },
  'an end delivers what it received': (f, r) => {
    const e = pick(r, anyWf(f, r).steps.filter((s) => s.kind === 'end'));
    if (!e) return false;
    e.deliver = 'Post the summary on the ticket.';
    e.result = pick(r, ['success', 'failure', 'cancelled'] as const) ?? 'success';
    e.inputs = [...(e.inputs ?? []), { name: 'summary', ...(r() < 0.5 ? { artifact: pick(r, f.library.artifacts)?.name ?? 'ghost' } : {}), required: r() < 0.5 }];
    return true;
  },
  'a step reads an artifact and its done-when is judged': (f, r) => {
    const w = anyWf(f, r);
    const a = pick(r, agentsOf(w));
    if (!a) return false;
    a.reads = [pick(r, f.library.artifacts)?.name ?? 'ghost', 'ghost'];
    a.doneWhen = [{ text: 'The plan is reviewed.', judgedBy: pick(r, w.steps)?.id ?? 'ghost' }, { text: 'Tests pass.' }];
    a.canAskHuman = true;
    a.limits = { maxTurns: 5 };
    return true;
  },
  'a trigger runs on a schedule or an event': (f, r) => {
    const t = pick(r, anyWf(f, r).steps.filter((s) => s.kind === 'trigger'));
    if (!t) return false;
    if (r() < 0.5) Object.assign(t, { on: 'schedule', schedule: '0 9 * * 1' });
    else Object.assign(t, { on: 'event', event: 'pull_request.opened' });
    return true;
  },
  'a step goes away, its connections stay': (f, r) => {
    const w = anyWf(f, r);
    const s = pick(r, w.steps.filter((x) => x.kind !== 'trigger' && x.kind !== 'end'));
    if (!s) return false;
    w.steps = w.steps.filter((x: Step) => x !== s);
    return true;
  },
};

const NAMES = Object.keys(EDITS);
const opts = (targets?: string[]) => ({ kit: KIT_STUB, compilerVersion: COMPILER_VERSION, ...(targets ? { targets } : {}) });

/** The same value with every object's keys in reverse order. */
function reversed(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(reversed);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)]));
  return v;
}

/** Checks every invariant on one edited file. */
function holds(f: WorkflowFile, targets?: string[]): { ok: boolean; rules: string[] } {
  const first = compile(f, opts(targets));
  const again = compile(reversed(f), opts(targets));
  expect(again.ok).toBe(first.ok);
  expect(again.diagnostics).toEqual(first.diagnostics);
  for (const d of first.diagnostics) expect(diagnosticLine(d)).toContain(d.rule);
  const parsed = parseWorkflow(f);
  if (parsed.ok) {
    expect(first.ok).toBe(!hasErrors(validateWorkflow(parsed.value, targets ? { targets } : {})));
    // a file found by search names itself, whatever it references
    const entries = entriesOf(parsed.value);
    for (const e of entries) {
      const d = digestOf(e);
      expect(d.key).toBe(e.workflow);
      expect(digestText(d)).toContain(d.name);
    }
    for (const h of searchWorkflows('review the plan and run the tests', entries, { limit: 2 })) expect(entries.some((e) => e.key === h.key)).toBe(true);
  }
  expect(runPlan(f, targets ? { targets } : {}).ok).toBe(first.ok);
  if (first.ok) {
    const tree = must(first.tree, 'the tree of a file that compiles');
    expect(must(again.tree, 'the tree again').hash).toBe(tree.hash);
    const paths = tree.files.map((x) => x.path);
    expect(paths).toEqual([...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    for (const x of tree.files) expect(x.sha256, x.path).toBe(sha256Hex(x.content));
    expect(tree.hash).toBe(treeHash(tree.files));
  } else expect(first.tree).toBeUndefined();
  return { ok: first.ok, rules: first.diagnostics.filter((d) => d.level === 'error').map((d) => d.rule) };
}

describe('one edit at a time, to every base workflow', () => {
  for (const name of NAMES)
    it(name, () => {
      let applied = 0;
      for (const [i, rel] of BASES.entries()) {
        const f = load(rel);
        const r = rng(1000 + i);
        if (!must(EDITS[name], name)(f, r)) continue;
        applied += 1;
        holds(f);
      }
      expect(applied, `"${name}" applies to some base`).toBeGreaterThan(0);
    });
});

describe('several edits at once, seeded', () => {
  const CASES = 200;
  it(`${String(CASES)} files, each with up to four edits, for every target set`, () => {
    const outcomes = { ok: 0, refused: 0 };
    for (let seed = 1; seed <= CASES; seed += 1) {
      const r = rng(seed);
      const f = load(must(pick(r, BASES), 'a base'));
      const n = 1 + Math.floor(r() * 4);
      for (let k = 0; k < n; k += 1) must(EDITS[must(pick(r, NAMES), 'an edit')], 'the edit')(f, r);
      const targets = pick(r, [undefined, ['codex'], ['pi'], ['claude', 'codex', 'pi']]);
      const { ok } = holds(f, targets);
      outcomes[ok ? 'ok' : 'refused'] += 1;
    }
    // the edits are a mix: some leave a file that compiles, some a file that is refused
    expect(outcomes.ok).toBeGreaterThan(0);
    expect(outcomes.refused).toBeGreaterThan(0);
  }, 120_000);
});
