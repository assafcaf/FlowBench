/**
 * The oracle checks itself: a clean hand-written log passes, and each way of breaking a
 * guarantee (a mutation of that log) is caught under the right invariant. A check that never
 * fires is worse than none, so every check has a mutation here.
 */
import type { RunPlanContract } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { compiler } from '../src/compile.js';
import { checkRun, explain, outcomeOf, type Invariant } from '../src/oracle/invariants.js';
import { shapeProblems } from '../src/oracle/events.js';
import { INST_RE, SCOPE_RE, openerId, ownerId, parseInstId } from '../src/oracle/ids.js';
import { pinFor } from '../src/fakes/pin.js';

/** Start → write (agent) → many (agent per item, 2 at once) → ok (gate: approve ends, reject loops to write, 1 try) → done. */
const WF = {
  format: 'flowbench.workflow/v1',
  harness: { name: 'tiny', version: '0.1.0', description: 'Oracle fixture' },
  params: [],
  library: {
    agents: [
      { name: 'writer', description: 'Writes', system: 'You write.', model: 'haiku', tools: ['Read', 'Write'] },
      { name: 'doer', description: 'Does one item', system: 'You do one item.', model: 'haiku', tools: ['Read', 'Write'] },
    ],
    skills: [],
    rules: [],
    artifacts: [
      { name: 'req', description: 'The request', format: 'markdown', path: '.work/runs/{run}/req.md' },
      { name: 'list', description: 'One item per line', format: 'markdown', path: '.work/runs/{run}/list.md', items: '^- ' },
      { name: 'out', description: 'One result', format: 'markdown', path: '.work/runs/{run}/out/{item}.md' },
    ],
    scripts: [],
  },
  workflows: [
    {
      id: 'main',
      name: 'Tiny',
      description: 'Oracle fixture',
      steps: [
        { id: 'start', kind: 'trigger', name: 'Start', on: 'manual', command: 'tiny', outputs: [{ name: 'req', artifact: 'req' }] },
        { id: 'write', kind: 'agent', name: 'Write list', agent: 'writer', task: 'Write the list for the request.', inputs: [{ name: 'req', artifact: 'req' }], outputs: [{ name: 'list', artifact: 'list' }] },
        { id: 'many', kind: 'agent', name: 'Do item', agent: 'doer', task: 'Do your item.', inputs: [{ name: 'list', artifact: 'list' }], outputs: [{ name: 'out', artifact: 'out' }] },
        { id: 'ok', kind: 'gate', name: 'Approve', question: 'Keep it?', inputs: [{ name: 'out', artifact: 'out' }] },
        { id: 'done', kind: 'end', name: 'Done', result: 'success', inputs: [{ name: 'out', artifact: 'out' }] },
      ],
      connections: [
        { id: 'c1', kind: 'handoff', from: { step: 'start', port: 'req' }, to: { step: 'write', port: 'req' } },
        { id: 'c2', kind: 'dispatch', from: { step: 'write', port: 'list' }, to: { step: 'many', port: 'list' }, forEach: 'list', fanOut: 2, join: 'all' },
        { id: 'c3', kind: 'handoff', from: { step: 'many', port: 'out' }, to: { step: 'ok', port: 'out' } },
        { id: 'c4', kind: 'handoff', from: { step: 'ok', port: 'approve' }, to: { step: 'done', port: 'out' } },
        { id: 'c5', kind: 'loop', from: { step: 'ok', port: 'reject' }, to: { step: 'write', port: 'req' }, maxAttempts: 1 },
      ],
    },
  ],
  root: 'main',
};

const compile = await compiler();
/** The plan for a fixture file; a fixture that does not compile is a broken test, not a finding. */
function planOf(wf: unknown): RunPlanContract {
  const r = compile(wf);
  if (!r.ok) throw new Error(`the fixture does not compile: ${JSON.stringify(r.diagnostics)}`);
  return r.value.plan;
}
/** The brief text of a step of the main workflow, for run r1. */
function briefIn(plan: RunPlanContract, step: string): string {
  const s = plan.workflows['main']?.steps[step];
  if (s?.kind !== 'agent') throw new Error(`the fixture has no agent step ${step}`);
  return s.brief.text.replaceAll('{run}', 'r1');
}
const PLAN = planOf(WF);
const brief = (step: string): string => briefIn(PLAN, step);

/** An event body as the fixtures write it: the fields the mutations read, and anything else. */
interface B {
  type: string;
  id?: string;
  inst?: string;
  item?: string;
  input?: unknown;
  [k: string]: unknown;
}
/** The element at i; a fixture shorter than its mutation expects is a broken test. */
function nth<T>(list: readonly T[], i: number): T {
  const v = list[i];
  if (v === undefined) throw new Error(`the fixture has no event at ${String(i)}`);
  return v;
}
/** The input of an EffectRequested fixture event, as a record to spread. */
function inputOf(x: B): Record<string, unknown> {
  const v = x.input;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('the fixture event has no input');
  return { ...v };
}
const T0 = Date.parse('2026-12-02T10:00:00Z');
const log = (bodies: B[]) => bodies.map((b, i) => ({ ...b, seq: i + 1, at: new Date(T0 + i * 1000).toISOString() }));

const turn = (id: string, inst: string, agent: string, step: string, extra: Record<string, unknown> = {}): B[] => [
  { type: 'EffectRequested', id, inst, input: { kind: 'turn', inst, agent, step, fresh: true, prompt: brief(step), outputs: [], ...extra } },
  { type: 'EffectStarted', id },
  { type: 'EffectDone', id, result: { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: {} } },
];

/** A clean run: write, two items at once, a rejected gate, one loop back, approved, done. */
function clean(): B[] {
  return [
    { type: 'RunStarted', contract: 'engine/1.0', runId: 'r1', plan: PLAN, ...pinFor(PLAN), versionHash: 'h1', version: 1, workflow: 'main', inputs: {}, params: {}, secrets: {} },
    { type: 'ScopeOpened', scope: 'main', workflow: 'main' },
    { type: 'InstanceReady', inst: 'main:write', attempt: 1 },
    ...turn('e1', 'main:write', 'writer', 'write'),
    { type: 'InstanceDone', inst: 'main:write' },
    { type: 'InstanceReady', inst: 'main:many', attempt: 1 },
    { type: 'EffectRequested', id: 'e2', inst: 'main:many', input: { kind: 'list', inst: 'main:many', list: '.work/runs/r1/list.md', match: '^- ', max: 1000 } },
    { type: 'EffectDone', id: 'e2', result: { kind: 'list', lines: ['- a', '- b', '- c'] } },
    { type: 'InstanceReady', inst: 'main:many#1', attempt: 1, line: '- a' },
    { type: 'InstanceReady', inst: 'main:many#2', attempt: 1, line: '- b' },
    { type: 'InstanceReady', inst: 'main:many#3', attempt: 1, line: '- c' },
    { type: 'SlotTaken', inst: 'main:many#1', group: 'main:many' },
    { type: 'SlotTaken', inst: 'main:many#2', group: 'main:many' },
    { type: 'WaitingForSlot', inst: 'main:many#3', group: 'main:many', max: 2 },
    { type: 'EffectRequested', id: 'e3', inst: 'main:many#1', input: { kind: 'turn', inst: 'main:many#1', agent: 'doer', step: 'many', fresh: true, prompt: brief('many').replaceAll('{item}', '1'), outputs: [] } },
    { type: 'EffectStarted', id: 'e3' },
    { type: 'EffectRequested', id: 'e4', inst: 'main:many#2', input: { kind: 'turn', inst: 'main:many#2', agent: 'doer', step: 'many', fresh: true, prompt: brief('many').replaceAll('{item}', '2'), outputs: [] } },
    { type: 'EffectStarted', id: 'e4' },
    { type: 'EffectDone', id: 'e3', result: { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: {} } },
    { type: 'InstanceDone', inst: 'main:many#1' },
    { type: 'SlotTaken', inst: 'main:many#3', group: 'main:many' },
    { type: 'EffectRequested', id: 'e5', inst: 'main:many#3', input: { kind: 'turn', inst: 'main:many#3', agent: 'doer', step: 'many', fresh: true, prompt: brief('many').replaceAll('{item}', '3'), outputs: [] } },
    { type: 'EffectStarted', id: 'e5' },
    { type: 'EffectDone', id: 'e4', result: { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: {} } },
    { type: 'InstanceDone', inst: 'main:many#2' },
    { type: 'EffectDone', id: 'e5', result: { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: {} } },
    { type: 'InstanceDone', inst: 'main:many#3' },
    { type: 'InstanceDone', inst: 'main:many' },
    { type: 'InstanceReady', inst: 'main:ok', attempt: 1 },
    { type: 'AskedPerson', item: 'q1', inst: 'main:ok', kind: 'gate', question: 'Keep it?', answers: ['approve', 'reject'], commentOn: ['reject'], show: [] },
    { type: 'Answered', item: 'q1', answer: 'reject', comment: 'Shorter, please.', by: 'web' },
    { type: 'LoopWentBack', loop: 'main|main.c5', count: 1, max: 1, from: 'main:ok', to: 'main:write', resets: ['main:write', 'main:many', 'main:ok'], feedback: 'Shorter, please.' },
    { type: 'InstanceReady', inst: 'main:write', attempt: 2 },
    ...turn('e6', 'main:write', 'writer', 'write'),
    { type: 'InstanceDone', inst: 'main:write' },
    { type: 'InstanceReady', inst: 'main:many', attempt: 2 },
    { type: 'InstanceDone', inst: 'main:many' },
    { type: 'InstanceReady', inst: 'main:ok', attempt: 2 },
    { type: 'AskedPerson', item: 'q2', inst: 'main:ok', kind: 'gate', question: 'Keep it?', answers: ['approve', 'reject'], commentOn: ['reject'], show: [] },
    { type: 'Answered', item: 'q2', answer: 'approve', by: 'cli' },
    { type: 'InstanceDone', inst: 'main:ok' },
    { type: 'InstanceReady', inst: 'main:done', attempt: 1 },
    { type: 'InstanceDone', inst: 'main:done' },
    { type: 'ScopeEnded', scope: 'main', result: 'success' },
    { type: 'RunEnded', result: 'success', notice: 'Two commits on the run branch.' },
  ];
}

const check = (bodies: B[]) => checkRun({ events: log(bodies), plan: PLAN, definition: WF });
const caught = (bodies: B[]): Invariant[] => [...new Set(check(bodies).violations.map((v) => v.invariant))];
const at = (bodies: B[], pred: (b: B) => boolean) => bodies.findIndex(pred);

describe('oracle', () => {
  it('passes a clean run and reads its states', () => {
    const r = check(clean());
    expect(r.violations, explain(r.violations)).toEqual([]);
    expect(r.ended).toBe('success');
    expect(r.statuses.get('main:ok')).toBe('done');
    expect(r.attempts.get('main:write')).toBe(2);
    expect(r.open).toEqual({ inFlight: 0, asked: 0, halted: 0 });
  });

  const mutations: Array<[string, Invariant, (b: B[]) => B[]]> = [
    ['a gap in seq', 'log', (b) => b],
    ['an event before RunStarted', 'log', (b) => [nth(b, 1), nth(b, 0), ...b.slice(2)]],
    ['an event after RunEnded', 'log', (b) => [...b, { type: 'Stopped' }]],
    ['an event type the contract does not list', 'log', (b) => [...b.slice(0, 3), { type: 'AgentNudged', inst: 'main:write' }, ...b.slice(3)]],
    ['a step that is not in the plan', 'fidelity', (b) => [...b.slice(0, 3), { type: 'InstanceReady', inst: 'main:ghost', attempt: 1 }, ...b.slice(3)]],
    ['a step that starts before an earlier stage is done', 'fidelity', (b) => [...b.slice(0, 3), { type: 'InstanceReady', inst: 'main:ok', attempt: 1 }, ...b.slice(3)]],
    ['a gate answer that is not one of its answers', 'fidelity', (b) => b.map((x) => (x.type === 'Answered' && x.item === 'q2' ? { ...x, answer: 'maybe' } : x))],
    ['a reject with no comment where one is required', 'fidelity', (b) => b.map((x) => (x.type === 'Answered' && x.item === 'q1' ? { type: 'Answered', item: 'q1', answer: 'reject' } : x))],
    ['a loop that goes back more often than its max', 'fidelity', (b) => {
      const i = at(b, (x) => x.type === 'LoopWentBack');
      return [...b.slice(0, i + 1), { ...nth(b, i), count: 2 }, ...b.slice(i + 1)];
    }],
    ['the wrong agent for a step', 'fidelity', (b) => b.map((x) => (x.id === 'e1' && x.type === 'EffectRequested' ? { ...x, input: { ...inputOf(x), agent: 'doer' } } : x))],
    ['a first message that is not the brief', 'fidelity', (b) => b.map((x) => (x.id === 'e1' && x.type === 'EffectRequested' ? { ...x, input: { ...inputOf(x), prompt: 'Do something else entirely.' } } : x))],
    ['a gate that offers other answers than the definition', 'fidelity', (b) => b.map((x) => (x.item === 'q1' && x.type === 'AskedPerson' ? { ...x, answers: ['approve', 'reject', 'skip'] } : x))],
    ['three items working at once with a limit of two', 'limits', (b) => {
      const i = at(b, (x) => x.type === 'WaitingForSlot');
      return [...b.slice(0, i), { type: 'SlotTaken', inst: 'main:many#3', group: 'main:many' }, ...b.slice(i + 1)];
    }],
    ['a turn for an item that waits for a slot', 'limits', (b) => {
      const i = at(b, (x) => x.type === 'WaitingForSlot');
      return [...b.slice(0, i + 1), { type: 'EffectRequested', id: 'x9', inst: 'main:many#3', input: { kind: 'turn', inst: 'main:many#3', agent: 'doer', step: 'many', fresh: true, prompt: brief('many'), outputs: [] } }, ...b.slice(i + 1)];
    }],
    ['a new try with no loop or Retry', 'no-invention', (b) => {
      const i = at(b, (x) => x.type === 'InstanceDone' && x.inst === 'main:write');
      return [...b.slice(0, i + 1), { type: 'InstanceReady', inst: 'main:write', attempt: 2 }, ...b.slice(i + 1)];
    }],
    ['a nudge: the session told something nobody said', 'no-invention', (b) => {
      const i = at(b, (x) => x.type === 'EffectDone' && x.id === 'e1');
      return [...b.slice(0, i + 1), { type: 'EffectRequested', id: 'n1', inst: 'main:write', input: { kind: 'turn', inst: 'main:write', agent: 'writer', step: 'write', fresh: false, prompt: '', say: 'Keep going, you are almost done.', outputs: [] } }, ...b.slice(i + 1)];
    }],
    ['a redo: a finished turn started again on its own', 'no-invention', (b) => {
      const i = at(b, (x) => x.type === 'EffectDone' && x.id === 'e1');
      return [...b.slice(0, i + 1), ...turn('r9', 'main:write', 'writer', 'write'), ...b.slice(i + 1)];
    }],
    ['work while the run is stopped', 'no-invention', (b) => {
      const i = at(b, (x) => x.type === 'InstanceReady' && x.inst === 'main:write');
      return [...b.slice(0, i + 1), { type: 'Stopped' }, ...b.slice(i + 1)];
    }],
    ['work on a halted step without Retry', 'no-invention', (b) => {
      const i = at(b, (x) => x.type === 'InstanceReady' && x.inst === 'main:write');
      return [...b.slice(0, i + 1), { type: 'Halted', inst: 'main:write', why: 'The agent ran out of room.' }, ...b.slice(i + 1)];
    }],
    ['a question skipped without the person', 'no-invention', (b) => {
      const i = at(b, (x) => x.type === 'InstanceReady' && x.inst === 'main:write');
      return [...b.slice(0, i + 1), { type: 'AskedPerson', item: 'qx', inst: 'main:write', kind: 'question', question: 'Which?', answers: [], commentOn: [], show: [] }, { type: 'StepSkipped', inst: 'main:write' }, ...b.slice(i + 1)];
    }],
    ['an effect asked twice under one id', 'exactly-once', (b) => {
      const i = at(b, (x) => x.id === 'e1' && x.type === 'EffectRequested');
      return [...b.slice(0, i + 1), nth(b, i), ...b.slice(i + 1)];
    }],
    ['two results for one effect', 'exactly-once', (b) => {
      const i = at(b, (x) => x.id === 'e1' && x.type === 'EffectDone');
      return [...b.slice(0, i + 1), nth(b, i), ...b.slice(i + 1)];
    }],
    ['a result nobody asked for', 'exactly-once', (b) => [...b.slice(0, 4), { type: 'EffectDone', id: 'zz', result: { kind: 'commit' } }, ...b.slice(4)]],
    ['a result recorded after Stop gave the effect up', 'exactly-once', (b) => {
      const i = at(b, (x) => x.id === 'e1' && x.type === 'EffectDone');
      return [...b.slice(0, i), { type: 'Stopped' }, nth(b, i), { type: 'Resumed' }, ...b.slice(i + 1)];
    }],
    ['an answer of another kind than asked', 'exactly-once', (b) => b.map((x) => (x.id === 'e2' && x.type === 'EffectDone' ? { ...x, result: { kind: 'snapshot', hashes: {} } } : x))],
    ['a merge done twice with no new work between', 'exactly-once', (b) => {
      const i = at(b, (x) => x.type === 'InstanceDone' && x.inst === 'main:write');
      const ig: B[] = [
        { type: 'EffectRequested', id: 'm1', inst: 'main:write', input: { kind: 'integrate', inst: 'main:write', branches: ['b1'] } },
        { type: 'EffectDone', id: 'm1', result: { kind: 'integrate', ok: true } },
        { type: 'EffectRequested', id: 'm2', inst: 'main:write', input: { kind: 'integrate', inst: 'main:write', branches: ['b1'] } },
        { type: 'EffectDone', id: 'm2', result: { kind: 'integrate', ok: true } },
      ];
      return [...b.slice(0, i), ...ig, ...b.slice(i)];
    }],
    ['an answer to an item answered already', 'exactly-once', (b) => {
      const i = at(b, (x) => x.type === 'Answered' && x.item === 'q2');
      return [...b.slice(0, i + 1), nth(b, i), ...b.slice(i + 1)];
    }],
    ['an answer taken for a question its step no longer needs', 'honest-status', (b) => {
      const i = at(b, (x) => x.type === 'InstanceDone' && x.inst === 'main:write');
      return [...b.slice(0, i), { type: 'AskedPerson', item: 'qx', inst: 'main:write', kind: 'question', question: 'Which?', answers: [], commentOn: [], show: [] }, nth(b, i), { type: 'Answered', item: 'qx', answer: 'Late.' }, ...b.slice(i + 1)];
    }],
    ['words sent to a step that is not working', 'honest-status', (b) => [...b.slice(0, 3), { type: 'Messaged', inst: 'main:ok', text: 'Hurry up.' }, ...b.slice(3)]],
    ['a message "not taken" that was never sent', 'exactly-once', (b) => {
      const i = at(b, (x) => x.id === 'e1' && x.type === 'EffectRequested');
      return [...b.slice(0, i + 1), { type: 'MessageNotTaken', inst: 'main:write', why: 'Its turn ended as they arrived.' }, ...b.slice(i + 1)];
    }],
    ['one message "not taken" twice', 'exactly-once', (b) => {
      const i = at(b, (x) => x.id === 'e1' && x.type === 'EffectRequested');
      const not: B = { type: 'MessageNotTaken', inst: 'main:write', why: 'Its turn ended as they arrived.' };
      return [...b.slice(0, i + 1), { type: 'Messaged', inst: 'main:write', text: 'Also the footer.' }, not, not, ...b.slice(i + 1)];
    }],
    ['a turn answered that was never recorded as started', 'exactly-once', (b) => b.filter((x) => !(x.type === 'EffectStarted' && x.id === 'e1'))],
    ['a list recorded as started (only turns and scripts are)', 'honest-status', (b) => {
      const i = at(b, (x) => x.id === 'e2' && x.type === 'EffectRequested');
      return [...b.slice(0, i + 1), { type: 'EffectStarted', id: 'e2' }, ...b.slice(i + 1)];
    }],
    ['a step cancelled where no join: first applies', 'no-invention', (b) => {
      const i = at(b, (x) => x.id === 'e1' && x.type === 'EffectStarted');
      return [...b.slice(0, i + 1), { type: 'Cancelled', inst: 'main:write', why: 'Another was done first.' }, ...b.slice(i + 1)];
    }],
    ['a step carried that the start did not name', 'fidelity', (b) => [...b.slice(0, 2), { type: 'InstanceCarried', inst: 'main:write', run: 'r0', commit: 'a'.repeat(40) }, ...b.slice(2)]],
    ['a note reported delivered that no worker delivered', 'honest-status', (b) => {
      const i = at(b, (x) => x.id === 'e1' && x.type === 'EffectDone');
      return [...b.slice(0, i + 1), { type: 'MessageDelivered', inst: 'main:write', to: 'main:ok', file: 'note.md', hash: 'h1' }, ...b.slice(i + 1)];
    }],
    ['done from pending (a step that never started)', 'honest-status', (b) => [...b.slice(0, 3), { type: 'InstanceDone', inst: 'main:ok' }, ...b.slice(3)]],
    ['Retry on a step that is not halted', 'honest-status', (b) => [...b.slice(0, 5), { type: 'RetryPressed', inst: 'main:write' }, ...b.slice(5)]],
    ['an answer to something nobody asked', 'honest-status', (b) => [...b.slice(0, 5), { type: 'Answered', item: 'nope', answer: 'yes' }, ...b.slice(5)]],
    ['a loop that miscounts its tries', 'honest-status', (b) => b.map((x) => (x.type === 'LoopWentBack' ? { ...x, count: 3, max: 5 } : x))],
    ['an id that is not structured', 'identity', (b) => [...b.slice(0, 3), { type: 'InstanceReady', inst: 'main.write', attempt: 1 }, ...b.slice(3)]],
    ['an instance in a scope never opened', 'identity', (b) => [...b.slice(0, 3), { type: 'InstanceReady', inst: 'main/x#1:write', attempt: 1 }, ...b.slice(3)]],
    ['platform words in a prompt', 'generic', (b) => b.map((x) => (x.id === 'e1' && x.type === 'EffectRequested' ? { ...x, input: { ...inputOf(x), prompt: `${brief('write')}\n\nWhen you finish, run bash .flowbench/bin/fb.sh step done.` } } : x))],
    ['a status line the agent must print', 'generic', (b) => b.map((x) => (x.id === 'e1' && x.type === 'EffectRequested' ? { ...x, input: { ...inputOf(x), prompt: `${brief('write')}\n\nEnd with STATUS: DONE.` } } : x))],
  ];

  for (const [name, inv, mutate] of mutations)
    it(`catches ${name} (${inv})`, () => {
      let events = log(mutate(clean()));
      if (name === 'a gap in seq') events = events.map((e, i) => (i > 5 ? { ...e, seq: e.seq + 1 } : e));
      const r = checkRun({ events, plan: PLAN, definition: WF });
      const got = [...new Set(r.violations.map((v) => v.invariant))];
      expect(got, `expected ${inv}, got:\n${explain(r.violations)}`).toContain(inv);
    });

  it('takes words sent to working steps, and one "not taken" for each that was not', () => {
    const b = clean();
    const i = at(b, (x) => x.id === 'e1' && x.type === 'EffectRequested');
    const bodies: B[] = [...b.slice(0, i + 1), { type: 'Messaged', inst: 'main:write', text: 'Also the footer.', by: 'assaf' }, { type: 'Messaged', inst: 'main:write', text: 'And the header.' }, { type: 'MessageNotTaken', inst: 'main:write', why: 'Its turn ended as they arrived.' }, ...b.slice(i + 1)];
    const r = check(bodies);
    expect(r.violations, explain(r.violations)).toEqual([]);
  });

  it('does not take a workflow’s own words for platform words', () => {
    const wf: unknown = JSON.parse(JSON.stringify(WF).replace('Write the list for the request.', 'Write the list. Mention FlowBench, the engine we are building.'));
    const plan = planOf(wf);
    const text = briefIn(plan, 'write');
    const b = clean().map((x) => (x.id === 'e1' && x.type === 'EffectRequested' ? { ...x, input: { ...inputOf(x), prompt: text } } : x));
    const r = checkRun({ events: log(b), plan, definition: wf });
    expect(r.violations.filter((v) => v.invariant === 'generic')).toEqual([]);
  });

  const e1b: B[] = [
    { type: 'EffectRequested', id: 'e1b', inst: 'main:write', input: { kind: 'turn', inst: 'main:write', agent: 'writer', step: 'write', fresh: true, prompt: brief('write'), outputs: [] } },
    { type: 'EffectStarted', id: 'e1b' },
    { type: 'EffectDone', id: 'e1b', result: { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: {} } },
  ];

  it('gives the same outcome for a run and its crashed-and-resumed twin (a turn not yet started is simply asked again)', () => {
    const plain = clean();
    const i = at(plain, (x) => x.id === 'e1' && x.type === 'EffectStarted');
    const crashed: B[] = [...plain.slice(0, i), { type: 'Resumed', crash: true }, ...e1b, ...plain.slice(i + 2)];
    expect(check(crashed).violations, explain(check(crashed).violations)).toEqual([]);
    expect(outcomeOf(log(crashed))).toEqual(outcomeOf(log(plain)));
  });

  it('a turn that had started when the engine went down halts; only Retry runs it again (D6)', () => {
    const plain = clean();
    const i = at(plain, (x) => x.id === 'e1' && x.type === 'EffectDone');
    const halted: B[] = [...plain.slice(0, i), { type: 'Resumed', crash: true }, { type: 'Halted', inst: 'main:write', why: 'It may have done part of its work when the engine went down.' }, { type: 'RetryPressed', inst: 'main:write' }, ...e1b, ...plain.slice(i + 1)];
    expect(check(halted).violations, explain(check(halted).violations)).toEqual([]);
    expect(outcomeOf(log(halted))).toEqual(outcomeOf(log(plain)));
    const redone: B[] = [...plain.slice(0, i), { type: 'Resumed', crash: true }, ...e1b, ...plain.slice(i + 1)];
    expect(check(redone).violations.map((v) => v.invariant)).toContain('no-invention');
  });

  it('counts a Retry on an exhausted loop as one more try, not a broken budget', () => {
    const b = clean();
    const i = at(b, (x) => x.type === 'Answered' && x.item === 'q2');
    const more: B[] = [
      { type: 'Answered', item: 'q2', answer: 'reject', comment: 'Still too long.' },
      { type: 'Halted', inst: 'main:ok', why: 'Sent back once; no tries left.', loop: 'main|main.c5' },
      { type: 'RetryPressed', inst: 'main:ok', note: 'One more.' },
      { type: 'LoopWentBack', loop: 'main|main.c5', count: 1, max: 1, from: 'main:ok', to: 'main:write', resets: ['main:write', 'main:many', 'main:ok'], feedback: 'One more.' },
    ];
    const r = check([...b.slice(0, i), ...more]);
    expect(r.violations, explain(r.violations)).toEqual([]);
    expect(caught([...b.slice(0, i), ...more, nth(more, 3)])).toContain('fidelity');
  });
});

describe('event shapes', () => {
  it('accepts every event of the clean run and names what is wrong otherwise', () => {
    for (const e of log(clean())) expect(shapeProblems(e)).toEqual([]);
    expect(shapeProblems({ type: 'Halted', seq: 1, at: new Date().toISOString(), inst: 'main:a' })[0]).toMatch(/^why: .*expected string/);
    expect(shapeProblems({ type: 'EffectRequested', seq: 1, at: new Date().toISOString(), id: 'x', input: { kind: 'teleport' } })[0]).toMatch(/^input\.kind: /);
    expect(shapeProblems({ type: 'RunEnded', seq: 0, at: 'yesterday', result: 'success', notice: '' })[0]).toMatch(/seq: .*; at: /);
  });

  it('refuses a field engine/1 does not list (the contract is strict; a new field is a new contract version)', () => {
    expect(shapeProblems({ type: 'InstanceDone', seq: 1, at: new Date().toISOString(), inst: 'main:a', tookMs: 12 })[0]).toMatch(/tookMs/);
  });
});

describe('identity grammar (from the contract)', () => {
  it.each(['main:write', 'main:many#3', 'main/build:implement', 'main/build#2:implement', 'main/build#2/tests#1:run#4'])('%s is an instance', (id) => { expect(INST_RE.test(id)).toBe(true); });
  it.each(['main.write', 'main:', ':write', 'main:write#0', 'main/build#2', 'main:wr ite', 'main//b:x'])('%s is not', (id) => { expect(INST_RE.test(id)).toBe(false); });
  it('takes ids apart and back the way the contract says', () => {
    expect(parseInstId('main/build#2/tests#1:run#4')).toEqual({ scope: 'main/build#2/tests#1', step: 'run', n: 4 });
    expect(ownerId('main:many#3')).toBe('main:many');
    expect(openerId('main/build#2')).toBe('main:build#2');
    expect(openerId('main')).toBeUndefined();
    expect(SCOPE_RE.test('main/build#2/tests#1')).toBe(true);
  });
});
