import { describe, expect, it } from 'vitest';
import type { Manifest } from '@flowbench/schema';
import { parseLog } from '../src/runs/fb.js';
import { reviewRun, type ReviewInput } from '../src/runs/review.js';
import type { Lane, NeedsItem, RunView, StepRow, TranscriptLine } from '../src/runs/types.js';

const step = (id: string, kind: string, name: string, stage: number, extra: Record<string, unknown> = {}) => ({ id, kind, name, stage, inputs: [], outputs: [], reportLine: '', depth: 0, ...extra });
const conn = (id: string, from: string, to: string, kind = 'handoff') => ({ id, kind, from: { step: from, port: 'out' }, to: { step: to, port: 'in' } });

/** start → plan → build (copies of `piece`) → check ⟲ build (loop, 2 tries) → approve (gate) → done */
const M = {
  format: 'flowbench.manifest/v1',
  harness: { name: 'x', version: '1', sourceHash: 'x', compilerVersion: '1', kitVersion: '1' },
  runDir: '.work/runs/{run}',
  entries: [{ trigger: 'start', command: '/x', skill: 'x', workflow: 'main' }],
  workflows: [
    {
      id: 'main',
      name: 'Main',
      skill: 'main-run',
      stages: [['start'], ['plan'], ['build'], ['check'], ['approve'], ['done']],
      steps: [
        step('start', 'trigger', 'Start', 0),
        step('plan', 'agent', 'Plan', 1, { agent: 'planner', outputs: [{ port: 'plan', path: '.work/runs/{run}/plan.md' }] }),
        step('build', 'workflow', 'Build', 2, { workflow: 'piece' }),
        step('check', 'script', 'Check', 3, { script: 'check' }),
        step('approve', 'gate', 'Approve', 4),
        step('done', 'end', 'Done', 5),
      ],
      connections: [conn('c1', 'start', 'plan'), conn('c2', 'plan', 'build', 'dispatch'), conn('c3', 'build', 'check'), conn('c4', 'check', 'build', 'loop'), conn('c5', 'check', 'approve'), conn('c6', 'approve', 'done')],
      loops: [{ connection: 'c4', from: 'check', to: 'build', maxAttempts: 2, counter: 'loops/main.c4.count', onExhausted: 'halt' }],
      gates: [{ step: 'approve', question: 'Ship?', approvers: [], decisions: [{ decision: 'approve', connection: 'c6', to: 'done', advances: true }] }],
    },
    {
      id: 'piece',
      name: 'Piece',
      skill: 'piece-run',
      stages: [['go'], ['code']],
      steps: [step('go', 'trigger', 'Go', 0), step('code', 'agent', 'Code', 1, { agent: 'coder' })],
      connections: [conn('p1', 'go', 'code')],
      loops: [],
      gates: [],
    },
  ],
  agents: [
    { name: 'planner', file: 'a', model: 'opus' },
    { name: 'coder', file: 'b', model: 'inherit' },
  ],
  artifacts: [],
  scripts: [],
  params: [],
  permissions: { allow: [], ask: [], deny: [] },
} as unknown as Manifest;

const row = (key: string, name: string, kind: string, status?: StepRow['status'], extra: Partial<StepRow> = {}): StepRow => ({ key, name, kind, depth: 0, ...(status ? { status } : {}), ...extra });
const tk = (total: number) => ({ input: total, output: 0, total });
const lane = (id: string, key: string, who: string, tokens?: number): Lane => ({ id, key, kind: 'agent', who, state: 'done', ...(tokens ? { tokens: tk(tokens) } : {}) });

function view(o: Partial<RunView> = {}): RunView {
  return {
    rid: 'r1',
    runId: 'run-1',
    folder: '/x',
    folderName: 'x',
    command: '/x',
    workflow: 'Main',
    workflowId: 'main',
    state: 'done',
    startedAt: '2026-12-02T10:00:00Z',
    endedAt: '2026-12-02T11:00:00Z',
    open: 0,
    steps: [],
    lanes: [],
    items: [],
    files: [],
    ...o,
  };
}

const LOG = `
- 2026-12-02T10:00:00Z run started
- 2026-12-02T10:00:01Z STEP main.plan start
- 2026-12-02T10:05:00Z STEP main.plan done
- 2026-12-02T10:05:01Z STEP main.build start
- 2026-12-02T10:05:02Z STEP piece.1.code start
- 2026-12-02T10:05:02Z STEP piece.2.code start
- 2026-12-02T10:10:00Z HALTED main.build: Build · 2 conflicts with work merged since it began in src/api.ts, src/db.ts. Retry does it again on the run branch as it is now; or merge b2 into the run branch yourself, then Retry.
- 2026-12-02T10:20:00Z STEP main.build start
- 2026-12-02T10:25:00Z STEP main.build done
- 2026-12-02T10:25:01Z STEP main.check start
- 2026-12-02T10:26:00Z STEP main.check failed
- 2026-12-02T10:26:01Z ATTEMPT main.c4 1/2 (re-runs: main.build)
- 2026-12-02T10:26:02Z STEP main.build start
- 2026-12-02T10:30:00Z STEP main.build done
- 2026-12-02T10:30:01Z STEP main.check start
- 2026-12-02T10:31:00Z STEP main.check failed
- 2026-12-02T10:31:01Z ATTEMPT main.c4 2/2 (re-runs: main.build)
- 2026-12-02T10:31:02Z STEP main.build start
- 2026-12-02T10:35:00Z STEP main.build done
- 2026-12-02T10:35:01Z STEP main.check start
- 2026-12-02T10:36:00Z STEP main.check done
- 2026-12-02T10:36:01Z WAIT main.approve gate
- 2026-12-02T10:58:00Z GATE main.approve approve
- 2026-12-02T10:58:01Z STEP main.done done
`;

const gateItem: NeedsItem = { id: 'g', rid: 'r1', kind: 'gate', key: 'main.approve', step: 'Approve', question: 'Ship?', answers: [], show: [], since: '2026-12-02T10:36:01Z', answered: { answer: 'approve', label: 'Approve', at: '2026-12-02T10:58:00Z', by: 'you' } };

function input(o: Partial<ReviewInput> = {}): ReviewInput {
  return {
    rid: 'r1',
    manifest: M,
    view: view({
      steps: [
        row('main.start', 'Start', 'trigger', 'done'),
        row('main.plan', 'Plan', 'agent', 'done', { outputs: ['.work/runs/run-1/plan.md'], made: ['.work/runs/run-1/plan.md'] }),
        row('main.build', 'Build', 'workflow', 'done'),
        row('main.check', 'Check', 'script', 'done'),
        row('main.approve', 'Approve', 'gate', 'done'),
        row('main.done', 'Done', 'end', 'done'),
      ],
      lanes: [lane('e-plan', 'main.plan', 'planner', 10_000), lane('e-c1', 'piece.1.code', 'coder', 400_000), lane('e-c2', 'piece.2.code', 'coder', 300_000)],
      items: [gateItem],
      tokens: tk(710_000),
    }),
    log: parseLog(LOG),
    lines: [],
    feedback: { 'main.c4': '3 tests failed: test_api_list\n...' },
    now: '2026-12-02T12:00:00Z',
    ...o,
  };
}

describe('reviewRun', () => {
  it('holds a run that went as defined to every check', () => {
    const r = reviewRun(input());
    expect(r.recorded).toBe(true);
    expect(r.checks.map((c) => [c.id, c.ok])).toEqual([
      ['order', true],
      ['agents', true],
      ['loops', true],
      ['gates', true],
      ['outputs', true],
    ]);
    expect(r.checks.find((c) => c.id === 'loops')!.checked).toBe(2);
  });

  it('says what did not run as defined', () => {
    const bad = LOG.replace('- 2026-12-02T10:25:01Z STEP main.check start', '- 2026-12-02T10:04:00Z STEP main.check start').replace('ATTEMPT main.c4 2/2', 'ATTEMPT main.c4 3/2');
    const r = reviewRun(
      input({
        log: parseLog(bad),
        view: view({ lanes: [lane('e-plan', 'main.plan', 'helper')], steps: [row('main.plan', 'Plan', 'agent', 'done', { outputs: ['p.md'], made: [] })], items: [] }),
      }),
    );
    const failed = Object.fromEntries(r.checks.filter((c) => !c.ok).map((c) => [c.id, c.issues!.map((i) => i.text)]));
    expect(failed.order).toEqual(['Check started before Build had finished']);
    expect(failed.agents).toEqual(['helper worked at Plan; the workflow names planner']);
    expect(failed.loops).toEqual(['Check sent Build back: try 3, the workflow allows 2']);
    expect(failed.gates).toEqual(['Approve was decided "approve" with no answer from a person on record']);
    expect(failed.outputs).toEqual(['Plan is done without p.md']);
  });

  it('counts each step as it ran: starts, time, tokens of its copies, waits', () => {
    const r = reviewRun(input());
    const build = r.steps.find((s) => s.key === 'main.build')!;
    expect(build).toMatchObject({ runs: 4, agents: 2, tokens: 700_000, halts: 1 });
    expect(build.ms).toBe((299 + 300 + 238 + 238) * 1000);
    expect(r.steps.find((s) => s.key === 'main.approve')).toMatchObject({ runs: 1, waitedMs: 21 * 60_000 + 59_000, asked: 1 });
    expect(r.waitedMs).toBe(21 * 60_000 + 59_000);
  });

  it('notes what is worth a look, with its evidence', () => {
    const lines: TranscriptLine[] = Array.from({ length: 4 }, (_, n) => ({ at: `2026-12-02T10:0${n}:00Z`, kind: 'tool', text: 'bash fb.sh', ok: false, error: 'bash: command not found', lane: 'e-c1', by: 'coder · 1' }));
    const q = (n: number): NeedsItem => ({ id: `q${n}`, rid: 'r1', kind: 'question', key: 'piece.1.code', step: 'Code', asks: 'coder', lane: 'e-c1', question: 'Which file should I edit?', answers: [], show: [], since: `2026-12-02T10:1${n}:00Z`, answered: { answer: 'reply', label: 'Send', at: `2026-12-02T10:1${n}:30Z`, by: 'you' } });
    const base = input();
    const r = reviewRun({ ...base, lines, view: { ...base.view, items: [gateItem, q(1), q(2)] } });
    const titles = r.notes.map((n) => n.title);
    expect(titles).toContain('Check sent Build back twice (it allows 2)');
    expect(titles).toContain('Work done side by side changed the same files (src/api.ts, src/db.ts): 1 merge conflict');
    expect(titles).toContain('coder asked the same thing twice at Code');
    expect(titles).toContain('coder · 1: 4 tool calls failed the same way');
    expect(titles).toContain("Build used 99% of the run's tokens (700k)");
    // a model picked for the run is the person's pick: a note, not a failed check
    const picked = reviewRun({ ...base, model: 'haiku' }).notes.find((n) => n.kind === 'model')!;
    expect(picked.title).toBe('Agents ran on haiku, the model picked for this run; planner’s definition says opus');
    // the conflict halt is told once, by the conflict note
    expect(r.notes.filter((n) => n.kind === 'halt')).toEqual([]);
    expect(r.notes.find((n) => n.kind === 'loop')!.refs[0]!.text).toBe('Last feedback: 3 tests failed: test_api_list ...');
  });

  it('says a run with no step lines cannot be checked', () => {
    const r = reviewRun(input({ log: parseLog('- 2026-12-02T10:00:00Z run started\n') }));
    expect(r.recorded).toBe(false);
    expect(r.checks).toEqual([]);
  });
});
