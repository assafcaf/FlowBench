/**
 * Continue a run on a newer version (src/carry.ts): which finished work carries, rule by rule
 * (CARRY1–5), on small versions built here, so each change is the only one. The same rule against
 * real compiles is proven in packages/studio/test/continue.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { RunPlanContract } from '@flowbench/contracts';
import { planContinue, whyNotContinue, type CarryInst, type CarrySide, type HarnessFile } from '../src/index.js';

interface S {
  id: string;
  kind: 'trigger' | 'agent' | 'script' | 'check' | 'gate' | 'workflow' | 'end';
  name?: string;
  agent?: string;
  script?: string;
  workflow?: string;
  brief?: string;
  question?: string;
  answers?: string[];
  inputs?: string[];
  outputs?: string[];
  report?: string;
  /** A workflow block's copies, as the run plan holds them. */
  copies?: Record<string, unknown>;
}
interface W {
  steps: S[];
  /** [from, to, kind] in order; a step's stage is one past its latest waking sender. */
  edges?: Array<[string, string, string?]>;
}
interface V {
  wfs: Record<string, W>;
  root?: string;
  /** Harness files by target: agents `.claude/agents/<name>.md`, scripts as named. */
  files?: Record<string, string>;
  /** Steps the run plan lacks (a plan and manifest that disagree). */
  planLacks?: string[];
  noManifest?: true;
  badManifest?: true;
}

const WAKING = new Set(['handoff', 'dispatch', 'after', 'message']);

function stages(w: W): Map<string, number> {
  const at = new Map<string, number>();
  for (const s of w.steps) {
    const before = (w.edges ?? []).filter(([, to, k]) => to === s.id && WAKING.has(k ?? 'handoff')).map(([from]) => at.get(from) ?? 0);
    at.set(s.id, before.length ? Math.max(...before) + 1 : 0);
  }
  return at;
}

function side(v: V): CarrySide {
  const root = v.root ?? 'main';
  const agents = new Set<string>();
  const workflows = Object.entries(v.wfs).map(([id, w]) => {
    const at = stages(w);
    return {
      id,
      name: id,
      skill: `${id}-run`,
      stages: [],
      steps: w.steps.map((s) => {
        if (s.agent !== undefined) agents.add(s.agent);
        return {
          id: s.id,
          kind: s.kind,
          name: s.name ?? s.id,
          stage: at.get(s.id) ?? 0,
          ...(s.agent !== undefined ? { agent: s.agent } : {}),
          ...(s.script !== undefined ? { script: s.script } : {}),
          ...(s.workflow !== undefined ? { workflow: s.workflow } : {}),
          inputs: (s.inputs ?? []).map((port) => ({ port })),
          outputs: (s.outputs ?? []).map((port) => ({ port })),
          reportLine: s.report ?? '^REPORT$',
          depth: 0,
        };
      }),
      connections: (w.edges ?? []).map(([from, to, kind], n) => ({ id: `c${String(n)}`, kind: kind ?? 'handoff', from: { step: from, port: 'o' }, to: { step: to, port: 'i' } })),
      loops: [],
      gates: w.steps.filter((s) => s.kind === 'gate').map((s) => ({ step: s.id, question: s.question ?? 'OK?', approvers: [], decisions: (s.answers ?? ['approve']).map((d) => ({ decision: d, connection: 'c', to: 'x', advances: true })) })),
    };
  });
  const manifest = { workflows, agents: [...agents].map((name) => ({ name, file: `.claude/agents/${name}.md`, model: 'haiku' })) };
  const plan = {
    format: 'flowbench.runplan/v1',
    entries: [],
    workflows: Object.fromEntries(
      Object.entries(v.wfs).map(([id, w]) => [
        id,
        {
          id,
          name: id,
          isRoot: id === root,
          stages: [],
          steps: Object.fromEntries(
            w.steps
              .filter((s) => !(v.planLacks ?? []).includes(`${id}.${s.id}`))
              .map((s) => [s.id, s.kind === 'agent' ? { id: s.id, kind: 'agent', brief: { text: s.brief ?? 'Do it.' } } : s.kind === 'workflow' ? { id: s.id, kind: 'workflow', workflow: s.workflow, ...(s.copies !== undefined ? { copies: s.copies } : {}) } : { id: s.id, kind: s.kind }]),
          ),
        },
      ]),
    ),
  } as unknown as RunPlanContract;
  const harness: HarnessFile[] = [];
  if (v.noManifest !== true) harness.push({ path: 'payload/flowbench/manifest.json', target: '.flowbench/manifest.json', content: v.badManifest === true ? '{' : JSON.stringify(manifest) });
  for (const a of agents) harness.push({ path: `payload/claude/agents/${a}.md`, target: `.claude/agents/${a}.md`, content: v.files?.[`.claude/agents/${a}.md`] ?? `You are ${a}.\n` });
  for (const [target, content] of Object.entries(v.files ?? {})) if (!target.startsWith('.claude/agents/')) harness.push({ path: `payload/${target}`, target, content });
  harness.push({ path: 'harness.lock.json', content: '{}' });
  return { plan, harness };
}

/** Write a note, read it, approve it. */
const MINI: V = {
  wfs: {
    main: {
      steps: [
        { id: 'start', kind: 'trigger', name: 'Start' },
        { id: 'write', kind: 'agent', name: 'Write note', agent: 'writer', brief: 'Write two sentences.' },
        { id: 'read', kind: 'agent', name: 'Read note', agent: 'reader', brief: 'Read the note.' },
        { id: 'ok', kind: 'gate', name: 'Approve note', question: 'Keep this note?', answers: ['approve', 'reject'] },
        { id: 'done', kind: 'end', name: 'Done' },
      ],
      edges: [
        ['start', 'write'],
        ['write', 'read'],
        ['read', 'ok'],
        ['ok', 'done'],
        ['ok', 'write', 'loop'],
      ],
    },
  },
};

const edit = (base: V, f: (v: V) => void): V => {
  const v = structuredClone(base);
  f(v);
  return v;
};
const wfOf = (v: V, wf = 'main'): W => {
  const w = v.wfs[wf];
  if (!w) throw new Error(`no ${wf}`);
  return w;
};
const stepOf = (v: V, wf: string, id: string): S => {
  const s = v.wfs[wf]?.steps.find((x) => x.id === id);
  if (!s) throw new Error(`no ${wf}.${id}`);
  return s;
};

const inst = (id: string, status: CarryInst['status'], last?: CarryInst['last']): CarryInst => ({ id, status, ...(last ? { last } : {}) });
const RAN = [inst('main:start', 'done'), inst('main:write', 'done'), inst('main:read', 'done'), inst('main:ok', 'waiting-person')];
const fates = (rows: Array<{ key: string; fate: string }>) => Object.fromEntries(rows.map((r) => [r.key, r.fate]));
const go = (next: V, insts: CarryInst[] = RAN, rerun?: string[], old: V = MINI) => planContinue({ old: side(old), next: side(next), root: 'main', insts, ...(rerun ? { rerun } : {}) });

describe('what carries over (CARRY1, CARRY2)', () => {
  it('the same version keeps every finished step and carries its instances, the trigger too', () => {
    const p = go(MINI);
    expect(fates(p.rows)).toEqual({ 'main.write': 'keep', 'main.read': 'keep', 'main.ok': 'todo', 'main.done': 'todo' });
    expect(p.rows.find((r) => r.key === 'main.ok')).toEqual({ key: 'main.ok', name: 'Approve note', depth: 0, fate: 'todo', was: 'start' });
    expect(p.carry).toEqual(['main:read', 'main:start', 'main:write']);
    expect(p.carried).toBe(2);
    expect(p.startsAt).toBe('Approve note');
    expect(p.blocked).toBeUndefined();
  });

  it("a step whose agent's definition changed runs again, and so does each step after it, saying which changed", () => {
    const p = go(MINI, RAN, undefined, MINI);
    expect(p.carry).toContain('main:read');
    const q = planContinue({ old: side(MINI), next: side(edit(MINI, (v) => (v.files = { '.claude/agents/reader.md': 'You read twice.\r\n' }))), root: 'main', insts: RAN });
    expect(fates(q.rows)).toEqual({ 'main.write': 'keep', 'main.read': 'again', 'main.ok': 'todo', 'main.done': 'todo' });
    expect(q.rows.find((r) => r.key === 'main.read')).toMatchObject({ why: "its agent's definition", own: true, was: 'done' });
    expect(q.carry).toEqual(['main:start', 'main:write']);
    expect(q.startsAt).toBe('Read note');

    const up = go(edit(MINI, (v) => (stepOf(v, 'main', 'write').brief = 'Write three sentences.')));
    expect(fates(up.rows)).toMatchObject({ 'main.write': 'again', 'main.read': 'again' });
    expect(up.rows.find((r) => r.key === 'main.write')).toMatchObject({ why: 'its instructions', own: true });
    expect(up.rows.find((r) => r.key === 'main.read')).toMatchObject({ why: 'Write note changed' });
    expect(up.rows.find((r) => r.key === 'main.read')?.own).toBeUndefined();
    expect(up.carry).toEqual(['main:start']);
    expect(up.carried).toBe(0);
  });

  it('a CRLF copy of the same file is the same file', () => {
    const crlf = edit(MINI, (v) => (v.files = { '.claude/agents/reader.md': 'You are reader.\r\n' }));
    expect(fates(go(crlf).rows)['main.read']).toBe('keep');
  });

  it('names each kind of change', () => {
    const why = (next: V, key = 'main.read', old: V = MINI) => go(next, RAN, undefined, old).rows.find((r) => r.key === key)?.why;
    expect(why(edit(MINI, (v) => (stepOf(v, 'main', 'read').kind = 'check')))).toBe('its kind');
    expect(why(edit(MINI, (v) => (stepOf(v, 'main', 'read').agent = 'writer')))).toBe('its agent');
    expect(why(edit(MINI, (v) => (stepOf(v, 'main', 'read').inputs = ['note'])))).toBe('its inputs or outputs');
    expect(why(edit(MINI, (v) => (stepOf(v, 'main', 'read').report = '^REPORT read$')))).toBe('how it reports');
    expect(why(edit(MINI, (v) => (stepOf(v, 'main', 'read').workflow = 'other')))).toBe('the workflow it runs');
    // not finished, but it changed itself: it says so
    expect(why(edit(MINI, (v) => (stepOf(v, 'main', 'ok').answers = ['approve'])), 'main.ok')).toBe('its question or answers');
    const asked = go(
      edit(MINI, (v) => (stepOf(v, 'main', 'ok').question = 'Ship it?')),
      [...RAN.slice(0, 3), inst('main:ok', 'done')],
    );
    expect(asked.rows.find((r) => r.key === 'main.ok')).toMatchObject({ fate: 'again', why: 'its question or answers', own: true });

    const scripted: V = edit(MINI, (v) => {
      stepOf(v, 'main', 'read').kind = 'script';
      stepOf(v, 'main', 'read').script = '.flowbench/scripts/read.sh';
      delete stepOf(v, 'main', 'read').agent;
      v.files = { '.flowbench/scripts/read.sh': 'echo one\n' };
    });
    expect(why(edit(scripted, (v) => (v.files = { '.flowbench/scripts/read.sh': 'echo two\n' })), 'main.read', scripted)).toBe('its script');
    expect(why(edit(scripted, (v) => (stepOf(v, 'main', 'read').script = '.flowbench/scripts/other.sh')), 'main.read', scripted)).toBe('its script');
    expect(why(scripted, 'main.read', scripted)).toBeUndefined();
  });

  it('a step not finished says why only when it changed itself; one after a change is simply still to do', () => {
    const p = go(
      edit(MINI, (v) => (stepOf(v, 'main', 'write').brief = 'New.')),
      [inst('main:start', 'done'), inst('main:write', 'working')],
    );
    expect(p.rows.find((r) => r.key === 'main.write')).toEqual({ key: 'main.write', name: 'Write note', depth: 0, fate: 'todo', was: 'start', why: 'its instructions', own: true });
    expect(p.rows.find((r) => r.key === 'main.read')).toEqual({ key: 'main.read', name: 'Read note', depth: 0, fate: 'todo' });
    expect(p.startsAt).toBe('Write note');
  });
});

describe('the person unticks a carry (CARRY3, ADR-0059)', () => {
  it('a step that would carry runs again, and so does everything after it', () => {
    const p = go(MINI, RAN, ['main.write']);
    expect(fates(p.rows)).toMatchObject({ 'main.write': 'again', 'main.read': 'again' });
    expect(p.rows.find((r) => r.key === 'main.write')).toMatchObject({ why: 'you chose to run it again', own: true, rerun: true });
    expect(p.rows.find((r) => r.key === 'main.read')).toMatchObject({ why: 'Write note changed' });
    expect(p.carry).toEqual(['main:start']);
    expect(p.startsAt).toBe('Write note');
  });
  it('nothing makes a step carry that the rule refuses: unticking a changed step changes nothing', () => {
    const next = edit(MINI, (v) => (stepOf(v, 'main', 'write').brief = 'Write three sentences.'));
    const p = go(next, RAN, ['main.write']);
    expect(p.rows.find((r) => r.key === 'main.write')).toMatchObject({ fate: 'again', why: 'its instructions' });
    expect(p.rows.find((r) => r.key === 'main.write')).not.toHaveProperty('rerun');
    expect(p.carry).toEqual(['main:start']);
  });
  it('a step unticked after an earlier carry leaves the earlier one carried', () => {
    const p = go(MINI, RAN, ['main.read']);
    expect(fates(p.rows)).toMatchObject({ 'main.write': 'keep', 'main.read': 'again' });
    expect(p.carry).toEqual(['main:start', 'main:write']);
  });
});

describe('every input it read is a carried output (CARRY2, ADR-0059)', () => {
  it('a read connection counts as an input: its sender runs again, so does the reader', () => {
    const base = edit(MINI, (v) => wfOf(v).edges?.push(['start', 'read', 'read']));
    const extra = edit(base, (v) => {
      wfOf(v).steps.splice(1, 0, { id: 'notes', kind: 'agent', name: 'Notes', agent: 'noter', brief: 'Note.' });
      wfOf(v).edges?.push(['start', 'notes'], ['notes', 'read', 'read']);
    });
    const was = edit(extra, (v) => (stepOf(v, 'main', 'notes').brief = 'Old note.'));
    const ran = [...RAN, inst('main:notes', 'done')];
    const p = planContinue({ old: side(was), next: side(extra), root: 'main', insts: ran });
    expect(fates(p.rows)).toMatchObject({ 'main.notes': 'again', 'main.write': 'keep', 'main.read': 'again' });
    expect(p.rows.find((r) => r.key === 'main.read')).toMatchObject({ why: 'Notes changed' });
  });
});

describe('a step is compared by what it is, compiled (CARRY1, ADR-0059)', () => {
  it('a change only the run plan holds (not the harness files) runs the step again', () => {
    const old = side(MINI);
    const next = side(MINI);
    const steps = next.plan.workflows['main']?.steps;
    const write = steps?.['write'];
    if (steps === undefined || write?.kind !== 'agent') throw new Error('no write step');
    steps['write'] = { ...write, model: 'opus' };
    const p = planContinue({ old, next, root: 'main', insts: RAN });
    expect(p.rows.find((r) => r.key === 'main.write')).toMatchObject({ fate: 'again', why: 'its compiled step' });
    expect(p.rows.find((r) => r.key === 'main.read')).toMatchObject({ fate: 'again' });
  });
  it('a renamed step is the same step', () => {
    const p = go(edit(MINI, (v) => (stepOf(v, 'main', 'write').name = 'Write the note')));
    expect(p.rows.find((r) => r.key === 'main.write')).toMatchObject({ fate: 'keep', name: 'Write the note' });
  });
});

describe('only finished work carries (CARRY4)', () => {
  it('a script that failed, a halted or a cancelled step does not carry; a skipped one does', () => {
    const v = edit(MINI, (x) => (stepOf(x, 'main', 'read').kind = 'check'));
    const p = go(v, [inst('main:start', 'done'), inst('main:write', 'done', { kind: 'turn' } as CarryInst['last']), inst('main:read', 'done', { kind: 'script', passed: false, output: '' })], undefined, v);
    expect(p.rows.find((r) => r.key === 'main.read')).toMatchObject({ fate: 'todo', was: 'failed' });
    expect(p.carry).toEqual(['main:start', 'main:write']);
    const q = go(MINI, [inst('main:start', 'done'), inst('main:write', 'skipped'), inst('main:read', 'halted')]);
    expect(fates(q.rows)).toMatchObject({ 'main.write': 'keep', 'main.read': 'todo' });
    expect(q.carry).toEqual(['main:start', 'main:write']);
    expect(go(MINI, [inst('main:start', 'done'), inst('main:write', 'cancelled')]).carry).toEqual(['main:start']);
  });

  it('items of a step under way carry one by one', () => {
    const p = go(MINI, [inst('main:start', 'done'), inst('main:write', 'working'), inst('main:write#1', 'done'), inst('main:write#2', 'working'), inst('main:write#3', 'done')]);
    expect(p.rows.find((r) => r.key === 'main.write')).toMatchObject({ fate: 'todo', was: 'start' });
    expect(p.carry).toEqual(['main:start', 'main:write#1', 'main:write#3']);
    expect(p.carried).toBe(2);
  });

  it('instances outside the run or the plan are left alone', () => {
    const p = go(MINI, [inst('other:write', 'done'), inst('main/write:x', 'done'), inst('main:start', 'done')]);
    expect(p.carry).toEqual(['main:start']);
  });

  it('a step the new plan lacks is not carried, even when its manifest row holds, and what reads it runs again (ADR-0059)', () => {
    const p = go(edit(MINI, (v) => (v.planLacks = ['main.start'])));
    expect(p.carry).toEqual([]);
    expect(fates(p.rows)).toMatchObject({ 'main.write': 'again', 'main.read': 'again' });
  });
});

/** A workflow block `b` that runs `inner` in place, then an end. */
const NESTED: V = {
  wfs: {
    main: {
      steps: [
        { id: 'start', kind: 'trigger', name: 'Start' },
        { id: 'spec', kind: 'agent', name: 'Spec', agent: 'writer' },
        { id: 'b', kind: 'workflow', name: 'Build', workflow: 'inner' },
        { id: 'end', kind: 'end', name: 'Done' },
      ],
      edges: [
        ['start', 'spec'],
        ['spec', 'b'],
        ['b', 'end'],
      ],
    },
    inner: {
      steps: [
        { id: 'go', kind: 'trigger', name: 'Go' },
        { id: 'code', kind: 'agent', name: 'Code', agent: 'coder' },
        { id: 'test', kind: 'check', name: 'Test' },
      ],
      edges: [
        ['go', 'code'],
        ['code', 'test'],
      ],
    },
  },
};
const IN = [inst('main:start', 'done'), inst('main:spec', 'done'), inst('main:b', 'working'), inst('main/b:go', 'done'), inst('main/b:code', 'done'), inst('main/b:test', 'working')];

describe('nested workflows', () => {
  it('a block not finished carries the finished steps inside it; its row comes before theirs', () => {
    const p = go(NESTED, IN, undefined, NESTED);
    expect(p.rows.map((r) => [r.key, r.depth, r.fate])).toEqual([
      ['main.spec', 0, 'keep'],
      ['main.b', 0, 'todo'],
      ['inner.code', 1, 'keep'],
      ['inner.test', 1, 'todo'],
      ['main.end', 0, 'todo'],
    ]);
    expect(p.carry).toEqual(['main/b:code', 'main/b:go', 'main:spec', 'main:start']);
    expect(p.startsAt).toBe('Build');
  });

  it('a change inside makes the block run again, saying so; a change before the block runs what is inside again', () => {
    const inside = go(edit(NESTED, (v) => (stepOf(v, 'inner', 'test').report = '^VERDICT$')), [...IN.slice(0, 2), inst('main:b', 'done'), ...IN.slice(3, 5), inst('main/b:test', 'done')], undefined, NESTED);
    expect(inside.rows.find((r) => r.key === 'main.b')).toMatchObject({ fate: 'again', why: 'steps inside it changed' });
    expect(fates(inside.rows)).toMatchObject({ 'inner.code': 'keep', 'inner.test': 'again' });
    expect(inside.carry).toEqual(['main/b:code', 'main/b:go', 'main:spec', 'main:start']);

    const before = go(edit(NESTED, (v) => (stepOf(v, 'main', 'spec').brief = 'New.')), IN, undefined, NESTED);
    expect(fates(before.rows)).toMatchObject({ 'main.spec': 'again', 'main.b': 'todo', 'inner.code': 'again' });
    expect(before.rows.find((r) => r.key === 'inner.code')).toMatchObject({ why: 'Spec changed' });
    expect(before.carry).toEqual(['main:start']);
  });

  it("a block that changed itself takes its inside along; a workflow two blocks run carries only under the one that holds", () => {
    const own = go(edit(NESTED, (v) => (stepOf(v, 'main', 'b').inputs = ['spec'])), IN, undefined, NESTED);
    expect(own.rows.find((r) => r.key === 'inner.code')).toMatchObject({ fate: 'again', why: 'Build changed' });
    expect(own.carry).toEqual(['main:spec', 'main:start']);

    const twice: V = edit(NESTED, (v) => {
      v.wfs['main']?.steps.splice(3, 0, { id: 'b2', kind: 'workflow', name: 'Build again', workflow: 'inner' });
      v.wfs['main']?.edges?.push(['b', 'b2']);
    });
    const ran = [...IN.slice(0, 2), inst('main:b', 'done'), inst('main/b:code', 'done'), inst('main:b2', 'working'), inst('main/b2:code', 'done')];
    const same = go(twice, ran, undefined, twice);
    expect(same.carry).toEqual(['main/b2:code', 'main:b', 'main:spec', 'main:start']);
    const changed = go(edit(twice, (v) => (stepOf(v, 'main', 'b2').inputs = ['x'])), ran, undefined, twice);
    expect(changed.carry).toEqual(['main:b', 'main:spec', 'main:start']);
  });

  it('copies carry each finished step of each copy', () => {
    const p = go(NESTED, [...IN.slice(0, 3), inst('main:b#1', 'working'), inst('main/b#1:code', 'done'), inst('main/b#2:code', 'working')], undefined, NESTED);
    expect(p.carry).toEqual(['main/b#1:code', 'main:spec', 'main:start']);
  });

  it('ADR-0059 amendment 1: copies carry per copy only while the copies are unchanged; a changed count reruns every copy, saying why', () => {
    const copies = (max: number): V => edit(NESTED, (v) => (stepOf(v, 'main', 'b').copies = { runner: 'r', me: 'r', skill: 's', items: { from: 'spec' }, max, first: false, gather: [] }));
    const ran = [...IN.slice(0, 3), inst('main:b#1', 'done'), inst('main/b#1:go', 'done'), inst('main/b#1:code', 'done'), inst('main:b#2', 'working'), inst('main/b#2:go', 'done'), inst('main/b#2:code', 'done')];
    // the same copies: each copy's finished steps carry, a finished copy as a whole
    const same = go(copies(2), ran, undefined, copies(2));
    expect(same.carry).toEqual(['main/b#2:code', 'main/b#2:go', 'main:b#1', 'main:spec', 'main:start']);
    // how many copies run at once changed: every copy runs again, and the block says why
    const more = go(copies(3), ran, undefined, copies(2));
    expect(more.rows.find((r) => r.key === 'main.b')).toMatchObject({ why: 'how it runs its copies', own: true });
    expect(more.rows.find((r) => r.key === 'inner.code')).toMatchObject({ fate: 'again', why: 'Build changed' });
    expect(more.carry).toEqual(['main:spec', 'main:start']);
    // the list the copies are made from is written again: so is every copy
    const list = go(edit(copies(2), (v) => (stepOf(v, 'main', 'spec').brief = 'New.')), ran, undefined, copies(2));
    expect(list.rows.find((r) => r.key === 'inner.code')).toMatchObject({ fate: 'again', why: 'Spec changed' });
    expect(list.carry).toEqual(['main:start']);
  });

  it('a nested workflow the new version adds is new inside', () => {
    const old: V = edit(NESTED, (v) => {
      delete v.wfs['inner'];
      wfOf(v).steps[2] = { id: 'b', kind: 'agent', name: 'Build', agent: 'coder' };
    });
    const p = go(NESTED, [inst('main:start', 'done'), inst('main:spec', 'done'), inst('main:b', 'done')], undefined, old);
    expect(p.rows.find((r) => r.key === 'main.b')).toMatchObject({ fate: 'again', why: 'its kind' });
    expect(fates(p.rows)).toMatchObject({ 'inner.code': 'new', 'inner.test': 'new' });
  });
});

describe('steps added and removed (CARRY5)', () => {
  it('a step added before where the run is runs, and what follows it runs again', () => {
    const next = edit(MINI, (v) => {
      const w = wfOf(v);
      w.steps.splice(2, 0, { id: 'polish', kind: 'agent', name: 'Polish note', agent: 'writer' });
      w.edges = [['start', 'write'], ['write', 'polish'], ['polish', 'read'], ['read', 'ok'], ['ok', 'done']];
      stepOf(v, 'main', 'read').inputs = ['polished'];
    });
    const p = go(next);
    expect(fates(p.rows)).toMatchObject({ 'main.write': 'keep', 'main.polish': 'new', 'main.read': 'again' });
    expect(p.startsAt).toBe('Polish note');
  });

  it('a removed step with progress is listed as gone; one the run never reached is not', () => {
    const next = edit(MINI, (v) => {
      const w = wfOf(v);
      w.steps = w.steps.filter((s) => s.id !== 'read' && s.id !== 'done');
      w.edges = [['start', 'write'], ['write', 'ok']];
    });
    const p = go(next);
    expect(p.rows.filter((r) => r.fate === 'gone')).toEqual([{ key: 'main.read', name: 'Read note', depth: 0, fate: 'gone', was: 'done' }]);
    // a removed step does not change what followed it
    expect(fates(p.rows)).toMatchObject({ 'main.ok': 'todo' });
    expect(go(next, [inst('main:start', 'done'), inst('main:write', 'done'), inst('main:read', 'ready')]).rows.find((r) => r.fate === 'gone')).toEqual({ key: 'main.read', name: 'Read note', depth: 0, fate: 'gone', was: 'start' });
  });

  it('with every step kept and finished there is nowhere to pick up', () => {
    const all = wfOf(MINI).steps.map((s) => inst(`main:${s.id}`, 'done'));
    const p = go(MINI, all);
    expect(p.startsAt).toBeUndefined();
    expect(p.carried).toBe(4);
  });
});

describe('what cannot be compared', () => {
  it('a harness without a manifest, or one that is not JSON, or a root the new version lacks', () => {
    expect(go(edit(MINI, (v) => (v.noManifest = true))).blocked).toMatch(/new harness has no manifest/);
    expect(go(MINI, RAN, undefined, edit(MINI, (v) => (v.badManifest = true))).blocked).toMatch(/old harness has no manifest/);
    const moved = go(edit(MINI, (v) => (v.wfs = { other: wfOf(v) })));
    expect(moved).toEqual({ rows: [], carry: [], carried: 0, blocked: 'The new version has no workflow main, so the run cannot continue on it.' });
    expect(planContinue({ old: side(edit(MINI, (v) => (v.wfs = { other: wfOf(v) }))), next: side(MINI), root: 'main', insts: [] }).blocked).toMatch(/no workflow main/);
  });
});

describe('whyNotContinue', () => {
  const run = { working: false, version: 3, branch: 'flowbench/run-1' };
  it('says why a run cannot continue now, and nothing when it can: any run not running continues (ADR-0059)', () => {
    expect(whyNotContinue(run, 4)).toBeUndefined();
    expect(whyNotContinue({ ...run, working: true }, 4)).toMatch(/Stop it first/);
    expect(whyNotContinue({ ...run, continuedAs: 'r2' }, 4)).toMatch(/already continued/);
    expect(whyNotContinue(run, 3)).toMatch(/already works with this version/);
    expect(whyNotContinue({ working: false, version: 3 }, 4)).toMatch(/no branch/);
  });
});
