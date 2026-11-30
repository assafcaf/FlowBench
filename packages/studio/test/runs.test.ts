/**
 * Runs from the app (design §3.3–3.7) against a fake in-process ACP agent and a fake `Fb` runner
 * that keeps the run folder the way fb.sh does (state lines, log.md, waits/*.wait, abandoned).
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { agent as agentApp, methods, type ClientApp, type ContentBlock } from '@agentclientprotocol/sdk';
import type { Manifest } from '@flowbench/schema';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  agentOf,
  claudeMiddleware,
  configStore,
  createRunManager,
  deriveRun,
  INTERRUPTED,
  LINE2,
  parseLog,
  parseActions,
  agentAsks,
  runBrief,
  parseState,
  parseWait,
  promptLine1,
  realPath,
  ridOf,
  runAcpTurn,
  runStore,
  savedChats,
  stepRows,
  waitItem,
  type Fb,
  type RunEvent,
  type RunManager,
  type RunRecord,
  type StudioEvent,
} from '../src/index.js';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-runs-')));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const MANIFEST = {
  format: 'flowbench.manifest/v1',
  harness: { name: 'feature', version: '0.1.0', sourceHash: 'x', compilerVersion: '0.1.0', kitVersion: '0.5.0' },
  runDir: '.work/runs/{run}',
  entries: [{ trigger: 'start', command: '/feature', skill: 'feature', workflow: 'main' }],
  workflows: [
    {
      id: 'main',
      name: 'Feature',
      skill: 'main-run',
      stages: [['start'], ['design'], ['approve'], ['implement'], ['done']],
      steps: [
        { id: 'start', kind: 'trigger', name: 'Start', stage: 0, inputs: [], outputs: [{ port: 'request', artifact: 'request', path: '.work/runs/{run}/request.md' }], reportLine: '', depth: 0 },
        { id: 'design', kind: 'agent', name: 'Design', stage: 1, inputs: [], outputs: [], reportLine: '', depth: 0 },
        { id: 'approve', kind: 'gate', name: 'Approve design', stage: 2, inputs: [], outputs: [], reportLine: '', depth: 0 },
        { id: 'implement', kind: 'agent', name: 'Implement', stage: 3, inputs: [], outputs: [], reportLine: '', depth: 1 },
        { id: 'done', kind: 'end', name: 'Done', stage: 4, inputs: [], outputs: [], reportLine: '', depth: 0 },
      ],
      connections: [],
      loops: [{ connection: 'c6', from: 'approve', to: 'design', maxAttempts: 3, counter: 'loops/main.c6.count', onExhausted: 'halt' }],
      gates: [
        {
          step: 'approve',
          question: 'Build this design?',
          approvers: ['tech-lead'],
          decisions: [
            { decision: 'approve', connection: 'c7', to: 'implement', advances: true },
            { decision: 'reject', connection: 'c6', to: 'design', advances: false },
          ],
        },
      ],
    },
  ],
  agents: [],
  artifacts: [],
  scripts: [],
  params: [],
  permissions: { allow: [], ask: [], deny: [] },
} as unknown as Manifest;

const T0 = '2026-11-30T07:00:00Z';

/* ─────────────────────────── a fake fb.sh over a real folder ─────────────────────────── */

interface FakeFb {
  fb: Fb;
  calls: string[][];
  /** Extra `fb.sh state` lines (STEP, GATE, LOOP…). WAIT and BRANCH lines come from the folder. */
  state: string[];
  dir: () => string;
  preflight: string;
  runStart?: { code: number; stdout: string; stderr: string };
  /** The folder each call ran in, beside `calls`. */
  at: string[];
}

function makeFolder(name: string): string {
  const f = join(TMP, name);
  mkdirSync(join(f, '.flowbench'), { recursive: true });
  writeFileSync(join(f, '.flowbench', 'manifest.json'), JSON.stringify(MANIFEST));
  return f;
}

/** With `worktree`, `run-start --worktree` makes `.work/run-wt/<id>` and prints its DIR line, as fb.sh does. */
function fakeFb(folder: string, runId = 'feature-20261130-070000', o: { worktree?: boolean } = {}): FakeFb {
  const dir = join(folder, '.work', 'runs', runId);
  const log = (text: string) => writeFileSync(join(dir, 'log.md'), `${readFileSync(join(dir, 'log.md'), 'utf8')}- ${T0} ${text}\n`);
  const self: FakeFb = {
    calls: [],
    at: [],
    state: [],
    dir: () => dir,
    preflight: 'ok    harness\nPREFLIGHT OK\n',
    fb: async (f, args, stdin) => {
      self.calls.push(args);
      self.at.push(f);
      const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
      switch (args[0]) {
        case 'preflight':
          return ok(self.preflight);
        case 'run-start':
          if (self.runStart) return self.runStart;
          if (args.includes('--new')) {
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, 'log.md'), `# Run ${runId}\n\n- ${T0} run started (/feature) on branch flowbench/${runId} from HEAD\n`);
            if (o.worktree && args.includes('--worktree')) {
              const wt = join(folder, '.work', 'run-wt', runId);
              mkdirSync(join(wt, '.flowbench'), { recursive: true });
              writeFileSync(join(wt, '.flowbench', 'manifest.json'), JSON.stringify(MANIFEST));
              return ok(`BRANCH flowbench/${runId}\nDIR ${wt}\nRUN ${runId}\n`);
            }
            return ok(`BRANCH flowbench/${runId}\nRUN ${runId}\n`);
          }
          return ok(`BRANCH flowbench/${runId}\nRESUME ${runId}\n`);
        case 'put': {
          const rel = args[2]!.replace(`.work/runs/${runId}/`, '');
          writeFileSync(join(dir, rel), stdin ?? '');
          return ok(`PUT ${rel}\n`);
        }
        case 'state': {
          const waits = existsSync(join(dir, 'waits')) ? readdirSync(join(dir, 'waits')) : [];
          const w = waits.map((f) => {
            const p = parseWait(f.replace(/\.wait$/, ''), readFileSync(join(dir, 'waits', f), 'utf8'))!;
            return `WAIT ${p.key} ${p.kind} "${p.question.replace(/"/g, "'")}"`;
          });
          return ok([...self.state, ...w, `BRANCH flowbench/${runId}`].join('\n') + '\n');
        }
        case 'abandon':
          writeFileSync(join(dir, 'abandoned'), `${T0}\t${args[2]}\n`);
          rmSync(join(dir, 'waits'), { recursive: true, force: true });
          log(`ABANDONED: ${args[2]}`);
          return ok(`ABANDONED ${runId}\n`);
        default:
          return { code: 2, stdout: '', stderr: `fb.sh: unknown ${args[0]}` };
      }
    },
  };
  return self;
}

function writeWait(dir: string, key: string, f: Record<string, string>): void {
  mkdirSync(join(dir, 'waits'), { recursive: true });
  writeFileSync(join(dir, 'waits', `${key}.wait`), Object.entries(f).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
}

const GATE_WAIT = { kind: 'gate', question: 'Build this design?', answers: 'approve,reject', comment: 'reject', show: '.work/runs/feature-20261130-070000/design.md', ask: 'tech-lead', since: '2026-11-30T07:40:00Z' };

/* ───────────────────────────── a fake ACP agent ───────────────────────────── */

interface TurnCtx {
  say: (text: string) => Promise<void>;
  update: (u: Record<string, unknown>) => Promise<void>;
  tool: (title: string, ok?: boolean) => Promise<void>;
  ask: (title: string, rawInput: Record<string, unknown>) => Promise<unknown>;
  signal: { cancelled: boolean };
}

interface FakeAgent {
  newSessions: Array<{ mcpServers: unknown; _meta: unknown }>;
  /** cwd and additionalDirectories of each new or resumed session. */
  cwds: Array<{ cwd: string; extra?: string[] }>;
  resumed: Array<{ sessionId: string; _meta: unknown }>;
  prompts: ContentBlock[][];
  /** One behaviour per prompt, in order; the default just says "Ok." */
  turns: Array<(c: TurnCtx) => Promise<void>>;
  connect: (app: ClientApp) => { agent: never; close: () => void };
  /** Say it takes a message mid-turn (ACP `_session/steering`); what it was given while a turn ran. */
  steering?: boolean;
  steered: string[];
}

function fakeAgent(): FakeAgent {
  const self: FakeAgent = { newSessions: [], cwds: [], resumed: [], prompts: [], turns: [], connect: undefined as never, steered: [] };
  let cancel = { cancelled: false };
  let running = false;
  const app = agentApp({ name: 'fake-claude' })
    .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, systemPrompt: {} } }, authMethods: [], ...(self.steering ? { _meta: { steering: { supported: true } } } : {}) }))
    .onRequest('_session/steering' as never, ((p: unknown) => p) as never, (({ params }: { params: { prompt: Array<{ text: string }> } }) => {
      if (!running) return { outcome: 'promptRequired', reason: 'noRunningTurn' };
      self.steered.push(params.prompt[0]!.text);
      return { outcome: 'injected' };
    }) as never)
    .onRequest(methods.agent.session.new, ({ params }) => {
      self.newSessions.push({ mcpServers: params.mcpServers, _meta: params._meta });
      self.cwds.push({ cwd: params.cwd, ...(params.additionalDirectories ? { extra: params.additionalDirectories } : {}) });
      return { sessionId: `s${self.newSessions.length}` };
    })
    .onRequest(methods.agent.session.resume, ({ params }) => {
      self.resumed.push({ sessionId: params.sessionId, _meta: params._meta });
      self.cwds.push({ cwd: params.cwd, ...(params.additionalDirectories ? { extra: params.additionalDirectories } : {}) });
      return {};
    })
    .onNotification(methods.agent.session.cancel, () => {
      cancel.cancelled = true;
    })
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
      self.prompts.push(params.prompt);
      cancel = { cancelled: false };
      const sessionId = params.sessionId;
      const ctx: TurnCtx = {
        signal: cancel,
        update: (u) => client.notify(methods.client.session.update, { sessionId, update: u as never }),
        say: (text) => client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } }),
        tool: (title, ok = true) => client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: title, title, kind: 'execute', status: ok ? 'completed' : 'failed' } }),
        ask: async (title, rawInput) =>
          (
            await client.request(methods.client.session.requestPermission, {
              sessionId,
              toolCall: { toolCallId: `p-${title}`, title, kind: 'execute', rawInput },
              options: [
                { optionId: 'once', name: 'Allow', kind: 'allow_once' },
                { optionId: 'always', name: 'Always allow Bash(npm test:*)', kind: 'allow_always' },
                { optionId: 'no', name: 'Reject', kind: 'reject_once' },
              ],
            })
          ).outcome,
      };
      const b = self.turns.shift();
      running = true;
      try {
        if (b) await b(ctx);
        else await ctx.say('Ok.');
      } finally {
        running = false;
      }
      return { stopReason: cancel.cancelled ? ('cancelled' as const) : ('end_turn' as const) };
    });
  self.connect = ((cApp: ClientApp) => {
    const c = cApp.connect(app);
    return { agent: c.agent, close: () => c.close() };
  }) as never;
  return self;
}

const claude = agentOf('claude')!;
let n = 0;
function setup(o: { runId?: string } = {}) {
  const folder = makeFolder(`f${++n}`);
  const fake = fakeFb(folder, o.runId);
  const ag = fakeAgent();
  const root = join(TMP, `root${n}`);
  const streams = new Set<(e: RunEvent) => void>();
  const runs = createRunManager({ root, readDirs: [folder], agent: () => ({ agent: claude }), fb: fake.fb, connect: ag.connect as never, refreshMs: 50, streams });
  return { folder, fake, ag, root, runs, streams, rid: ridOf(folder, o.runId ?? 'feature-20261130-070000') };
}

const promptText = (p: ContentBlock[] | undefined) => (p ?? []).map((b) => (b.type === 'text' ? b.text : '')).join('');
const until = async (f: () => boolean | Promise<boolean>, ms = 3000) => {
  for (let i = 0; i < ms / 10; i++) {
    if (await f()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out');
};

/* ─────────────────────────────── parsing and deriving ─────────────────────────────── */

describe('fb.sh state and log.md', () => {
  const state = parseState(
    [
      'STEP main.approve done',
      'STEP main.design start',
      'STEP main.implement.2 done',
      'STEP main.implement.1 start',
      'CHECK main.design.lint done',
      'GATE main.approve reject "too big"',
      'LOOP main.c6 1',
      'RETRY main.c6 1/3',
      'WAIT main.approve gate "Build this design?"',
      'BRANCH flowbench/x',
    ].join('\n'),
  );
  const log = parseLog(
    [
      '# Run x',
      '',
      '- 2026-11-30T07:00:00Z run started (/feature)',
      '- 2026-11-30T07:01:00Z STEP main.design start',
      '- 2026-11-30T07:05:00Z STEP main.design done',
      '- 2026-11-30T07:06:00Z GATE main.approve reject: too big',
      '- 2026-11-30T07:06:01Z ATTEMPT main.c6 1/3 (re-runs: main.design)',
      '- 2026-11-30T07:07:00Z STEP main.design start',
      '- 2026-11-30T07:08:00Z STEP main.implement.2 start',
      '- 2026-11-30T07:09:00Z STEP main.implement.2 done',
    ].join('\n'),
  );

  it('parses every line kind, the WAIT line by its regex', () => {
    expect(state.steps).toMatchObject({ 'main.design': 'start', 'main.approve': 'done', 'main.implement.1': 'start' });
    expect(state.steps['main.design.lint']).toBeUndefined();
    expect(state.gates['main.approve']).toEqual({ decision: 'reject', comment: 'too big' });
    expect(state.loops).toEqual({ 'main.c6': 1 });
    expect(state.retries).toEqual([{ loop: 'main.c6', k: 1, max: 3 }]);
    expect(state.waits).toEqual([{ key: 'main.approve', kind: 'gate', question: 'Build this design?' }]);
    expect(state.branch).toBe('flowbench/x');
    expect(log.startedAt).toBe('2026-11-30T07:00:00Z');
  });

  it('an item lists its own file of an {item} path; the step lists only the shared ones', () => {
    const m = structuredClone(MANIFEST) as typeof MANIFEST;
    (m.workflows[0]!.steps.find((x) => x.id === 'implement')! as { outputs: unknown[] }).outputs = [
      { port: 'diff', artifact: 'diff', path: '.work/runs/{run}/{item}.diff' },
      { port: 'notes', artifact: 'notes', path: '.work/runs/{run}/notes.md' },
    ];
    const rows = stepRows(m, 'main', state, log, {}, 'r1');
    expect(rows.filter((r) => r.key.startsWith('main.implement')).map((r) => [r.key, r.outputs])).toEqual([
      ['main.implement', ['.work/runs/r1/notes.md']],
      ['main.implement.1', ['.work/runs/r1/1.diff']],
      ['main.implement.2', ['.work/runs/r1/2.diff']],
    ]);
  });

  it('gives StepRows in stage order with items, timings, tries and the gate', () => {
    const rows = stepRows(MANIFEST, 'main', state, log);
    expect(rows.map((r) => [r.key, r.depth])).toEqual([
      ['main.start', 0],
      ['main.design', 0],
      ['main.approve', 0],
      ['main.implement', 0],
      ['main.implement.1', 1],
      ['main.implement.2', 1],
      ['main.done', 0],
    ]);
    const design = rows.find((r) => r.key === 'main.design')!;
    expect(design).toMatchObject({ status: 'start', startedAt: '2026-11-30T07:07:00Z', tries: { k: 1, max: 3, loop: 'main.c6' } });
    expect(design.endedAt).toBeUndefined();
    // Re-asked after the reject: its open wait reads as under way and waiting on a person.
    const approve = rows.find((r) => r.key === 'main.approve')!;
    expect(approve).toMatchObject({ status: 'start', waiting: true, gate: { decision: 'reject', comment: 'too big' } });
    expect(approve.endedAt).toBeUndefined();
    expect(design.waiting).toBeUndefined();
    expect(rows.find((r) => r.key === 'main.implement.2')).toMatchObject({ kind: 'item', name: 'Implement · 2', startedAt: '2026-11-30T07:08:00Z', endedAt: '2026-11-30T07:09:00Z' });
    // The root trigger fired when the run began.
    expect(rows.find((r) => r.key === 'main.start')).toMatchObject({ status: 'done', startedAt: '2026-11-30T07:00:00Z', endedAt: '2026-11-30T07:00:00Z' });
  });

  it('a halt wait reads as waiting too; nothing else is marked', () => {
    const rows = stepRows(MANIFEST, 'main', parseState('STEP main.design blocked\nHALTED main.design no access\nWAIT main.design halt "no access"'), parseLog(''));
    expect(rows.find((r) => r.key === 'main.design')).toMatchObject({ status: 'start', waiting: true });
    expect(rows.filter((r) => r.waiting).map((r) => r.key)).toEqual(['main.design']);
  });
});

describe('deriveRun', () => {
  const rec = (x: Partial<RunRecord> = {}): RunRecord => ({ v: 1, rid: 'abc123-r1', runId: 'r1', folder: '/x', command: '/feature', skill: 'feature', workflowId: 'main', agent: 'claude', startedAt: T0, items: [], ...x });
  const st = (t: string) => parseState(t);
  const ctx = { manifest: MANIFEST, now: T0 };
  const w = parseWait('main.approve', Object.entries(GATE_WAIT).map(([k, v]) => `${k}=${v}`).join('\n'))!;

  it('covers each of the six states', () => {
    expect(deriveRun(rec(), st('STEP main.done done'), parseLog(''), [], { ...ctx, abandoned: { at: T0, reason: 'no longer needed' } })).toMatchObject({ state: 'abandoned', note: 'no longer needed' });
    expect(deriveRun(rec(), st('STEP main.done done'), parseLog(`- ${T0} Run finished: success`), [], ctx).state).toBe('done');
    expect(deriveRun(rec(), st('STEP main.done done'), parseLog(`- ${T0} Run finished: failure`), [], ctx)).toMatchObject({ state: 'failed', endedAt: T0 });
    expect(deriveRun(rec({ turn: { startedAt: T0 } }), st('STEP main.design start'), parseLog(''), [], ctx)).toMatchObject({ state: 'running', current: 'Design' });
    const perm = { id: 'p', rid: 'abc123-r1', kind: 'permission' as const, question: 'Allow?', answers: [], show: [], since: T0 };
    expect(deriveRun(rec({ turn: { startedAt: T0 }, items: [perm] }), st(''), parseLog(''), [], ctx).state).toBe('needs-you');
    expect(deriveRun(rec(), st(''), parseLog(''), [w], ctx)).toMatchObject({ state: 'needs-you', open: 1 });
    expect(deriveRun(rec({ note: INTERRUPTED }), st('STEP main.design start'), parseLog(''), [], ctx)).toMatchObject({ state: 'stopped', note: INTERRUPTED });
  });

  it('a wait becomes a gate item with consequences; a halt becomes retry / abandon', () => {
    const one = waitItem('abc123-r1', MANIFEST, w, st('LOOP main.c6 1'));
    expect(one).toMatchObject({ kind: 'gate', key: 'main.approve', step: 'Approve design', asks: 'tech-lead', question: 'Build this design?', since: '2026-11-30T07:40:00Z', show: [{ path: '.work/runs/feature-20261130-070000/design.md', name: 'design.md' }] });
    expect(one.answers).toEqual([
      { id: 'approve', label: 'Approve', consequence: 'On to Implement' },
      { id: 'reject', label: 'Reject', needsComment: true, consequence: 'Back to Design · try 2 of 3' },
    ]);
    expect(waitItem('abc123-r1', MANIFEST, w, st('LOOP main.c6 3')).answers[1]!.consequence).toBe('Back to Design · no tries left: the run halts');
    const halt = waitItem('abc123-r1', MANIFEST, { key: 'main.design', kind: 'halt', question: 'BLOCKED: no access', answers: ['retry', 'abandon'], comment: [], show: [], ask: '', since: T0 }, st(''));
    expect(halt).toMatchObject({ kind: 'halt', step: 'Design', question: 'BLOCKED: no access' });
    expect(halt.answers).toEqual([
      { id: 'retry', label: 'Retry', consequence: 'Runs Design again' },
      { id: 'abandon', label: 'Abandon…', needsComment: true, consequence: 'Ends the run for good' },
    ]);
  });

  it('a wait gone from disk is answered elsewhere, with the GATE decision', () => {
    const open = deriveRun(rec(), st(''), parseLog(''), [w], ctx).items;
    const after = deriveRun(rec({ items: open }), st('GATE main.approve approve "fine"'), parseLog(''), [], ctx);
    expect(after.items[0]!.answered).toEqual({ answer: 'approve', label: 'Approve', comment: 'fine', at: T0, by: 'elsewhere' });
    expect(after.state).toBe('stopped');
  });

  it('a re-asked wait (new since) keeps its one open item', () => {
    const open = deriveRun(rec(), st(''), parseLog(''), [w], ctx).items;
    const again = deriveRun(rec({ items: open }), st(''), parseLog(''), [{ ...w, since: '2026-11-30T08:00:00Z' }], ctx);
    expect(again.items.map((i) => i.id)).toEqual([open[0]!.id]);
    expect(again).toMatchObject({ state: 'needs-you', open: 1 });
  });

  it('a re-asked wait the person answered in the app stays answered by you, until the run takes the answer', () => {
    const [item] = deriveRun(rec(), st(''), parseLog(''), [w], ctx).items;
    const answered = { ...item!, answered: { answer: 'approve', label: 'Approve', at: '2026-11-30T07:45:00.123Z', by: 'you' as const } };
    const reask = { ...w, since: '2026-11-30T07:46:00Z' };
    const d = deriveRun(rec({ items: [answered] }), st(''), parseLog(''), [reask], ctx);
    expect(d.items).toEqual([answered]);
    expect(d).toMatchObject({ state: 'stopped', open: 0 });
    // After the run recorded the gate, a new wait is a new question (a loop back asks again).
    const later = deriveRun(rec({ items: [answered] }), st('GATE main.approve reject'), parseLog('- 2026-11-30T07:45:00Z GATE main.approve reject: no'), [{ ...w, since: '2026-11-30T07:50:00Z' }], ctx);
    expect(later.items.map((i) => (i.answered ? 'answered' : 'open'))).toEqual(['open', 'answered']);
    expect(later.items[1]!.answered!.by).toBe('you');
  });
});

/* ─────────────────────────────── the run manager ─────────────────────────────── */

describe('the transcript on disk, per voice', () => {
  it('keeps the last lines of each voice, so a busy agent never pushes another out; earlier lines read in pages', () => {
    const st = runStore(join(TMP, 'voices'));
    const rid = 'abcdef-voices';
    for (let i = 0; i < 700; i++) st.append(rid, { at: `t${i}`, kind: 'tool', text: `busy ${i}`, lane: 'a-busy' });
    for (let i = 0; i < 3; i++) st.append(rid, { at: `o${i}`, kind: 'text', text: `orch ${i}` });
    st.append(rid, { at: 'q', kind: 'text', text: 'quiet', lane: 'a-quiet' });
    const v = st.voices(rid, 500);
    expect(v.lines.filter((l) => !l.lane).map((l) => l.text)).toEqual(['orch 0', 'orch 1', 'orch 2']);
    expect(v.lines.filter((l) => l.lane === 'a-quiet').length).toBe(1);
    expect(v.lines.filter((l) => l.lane === 'a-busy').length).toBe(500);
    expect(v.lines.find((l) => l.lane === 'a-busy')!.text).toBe('busy 200');
    expect(v.earlier).toEqual({ 'a-busy': 200 });
    const e1 = st.earlier(rid, 'a-busy', 500, 150);
    expect(e1.lines.map((l) => l.text)[0]).toBe('busy 50');
    expect(e1.lines.at(-1)!.text).toBe('busy 199');
    expect(e1.earlier).toBe(50);
    const e2 = st.earlier(rid, 'a-busy', 650, 150);
    expect(e2.lines.length).toBe(50);
    expect(e2.earlier).toBe(0);
  });
});

describe('runs over ACP', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });

  it('starts a run: preflight, run-start, the input, turn 1 with the two prompt lines and the run session meta', async () => {
    s.ag.turns.push(async (c) => {
      await c.tool('fb.sh state');
      await c.say('What should the feature be called?');
    });
    const rid = await s.runs.start(s.folder, '/feature', { request: 'Add dark mode' });
    expect(rid).toBe(s.rid);
    await s.runs.idle();
    expect(s.fake.calls.map((c) => c.slice(0, 2).join(' '))).toEqual(expect.arrayContaining(['preflight', 'run-start /feature', 'put feature-20261130-070000']));
    expect(s.fake.calls.find((c) => c[0] === 'run-start' && c.includes('--resume'))).toEqual(['run-start', '/feature', '--resume', 'feature-20261130-070000']);
    expect(readFileSync(join(s.fake.dir(), 'request.md'), 'utf8')).toBe('Add dark mode');
    // The workflow's orchestrator skill (manifest.workflows[].skill), never the entry skill.
    expect(promptText(s.ag.prompts[0])).toBe(`${promptLine1('feature-20261130-070000', 'main-run')}\nIts input is written.`);
    expect(promptText(s.ag.prompts[0])).not.toContain('skill feature ');
    expect(s.ag.newSessions[0]).toEqual({ mcpServers: [], _meta: { claudeCode: { options: { settingSources: ['project'] } } } });
    // The turn ended with no wait: its last message is a question item.
    const { run, lines } = await s.runs.view(rid);
    expect(run).toMatchObject({ state: 'needs-you', open: 1, workflow: 'Feature', folderName: basename(s.folder), branch: 'flowbench/feature-20261130-070000', command: '/feature' });
    expect(run.items[0]).toMatchObject({ kind: 'question', question: 'What should the feature be called?', answers: [{ id: 'reply', label: 'Send', needsComment: true }] });
    expect(lines.map((l) => [l.kind, l.text])).toEqual([
      ['tool', 'fb.sh state'],
      ['text', 'What should the feature be called?'],
    ]);
    // A reply starts the next turn on the same session.
    await s.runs.answer(rid, run.items[0]!.id, 'reply', 'Night mode');
    await s.runs.idle();
    expect(promptText(s.ag.prompts[1])).toContain('\nThe person replies: Night mode');
    expect(s.ag.resumed[0]).toMatchObject({ sessionId: 's1', _meta: { claudeCode: { options: { settingSources: ['project'] } } } });
    expect(globalThis.__flowbenchBusy).toBe(0);
  });

  it('an agent the orchestrator starts is a lane of its step: what it does now while it runs, its REPORT after', async () => {
    const seen: RunEvent[] = [];
    s.streams.add((e) => seen.push(e));
    const prompt = 'Run feature-20261130-070000. Job: .flowbench/jobs/main/implement.md. Item 1: Add the toggle';
    const meta = { claudeCode: { parentToolUseId: 'ag1' } };
    let gate = () => {};
    const held = new Promise<void>((r) => (gate = r));
    s.ag.turns.push(async (c) => {
      await c.update({ sessionUpdate: 'tool_call', toolCallId: 'ag1', title: 'Add the toggle', kind: 'think', status: 'in_progress', rawInput: { subagent_type: 'developer', description: 'Add the toggle', prompt } });
      await c.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'I will add the toggle.' }, _meta: meta });
      await c.update({ sessionUpdate: 'tool_call', toolCallId: 'k1', title: 'Edit src/theme.ts', kind: 'edit', status: 'in_progress', _meta: meta });
      await c.say('Waiting for it.');
      await held;
      await c.update({ sessionUpdate: 'tool_call_update', toolCallId: 'k1', status: 'completed', _meta: meta });
      await c.update({ sessionUpdate: 'tool_call_update', toolCallId: 'k1', status: 'completed', _meta: meta }); // a late repeat counts once
      await c.say('Still waiting.'); // a new message after the agent worked: its own paragraph
      await c.update({ sessionUpdate: 'tool_call_update', toolCallId: 'ag1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Done.\n`REPORT implement-1 DONE branch=fb/t`' } }] });
      await c.say('Next.');
    });
    const rid = await s.runs.start(s.folder, '/feature', { request: 'x' });
    await until(async () => (await s.runs.refresh(rid)).lanes.some((l) => l.now === 'Edit src/theme.ts'));
    expect((await s.runs.refresh(rid)).lanes).toEqual([expect.objectContaining({ key: 'main.implement.1', kind: 'agent', who: 'developer', title: 'Add the toggle', state: 'running', tools: 0 })]);
    gate();
    await s.runs.idle();
    const { run, lines } = await s.runs.view(rid);
    expect(run.lanes).toEqual([expect.objectContaining({ state: 'done', result: 'DONE branch=fb/t', tools: 1 })]);
    expect(run.lanes[0]!.now).toBeUndefined();
    // Each line says whose it is; the agent's words never merge into the orchestrator's; the Agent call opens the agent.
    expect(lines.map((l) => [l.kind, l.text, l.lane ?? '', l.by ?? '', l.opens ?? ''])).toEqual([
      ['text', 'I will add the toggle.', 'a-ag1', 'developer · 1', ''],
      ['tool', 'Edit src/theme.ts', 'a-ag1', 'developer · 1', ''],
      ['text', 'Waiting for it.\n\nStill waiting.', '', '', ''],
      ['tool', 'Add the toggle', '', '', 'a-ag1'],
      ['text', 'Next.', '', '', ''],
    ]);
    expect(seen.some((e) => e.type === 'activity' && e.rid === rid && e.lanes.some((l) => l.state === 'running'))).toBe(true);
  });

  it('a gate wait needs you; a gate answer starts a turn with the exact answer line', async () => {
    s.ag.turns.push(async (c) => {
      writeWait(s.fake.dir(), 'main.approve', GATE_WAIT);
      await c.tool('fb.sh wait');
      await c.say('Build this design?');
    });
    await s.runs.start(s.folder, '/feature', { request: 'x' });
    await s.runs.idle();
    const { run } = await s.runs.view(s.rid);
    expect(run.state).toBe('needs-you');
    expect(run.items.filter((i) => i.kind === 'question')).toEqual([]); // the wait is the question
    const gate = run.items[0]!;
    expect(gate).toMatchObject({ kind: 'gate', asks: 'tech-lead' });
    await expect(s.runs.answer(s.rid, gate.id, 'reject')).rejects.toMatchObject({ status: 400, message: 'Say what must change.' });
    await expect(s.runs.answer(s.rid, 'nope', 'approve')).rejects.toMatchObject({ status: 409, message: 'That question is no longer open.' });
    await s.runs.answer(s.rid, gate.id, 'reject', 'smaller please');
    await s.runs.idle();
    expect(promptText(s.ag.prompts[1]).split('\n')[1]).toBe('The person answered the gate main.approve: reject. Their comment: "smaller please".');
    // The answer is kept, and a second answer is refused.
    const after = (await s.runs.view(s.rid)).run.items.find((i) => i.id === gate.id)!;
    expect(after.answered).toMatchObject({ answer: 'reject', label: 'Reject', comment: 'smaller please', by: 'you' });
    await expect(s.runs.answer(s.rid, gate.id, 'approve')).rejects.toMatchObject({ status: 409 });
  });

  it('halt: Abandon runs fb.sh abandon and starts no turn; Retry starts one', async () => {
    s.ag.turns.push(async (c) => {
      writeWait(s.fake.dir(), 'main.design', { kind: 'halt', question: 'BLOCKED no access', answers: 'retry,abandon', comment: '', show: '', ask: '', since: '2026-11-30T07:41:00Z' });
      s.fake.state.push('STEP main.design blocked', 'HALTED main.design BLOCKED no access');
      await c.say('Halted.');
    });
    await s.runs.start(s.folder, '/feature', { request: 'x' });
    await s.runs.idle();
    const v = (await s.runs.view(s.rid)).run;
    expect(v).toMatchObject({ state: 'needs-you', note: 'BLOCKED no access' });
    const halt = v.items[0]!;
    await expect(s.runs.answer(s.rid, halt.id, 'abandon')).rejects.toMatchObject({ status: 400 });
    const prompts = s.ag.prompts.length;
    await s.runs.answer(s.rid, halt.id, 'abandon', 'not needed');
    await s.runs.idle();
    expect(s.fake.calls.at(-2)).toEqual(['abandon', 'feature-20261130-070000', 'not needed']);
    expect(s.ag.prompts.length).toBe(prompts);
    const done = (await s.runs.view(s.rid)).run;
    expect(done).toMatchObject({ state: 'abandoned', note: 'not needed', open: 0 });
    expect(done.items.find((i) => i.id === halt.id)!.answered).toMatchObject({ answer: 'abandon', by: 'you', comment: 'not needed' });
    await expect(s.runs.resume(s.rid)).rejects.toMatchObject({ status: 409 });
    // A finished run is not read again on every list.
    await s.runs.list();
    const states = s.fake.calls.filter((c) => c[0] === 'state').length;
    await s.runs.list();
    await s.runs.list();
    expect(s.fake.calls.filter((c) => c[0] === 'state').length).toBe(states);

    const t = setup({ runId: 'feature-2' });
    t.ag.turns.push(async () => writeWait(t.fake.dir(), 'main.design', { kind: 'halt', question: 'BLOCKED', answers: 'retry,abandon', since: T0 }));
    await t.runs.start(t.folder, '/feature', { request: 'x' });
    await t.runs.idle();
    const h = (await t.runs.view(t.rid)).run.items[0]!;
    await t.runs.answer(t.rid, h.id, 'retry');
    await t.runs.idle();
    expect(promptText(t.ag.prompts[1]).split('\n')[1]).toBe('The person chose Retry for the halt at main.design.');

    // a Retry with a note carries it
    const u = setup({ runId: 'feature-3' });
    u.ag.turns.push(async () => writeWait(u.fake.dir(), 'main.design', { kind: 'halt', question: 'BLOCKED', answers: 'retry,abandon', since: T0 }));
    await u.runs.start(u.folder, '/feature', { request: 'x' });
    await u.runs.idle();
    const h2 = (await u.runs.view(u.rid)).run.items[0]!;
    await u.runs.answer(u.rid, h2.id, 'retry', 'I set core.autocrlf false');
    await u.runs.idle();
    expect(promptText(u.ag.prompts[1]).split('\n')[1]).toBe('The person chose Retry for the halt at main.design. Their note: "I set core.autocrlf false".');

    // a message to an idle run starts a turn on the same session, with the message
    expect(await u.runs.message(u.rid, 'Use LF line endings')).toBe('sent');
    await u.runs.idle();
    expect(promptText(u.ag.prompts[2])).toContain('The person sends the run a message: "Use LF line endings".');
    expect((await u.runs.view(u.rid)).lines.some((l) => l.kind === 'you' && l.text === 'Use LF line endings')).toBe(true);
    await expect(u.runs.message(u.rid, '  ')).rejects.toMatchObject({ status: 400 });
    // a message about an agent the run does not have is refused; one about an agent goes to the orchestrator
    await expect(u.runs.message(u.rid, 'keep the API', false, 'a-nope')).rejects.toMatchObject({ status: 404 });
    expect(LINE2.messageAbout('keep the API', 'developer · 2', 'Add the endpoint')).toBe('The person sends a message about the agent developer · 2 (its task: "Add the endpoint"): "keep the API". Pass it on to that agent if it is still working, or act on it yourself (redo or fix that task), then go on with the run from fb.sh state. It does not answer an open gate unless it says so.');
  });

  it('a message to a working run waits for the turn, or cuts it short with now', async () => {
    let release!: () => void;
    s.ag.turns.push(() => new Promise<void>((r) => (release = r)));
    const rid = await s.runs.start(s.folder, '/feature', { request: 'x' });
    await new Promise((r) => setTimeout(r, 20));
    expect(await s.runs.message(rid, 'first')).toBe('queued');
    release();
    await s.runs.idle();
    expect(promptText(s.ag.prompts[1])).toContain('message: "first"');
  });

  it('a message to a working run reaches the turn when the agent takes one mid-turn: it answers and carries on', async () => {
    s.ag.steering = true;
    let release!: () => void;
    s.ag.turns.push(() => new Promise<void>((r) => (release = r)));
    const rid = await s.runs.start(s.folder, '/feature', { request: 'x' });
    await until(async () => (await s.runs.view(rid)).run.answersNow === true);
    expect(await s.runs.message(rid, 'why can the spec agent search?')).toBe('delivered');
    expect(s.ag.steered).toEqual([LINE2.steer('why can the spec agent search?')]);
    expect(s.ag.steered[0]).toContain('Answer them now in a few sentences, then carry on with what you were doing.');
    expect(s.ag.steered[0]).toContain('It does not answer an open gate or question');
    release();
    await s.runs.idle();
    // no extra turn: the message was delivered in the one that ran
    expect(s.ag.prompts.length).toBe(1);
    expect((await s.runs.view(rid)).run.answersNow).toBeUndefined();
    expect((await s.runs.view(rid)).lines.some((l) => l.kind === 'you' && l.text === 'why can the spec agent search?')).toBe(true);
  });

  it('a queued message is kept through Stop: Resume sends it', async () => {
    s.ag.turns.push(async (c) => {
      await c.say('Working…');
      await until(() => c.signal.cancelled, 5000);
    });
    const rid = await s.runs.start(s.folder, '/feature', { request: 'x' });
    await until(() => s.ag.prompts.length === 1);
    expect(await s.runs.message(rid, 'use the open data')).toBe('queued');
    await s.runs.stop(rid);
    expect((await s.runs.view(rid)).run.state).toBe('stopped');
    expect(s.ag.prompts.length).toBe(1);
    await s.runs.resume(rid);
    await s.runs.idle();
    expect(promptText(s.ag.prompts[1])).toContain('message: "use the open data"');
  });

  it('a permission becomes an item, and answering it resolves the ACP request', async () => {
    let outcome: unknown;
    s.ag.turns.push(async (c) => {
      outcome = await c.ask('Run npm test', { command: 'npm test -- --run' });
      await c.say('Tests ran.');
    });
    await s.runs.start(s.folder, '/feature', { request: 'x' });
    let item: Awaited<ReturnType<RunManager['view']>>['run']['items'][number] | undefined;
    await until(async () => !!(item = (await s.runs.view(s.rid)).run.items.find((i) => i.kind === 'permission')));
    const v = (await s.runs.view(s.rid)).run;
    expect(v).toMatchObject({ state: 'needs-you', open: 1 });
    expect(item).toMatchObject({ tool: { title: 'Run npm test', kind: 'execute', detail: 'npm test -- --run' }, answers: [{ id: 'once', label: 'Allow', kind: 'allow_once' }, { id: 'always', label: 'Always allow Bash(npm test:*)', kind: 'allow_always' }, { id: 'no', label: 'Reject', kind: 'reject_once' }] });
    await s.runs.answer(s.rid, item!.id, 'always');
    await s.runs.idle();
    expect(outcome).toEqual({ outcome: 'selected', optionId: 'always' });
    expect((await s.runs.view(s.rid)).run.items.find((i) => i.id === item!.id)!.answered).toMatchObject({ answer: 'always', by: 'you' });
  });

  it('Stop cancels the turn and the run is Stopped; Resume starts "Resume it."', async () => {
    s.ag.turns.push(async (c) => {
      await c.say('Working…');
      await until(() => c.signal.cancelled, 5000);
    });
    await s.runs.start(s.folder, '/feature', { request: 'x' });
    await until(() => s.ag.prompts.length === 1);
    expect((await s.runs.view(s.rid)).run.state).toBe('running');
    expect(globalThis.__flowbenchBusy).toBe(1);
    await s.runs.stop(s.rid);
    const v = (await s.runs.view(s.rid)).run;
    expect(v.state).toBe('stopped');
    expect(v.items).toEqual([]);
    await s.runs.resume(s.rid);
    await s.runs.idle();
    expect(promptText(s.ag.prompts[1]).split('\n')[1]).toBe('Resume it.');
  });

  it('history: a run has a title from its input and a number; search finds it by input, answer or transcript', async () => {
    s.ag.turns.push(async (c) => {
      await c.tool('npm test');
      await c.say('TypeError in the exporter. Retry?');
    });
    await s.runs.start(s.folder, '/feature', { request: '# Add CSV export\n\nWith pagination on big reports.' });
    await s.runs.idle();
    const [row] = await s.runs.list();
    expect(row).toMatchObject({ title: 'Add CSV export', n: 1 });
    expect(row!.match).toBeUndefined();
    expect((await s.runs.list(undefined, 'csv')).map((r) => r.match)).toEqual([undefined]);
    expect((await s.runs.list(undefined, 'pagination'))[0]!.match).toEqual({ where: 'Input', text: '# Add CSV export With pagination on big reports.' });
    expect((await s.runs.list(undefined, 'typeerror'))[0]!.match?.where).toBe('Asked you'); // the open question carries it first
    expect(await s.runs.list(undefined, 'is:done')).toEqual([]);
    expect(await s.runs.list(undefined, 'nowhere')).toEqual([]);
  });

  it('restart: a new run of the same workflow with the same input, linked both ways; the old one is abandoned', async () => {
    const folder = makeFolder(`f${++n}`);
    const a = fakeFb(folder, 'feature-1');
    const b = fakeFb(folder, 'feature-2');
    let started = 0;
    const fb: Fb = (f, args, stdin) => {
      if (args[0] === 'run-start' && args.includes('--new')) return (started++ ? b : a).fb(f, args, stdin);
      return (args[1] === 'feature-2' || (args[0] === 'run-start' && started > 1) ? b : a).fb(f, args, stdin);
    };
    const ag = fakeAgent();
    const runs = createRunManager({ root: join(TMP, `root${n}`), readDirs: [folder], agent: () => ({ agent: claude }), fb, connect: ag.connect as never, refreshMs: 50, streams: new Set() });
    const old = await runs.start(folder, '/feature', { request: 'Fix the login loop' }, { project: 'p1', version: 3 });
    await runs.idle();
    const nrid = await runs.restart(old);
    await runs.idle();
    expect(nrid).toBe(ridOf(folder, 'feature-2'));
    expect(readFileSync(join(b.dir(), 'request.md'), 'utf8')).toBe('Fix the login loop');
    const list = await runs.list('p1');
    expect(list.map((r) => [r.runId, r.n, r.state, r.restartOf, r.restartedAs])).toEqual([
      ['feature-2', 2, 'needs-you', old, undefined],
      ['feature-1', 1, 'abandoned', undefined, nrid],
    ]);
    expect(list[0]).toMatchObject({ title: 'Fix the login loop', version: 3, project: 'p1' });
    expect(readFileSync(join(a.dir(), 'abandoned'), 'utf8')).toContain('Restarted from scratch as feature-2');

    // delete: the record, transcript and run files go; the link on the restart goes with it
    const seen: RunEvent[] = [];
    runs.subscribe((e) => void seen.push(e));
    expect(runs.planDelete(old)).toMatchObject({ runFiles: '.work/runs/feature-1', worktrees: [], branches: [] });
    const res = await runs.remove(old);
    expect(res.removed).toEqual(['.work/runs/feature-1']);
    expect(existsSync(a.dir())).toBe(false);
    expect(seen).toContainEqual({ type: 'removed', rid: old });
    expect((await runs.list()).map((r) => [r.runId, r.restartOf])).toEqual([['feature-2', undefined]]);
    await expect(runs.view(old)).rejects.toThrow('There is no such run.');
  });

  it('delete refuses a working run', async () => {
    s.ag.turns.push(async (c) => {
      await until(() => c.signal.cancelled, 5000);
    });
    await s.runs.start(s.folder, '/feature', { request: 'x' });
    await until(() => s.ag.prompts.length === 1);
    expect(s.runs.planDelete(s.rid).blocked).toMatch(/Stop it first/);
    await expect(s.runs.remove(s.rid)).rejects.toThrow(/Stop it first/);
    await s.runs.stop(s.rid);
    await s.runs.remove(s.rid);
    expect(await s.runs.list()).toEqual([]);
  });

  it('a second turn in the same folder gets 409', async () => {
    s.ag.turns.push(async (c) => {
      writeWait(s.fake.dir(), 'main.approve', GATE_WAIT);
      await c.say('Build this design?');
    });
    await s.runs.start(s.folder, '/feature', { request: 'x' });
    await s.runs.idle();
    const gate = (await s.runs.view(s.rid)).run.items[0]!;
    // Another run of the same folder holds the checkout.
    const other = createRunManager({ root: s.root, readDirs: [s.folder], agent: () => ({ agent: claude }), fb: s.fake.fb, connect: s.ag.connect as never, streams: new Set() });
    s.ag.turns.push(async (c) => until(() => c.signal.cancelled, 5000));
    await s.runs.answer(s.rid, gate.id, 'approve');
    await until(() => s.ag.prompts.length === 2);
    await expect(s.runs.start(s.folder, '/feature', { request: 'y' })).rejects.toMatchObject({ status: 409, message: `Another run is working in ${basename(s.folder)}. Wait for it or stop it.` });
    await expect(s.runs.resume(s.rid)).rejects.toMatchObject({ status: 409 });
    await s.runs.stop(s.rid);
    expect(other).toBeDefined();
  });

  it('a run that is starting holds its folder: no other turn starts there meanwhile', async () => {
    s.ag.turns.push(async (c) => {
      writeWait(s.fake.dir(), 'main.approve', GATE_WAIT);
      await c.say('Build this design?');
    });
    await s.runs.start(s.folder, '/feature', { request: 'x' });
    await s.runs.idle();
    const gate = (await s.runs.view(s.rid)).run.items[0]!;
    // Hold the next preflight: the second start sits in its window.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const real = s.fake.fb;
    const runs2 = createRunManager({
      root: s.root,
      readDirs: [s.folder],
      agent: () => ({ agent: claude }),
      fb: async (f, a, i) => {
        if (a[0] === 'preflight') {
          await held;
          return { code: 1, stdout: 'PREFLIGHT FAILED 1\n', stderr: '' };
        }
        return real(f, a, i);
      },
      connect: s.ag.connect as never,
      refreshMs: 50,
      streams: new Set(),
    });
    await runs2.view(s.rid);
    const starting = runs2.start(s.folder, '/feature', { request: 'y' });
    await until(() => s.fake.calls.length > 0);
    await expect(runs2.answer(s.rid, gate.id, 'approve')).rejects.toMatchObject({ status: 409, message: `Another run is working in ${basename(s.folder)}. Wait for it or stop it.` });
    await expect(runs2.resume(s.rid)).rejects.toMatchObject({ status: 409 });
    release();
    await expect(starting).rejects.toMatchObject({ status: 409 });
    expect(runs2.busyCount()).toBe(0);
    expect((await runs2.view(s.rid)).run.items[0]).toMatchObject({ id: gate.id });
    expect((await runs2.view(s.rid)).run.items[0]!.answered).toBeUndefined();
  });

  it('a gate asked again after an app answer keeps one answered item, and Resume sends the answer again', async () => {
    s.ag.turns.push(async (c) => {
      writeWait(s.fake.dir(), 'main.approve', GATE_WAIT);
      await c.say('Build this design?');
    });
    // Turn 2 loses the answer and asks again: `fb.sh wait` writes a new since.
    s.ag.turns.push(async (c) => {
      writeWait(s.fake.dir(), 'main.approve', { ...GATE_WAIT, since: '2026-11-30T07:59:00Z' });
      await c.say('Build this design?');
    });
    await s.runs.start(s.folder, '/feature', { request: 'x' });
    await s.runs.idle();
    const gate = (await s.runs.view(s.rid)).run.items[0]!;
    await s.runs.answer(s.rid, gate.id, 'approve');
    await s.runs.idle();
    const v = (await s.runs.view(s.rid)).run;
    expect(v.items).toHaveLength(1);
    expect(v.items[0]).toMatchObject({ id: gate.id, answered: { answer: 'approve', by: 'you' } });
    expect(v).toMatchObject({ state: 'stopped', open: 0 });
    expect(v.note).toContain('Resume sends it');
    expect(v.steps.find((r) => r.key === 'main.approve')).toMatchObject({ status: 'start', waiting: true });
    await s.runs.resume(s.rid);
    await s.runs.idle();
    expect(promptText(s.ag.prompts[2]).split('\n')[1]).toBe('The person answered the gate main.approve: approve.');
  });

  it('an answer given while the asking turn ends is kept in the record until a turn carries it', async () => {
    let go!: () => void;
    const gone = new Promise<void>((r) => (go = r));
    s.ag.turns.push(async (c) => {
      writeWait(s.fake.dir(), 'main.approve', GATE_WAIT);
      await c.say('Build this design?');
      await gone;
    });
    await s.runs.start(s.folder, '/feature', { request: 'x' });
    let gate: Awaited<ReturnType<RunManager['view']>>['run']['items'][number] | undefined;
    await until(async () => !!(gate = (await s.runs.view(s.rid)).run.items.find((i) => i.kind === 'gate')));
    await s.runs.answer(s.rid, gate!.id, 'approve');
    const line = 'The person answered the gate main.approve: approve.';
    expect(runStore(s.root).get(s.rid)!.pending).toBe(line);
    go();
    await s.runs.idle();
    expect(promptText(s.ag.prompts[1]).split('\n')[1]).toBe(line);
    expect(runStore(s.root).get(s.rid)!.pending).toBeUndefined();
  });

  it('a restart marks the run interrupted and expires its open permission', async () => {
    const store = runStore(s.root);
    const perm = { id: `${s.rid}:permission:1:${T0}`, rid: s.rid, kind: 'permission' as const, question: 'Allow x?', answers: [{ id: 'once', label: 'Allow' }], show: [], since: T0 };
    mkdirSync(s.fake.dir(), { recursive: true });
    writeFileSync(join(s.fake.dir(), 'log.md'), `# Run\n\n- ${T0} run started (/feature)\n`);
    store.save({ v: 1, rid: s.rid, runId: 'feature-20261130-070000', folder: s.folder, command: '/feature', skill: 'feature', workflowId: 'main', agent: 'claude', startedAt: T0, items: [perm], turn: { startedAt: T0 } });
    const fresh = createRunManager({ root: s.root, readDirs: [s.folder], agent: () => ({ agent: claude }), fb: s.fake.fb, streams: new Set() });
    const v = (await fresh.view(s.rid)).run;
    expect(v).toMatchObject({ state: 'stopped', note: INTERRUPTED, open: 0 });
    expect(v.items[0]!.expired).toBe(true);
    expect(store.get(s.rid)!.turn).toBeUndefined();
    await expect(fresh.answer(s.rid, perm.id, 'once')).rejects.toMatchObject({ status: 409 });
  });

  it('refuses a start that preflight or run-start refuses, and an agent that cannot run workflows', async () => {
    s.fake.preflight = 'FAIL  harness files are untracked\nPREFLIGHT FAILED 1\n';
    await expect(s.runs.start(s.folder, '/feature', { request: 'x' })).rejects.toMatchObject({ status: 409, output: expect.stringContaining('untracked') });
    s.fake.preflight = 'PREFLIGHT OK\n';
    s.fake.runStart = { code: 1, stdout: '', stderr: 'fb.sh: /x has 2 uncommitted changes (a b). A run commits…\n' };
    await expect(s.runs.start(s.folder, '/feature', { request: 'x' })).rejects.toMatchObject({ status: 409, message: 'Commit or stash your changes first: a run starts on its own branch.' });
    await expect(s.runs.start(s.folder, '/feature', { request: ' ' })).rejects.toMatchObject({ status: 400, message: 'Write the request first.' });
    await expect(s.runs.start(s.folder, '/nope', { request: 'x' })).rejects.toMatchObject({ status: 400 });
    const codex = createRunManager({ root: s.root, readDirs: [s.folder], agent: () => ({ agent: agentOf('codex')! }), fb: s.fake.fb, streams: new Set() });
    await expect(codex.start(s.folder, '/feature', { request: 'x' })).rejects.toMatchObject({ status: 400, message: 'Running workflows needs Claude Code. Choose it on Settings · Agent.' });
  });
});

describe('the ACP turn options a run uses', () => {
  it('a tool line with no title, or a placeholder one, reads as what it ran or touched, or its tool', async () => {
    const ag = fakeAgent();
    const events: StudioEvent[] = [];
    ag.turns.push(async (c) => {
      // An update for a call whose start the client never saw (titles live on tool_call only).
      await c.update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', kind: 'execute', status: 'in_progress', rawInput: { command: 'npm test' } });
      await c.update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed' });
      await c.update({ sessionUpdate: 'tool_call', toolCallId: 'b', title: ' ', kind: 'read', status: 'completed', rawInput: { file_path: 'a.md' } });
      await c.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'failed' });
      // Placeholder titles give way to what the call ran; a nameless call says its tool.
      await c.update({ sessionUpdate: 'tool_call', toolCallId: 'd', title: 'Terminal', kind: 'execute', status: 'pending' });
      await c.update({ sessionUpdate: 'tool_call_update', toolCallId: 'd', status: 'completed', rawInput: { command: 'git status' } });
      await c.update({ sessionUpdate: 'tool_call_update', toolCallId: 'e', status: 'completed', _meta: { claudeCode: { toolName: 'TodoWrite' } } });
    });
    await runAcpTurn({ agent: claude, cwd: TMP, readDirs: [TMP], instructions: 'x', prompt: [{ type: 'text', text: 'hi' }], emit: (e) => events.push(e), askPermission: async () => undefined, connect: ag.connect as never });
    expect(events.filter((e) => e.type === 'tool').map((e) => (e as { name: string }).name)).toEqual(['Ran npm test', 'Read a.md', 'Tool', 'Ran git status', 'TodoWrite']);
  });

  it("permissions 'ask' asks even for reads inside the folder and passes the path as detail; the panel default answers them", async () => {
    const ag = fakeAgent();
    const turn = async (permissions?: 'ask') => {
      const events: StudioEvent[] = [];
      ag.turns.push(async (c) => {
        await c.ask('Read notes.md', { file_path: join(TMP, 'notes.md') });
      });
      await runAcpTurn({ agent: claude, cwd: TMP, readDirs: [TMP], instructions: 'x', prompt: [{ type: 'text', text: 'hi' }], emit: (e) => events.push(e), askPermission: async () => 'no', connect: ag.connect as never, ...(permissions ? { permissions } : {}) });
      return events;
    };
    // The fake asks with kind "execute": the panel asks too, but with no detail.
    const panel = await turn();
    expect(panel.find((e) => e.type === 'permission')).not.toHaveProperty('detail');
    const ask = await turn('ask');
    expect(ask.find((e) => e.type === 'permission')).toMatchObject({ detail: join(TMP, 'notes.md') });
    // No mcpUrl: no MCP servers; no sessionMeta: the agent's own.
    expect(ag.newSessions[0]!.mcpServers).toEqual([]);
    expect(ag.newSessions[0]!._meta).toEqual(claude.sessionMeta!({ readDirs: [TMP] }));
  });
});

/* ─────────────────────────────── the routes ─────────────────────────────── */

describe('the /runs routes', () => {
  let server: Server;
  let port = 0;
  let s: ReturnType<typeof setup>;
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
    new Promise<{ status: number; text: string; json: Record<string, unknown>; type: string }>((resolve, reject) => {
      const rq = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
        let t = '';
        res.on('data', (c) => (t += c));
        res.on('end', () => {
          let json: Record<string, unknown> = {};
          try {
            json = JSON.parse(t) as Record<string, unknown>;
          } catch {
            /* text */
          }
          resolve({ status: res.statusCode!, text: t, json, type: String(res.headers['content-type'] ?? '') });
        });
      });
      rq.on('error', reject);
      rq.end(body === undefined ? undefined : JSON.stringify(body));
    });
  let mw: ReturnType<typeof claudeMiddleware>;

  it('serves folders, start, view, file, answer and the stream; refuses what it must', async () => {
    s = setup();
    mw = claudeMiddleware({ readDirs: [s.folder], config: configStore(join(TMP, 'cfg')), chats: savedChats(join(TMP, 'chats')), runs: s.runs });
    server = createServer((req, res) => void mw(req, res, () => res.end('next')));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
    try {
      const f = await call('GET', '/__flowbench/claude/runs/folders');
      expect(f.json.folders).toEqual([
        { path: s.folder, name: basename(s.folder), dressed: true, git: { repo: false, dirty: 0 }, harness: { name: 'feature', version: '0.1.0' }, commands: [{ command: '/feature', skill: 'feature', workflow: 'main', workflowName: 'Feature', inputs: [{ port: 'request', artifact: 'request', path: '.work/runs/{run}/request.md', label: 'request' }] }] },
      ]);
      expect((await call('POST', '/__flowbench/claude/runs', { folder: join(TMP, 'elsewhere'), command: '/feature', inputs: { request: 'x' } })).status).toBe(400);

      // The SSE stream: a summary arrives after a change.
      const events: RunEvent[] = [];
      const stream = request({ host: '127.0.0.1', port, method: 'GET', path: '/__flowbench/claude/runs/stream' }, (res) => {
        expect(res.headers['content-type']).toContain('text/event-stream');
        res.on('data', (c: Buffer) => {
          for (const m of c.toString().matchAll(/^data: (.*)$/gm)) events.push(JSON.parse(m[1]!) as RunEvent);
        });
      });
      stream.end();
      await until(() => s.streams.size === 1);
      s.ag.turns.push(async (c) => {
        writeWait(s.fake.dir(), 'main.approve', GATE_WAIT);
        await c.say('Build this design?');
      });
      const st = await call('POST', '/__flowbench/claude/runs', { folder: s.folder, command: '/feature', inputs: { request: 'x' } });
      expect(st.json).toEqual({ ok: true, rid: s.rid });
      await s.runs.idle();
      await until(() => events.some((e) => e.type === 'summary' && e.run.state === 'needs-you'));
      expect(events.some((e) => e.type === 'line' && e.line.text === 'Build this design?')).toBe(true);
      stream.destroy();

      const list = await call('GET', '/__flowbench/claude/runs');
      expect((list.json.runs as Array<{ rid: string; open: number }>).map((r) => [r.rid, r.open])).toEqual([[s.rid, 1]]);
      const v = await call('GET', `/__flowbench/claude/runs/${s.rid}`);
      const run = v.json.run as { items: Array<{ id: string }>; files: Array<{ path: string }> };
      expect(run.files.map((x) => x.path)).toEqual(['.work/runs/feature-20261130-070000/log.md', '.work/runs/feature-20261130-070000/request.md']);
      expect((v.json.lines as unknown[]).length).toBe(1);

      expect((await call('GET', `/__flowbench/claude/runs/${s.rid}/file?path=.work/runs/feature-20261130-070000/request.md`)).text).toBe('x');
      expect((await call('GET', `/__flowbench/claude/runs/${s.rid}/file?path=../secret`)).status).toBe(400);
      expect((await call('GET', `/__flowbench/claude/runs/${s.rid}/file?path=/etc/passwd`)).status).toBe(400);
      expect((await call('GET', `/__flowbench/claude/runs/${s.rid}/file?path=.git/config`)).status).toBe(400);
      expect((await call('GET', `/__flowbench/claude/runs/${s.rid}/file?path=.GIT/config`)).status).toBe(400);
      // Evidence that is a folder answers its listing as JSON.
      const dir = await call('GET', `/__flowbench/claude/runs/${s.rid}/file?path=.work/runs/feature-20261130-070000`);
      expect(dir.type).toContain('application/json');
      expect(dir.json).toMatchObject({ ok: true, dir: true });
      expect((dir.json.files as Array<{ path: string; size: number; mtime: string }>).map((x) => x.path)).toEqual([
        '.work/runs/feature-20261130-070000/log.md',
        '.work/runs/feature-20261130-070000/request.md',
        '.work/runs/feature-20261130-070000/waits/main.approve.wait',
      ]);
      expect((dir.json.files as Array<{ size: number }>)[1]!.size).toBe(1);
      // A POST must be JSON and not cross-site.
      const plain = await call('POST', `/__flowbench/claude/runs/${s.rid}/abandon`, { reason: 'x' }, { 'content-type': 'text/plain' });
      expect(plain).toMatchObject({ status: 415, json: { ok: false, error: 'Send the request as application/json.' } });
      const cross = await call('POST', '/__flowbench/claude/runs', { folder: s.folder, command: '/feature', inputs: { request: 'x' } }, { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' });
      expect(cross).toMatchObject({ status: 403, json: { ok: false, error: 'Runs can only be changed from the FlowBench app.' } });
      expect((await call('POST', `/__flowbench/claude/runs/${s.rid}/stop`, {}, { 'content-type': 'application/json; charset=utf-8', 'sec-fetch-site': 'same-origin' })).status).toBe(409);
      expect((await call('POST', `/__flowbench/claude/runs/${s.rid}/answer`, { item: run.items[0]!.id, answer: 'reject' })).json).toEqual({ ok: false, error: 'Say what must change.' });
      expect((await call('POST', `/__flowbench/claude/runs/${s.rid}/abandon`, {})).status).toBe(400);
      expect((await call('POST', `/__flowbench/claude/runs/${s.rid}/stop`)).status).toBe(409);
      expect((await call('GET', '/__flowbench/claude/runs/000000-nope')).status).toBe(404);
      expect((await call('POST', `/__flowbench/claude/runs/${s.rid}/answer`, { item: run.items[0]!.id, answer: 'approve' })).json).toEqual({ ok: true });
      await s.runs.idle();
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('answers only this machine', async () => {
    const m = claudeMiddleware({ readDirs: [], config: configStore(join(TMP, 'cfg2')), chats: savedChats(join(TMP, 'chats2')), runs: setup().runs });
    let code = 0;
    const res = { statusCode: 0, setHeader: () => undefined, end: () => (code = res.statusCode) } as unknown as ServerResponse & { statusCode: number };
    await m({ url: '/__flowbench/claude/runs', method: 'GET', socket: { remoteAddress: '10.0.0.7' } } as unknown as IncomingMessage, res, () => undefined);
    expect(code).toBe(403);
  });
});

/* ─────────────────────── runs side by side: one worktree each ─────────────────────── */

describe('runs with their own worktree', () => {
  const A = 'feature-20261130-070000';
  const B = 'feature-20261130-070000-2';
  /** Two runs of one folder: run-start --new gives A, then B; every other call goes to its run's fake. */
  function twoRuns() {
    const folder = makeFolder(`w${++n}`);
    const fa = fakeFb(folder, A, { worktree: true });
    const fbB = fakeFb(folder, B, { worktree: true });
    let started = 0;
    const calls: Array<{ at: string; args: string[] }> = [];
    const fb: Fb = (f, args, stdin) => {
      calls.push({ at: f, args });
      if (args[0] === 'preflight') return fa.fb(f, args, stdin);
      if (args[0] === 'run-start' && args.includes('--new')) return (started++ === 0 ? fa : fbB).fb(f, args, stdin);
      return (args.includes(B) ? fbB : fa).fb(f, args, stdin);
    };
    const ag = fakeAgent();
    const root = join(TMP, `root-w${n}`);
    const runs = createRunManager({ root, readDirs: [folder], agent: () => ({ agent: claude }), fb, connect: ag.connect as never, refreshMs: 50, streams: new Set() });
    return { folder, fa, fbB, fb, calls, ag, root, runs, wtA: join(folder, '.work', 'run-wt', A), wtB: join(folder, '.work', 'run-wt', B) };
  }

  it('two runs start in one repo and work at once, each turn in its own worktree', async () => {
    const t = twoRuns();
    let releaseA!: () => void;
    const holdA = new Promise<void>((r) => (releaseA = r));
    t.ag.turns.push(async (c) => {
      await holdA;
      await c.say('A asks.');
    });
    t.ag.turns.push(async (c) => {
      await holdA;
      await c.say('B asks.');
    });
    const ra = await t.runs.start(t.folder, '/feature', { request: 'a' });
    await until(() => t.ag.prompts.length === 1);
    // A's turn is still working: B starts all the same
    const rb = await t.runs.start(t.folder, '/feature', { request: 'b' });
    await until(() => t.ag.prompts.length === 2);
    expect(t.runs.busyCount()).toBe(2);
    expect(t.runs.isBusy(t.folder)).toBe(false);
    releaseA();
    await t.runs.idle();
    expect(t.calls.filter((c) => c.args[0] === 'run-start' && c.args.includes('--new')).map((c) => c.args)).toEqual([
      ['run-start', '/feature', '--new', '--worktree'],
      ['run-start', '/feature', '--new', '--worktree'],
    ]);
    expect(t.ag.cwds.map((c) => c.cwd)).toEqual([t.wtA, t.wtB]);
    // the repo stays readable: the run folder lives in its main checkout
    expect(t.ag.cwds[0]!.extra).toEqual([t.folder]);
    // put and state for each run go to its worktree; resume goes through the repo
    expect(t.calls.find((c) => c.args[0] === 'put' && c.args[1] === B)!.at).toBe(t.wtB);
    expect(t.calls.find((c) => c.args[0] === 'state' && c.args[1] === A)!.at).toBe(t.wtA);
    expect(t.calls.find((c) => c.args[0] === 'run-start' && c.args.includes('--resume'))!.at).toBe(t.folder);
    const va = (await t.runs.view(ra)).run;
    const vb = (await t.runs.view(rb)).run;
    expect([va.folder, va.dir, vb.folder, vb.dir]).toEqual([t.folder, t.wtA, t.folder, t.wtB]);
    expect([va.state, vb.state]).toEqual(['needs-you', 'needs-you']);
    expect(t.runs.openIn(t.folder)).toMatchObject({ count: 2 });
    // a run's files are read from its worktree; its run folder from the repo
    writeFileSync(join(t.wtA, 'notes.md'), 'from A');
    expect(t.runs.file(ra, 'notes.md')).toBe('from A');
    expect(() => t.runs.file(rb, 'notes.md')).toThrow(/no such file/);
    expect(t.runs.file(ra, `.work/runs/${A}/request.md`)).toBe('a');
  });

  it('a record without dir (started before run worktrees) still runs in the repo, one turn there at a time', async () => {
    const t = twoRuns();
    t.ag.turns.push(async (c) => c.say('A asks.'));
    const ra = await t.runs.start(t.folder, '/feature', { request: 'a' });
    await t.runs.idle();
    const file = join(t.root, '.flowbench', 'runs', `${ra}.json`);
    const rec = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    delete rec.dir;
    writeFileSync(file, JSON.stringify(rec));
    const old = createRunManager({ root: t.root, readDirs: [t.folder], agent: () => ({ agent: claude }), fb: t.fb, connect: t.ag.connect as never, refreshMs: 50, streams: new Set() });
    const v = (await old.view(ra)).run;
    expect(v.dir).toBeUndefined();
    t.ag.turns.push(async (c) => until(() => c.signal.cancelled, 5000));
    await old.answer(ra, v.items[0]!.id, 'reply', 'go on');
    await until(() => t.ag.prompts.length === 2);
    expect(t.ag.cwds.at(-1)!.cwd).toBe(t.folder);
    expect(old.isBusy(t.folder)).toBe(true);
    await old.stop(ra);
    await old.idle();
    expect(old.isBusy(t.folder)).toBe(false);
  });
});

/* ─────────────────────────────── talks beside a run ─────────────────────────────── */

describe('talks', () => {
  it('splits proposed actions off a message; a retry or message needs text', () => {
    let n = 0;
    const r = parseActions('Set it.\nACTION retry: core.autocrlf is false now, build again\nACTION message:\nACTION resume', () => `a${++n}`);
    expect(r.text).toBe('Set it.');
    expect(r.actions).toEqual([
      { id: 'a1', do: 'retry', text: 'core.autocrlf is false now, build again', label: 'Retry with this note' },
      { id: 'a2', do: 'resume', label: 'Resume the run' },
    ]);
  });

  it('a talk is its own session, told the run state, and its Retry goes through the halt', async () => {
    const t = setup({ runId: 'feature-9' });
    t.ag.turns.push(async () => writeWait(t.fake.dir(), 'main.design', { kind: 'halt', question: 'core.autocrlf is true', answers: 'retry,abandon', since: T0 }));
    await t.runs.start(t.folder, '/feature', { request: 'x' });
    await t.runs.idle();
    const halt = (await t.runs.view(t.rid)).run.items[0]!;
    expect(halt.kind).toBe('halt');

    t.ag.turns.push(async (c) => {
      await c.say('I can set it to false for this repo only.\nACTION retry: core.autocrlf is false now; build again');
    });
    const tid = await t.runs.talks.open(t.rid, 'How do I get past this?', halt.id);
    await t.runs.idle();
    // its own session, not the orchestrator's
    expect(t.ag.newSessions.length).toBe(2);
    const p = promptText(t.ag.prompts[1]);
    expect(p).toContain('<run id="feature-9">');
    expect(p).toContain('halt at');
    expect(p).toContain('The person opened this talk about: halt');
    expect(p).toContain('The person: How do I get past this?');
    const g = t.runs.talks.get(t.rid, tid);
    expect(g.talk).toMatchObject({ title: expect.stringContaining('halted'), about: halt.id });
    expect(g.talk.working).toBeUndefined();
    const said = g.lines.find((l) => l.kind === 'text')!;
    expect(said.text).toBe('I can set it to false for this repo only.');
    expect(said.actions?.[0]).toMatchObject({ do: 'retry' });

    // a second "Talk about this" continues the same talk, on its session
    const again = await t.runs.talks.open(t.rid, 'And then?', halt.id);
    await t.runs.idle();
    expect(again).toBe(tid);
    expect(t.ag.resumed.some((x) => x.sessionId === 's2')).toBe(true);

    // applying the proposal retries the halt with the note, like the card does
    await t.runs.talks.apply(t.rid, tid, said.actions![0]!.id);
    await t.runs.idle();
    expect(promptText(t.ag.prompts.at(-1)).split('\n')[1]).toBe('The person chose Retry for the halt at main.design. Their note: "core.autocrlf is false now; build again".');
    expect(t.runs.talks.get(t.rid, tid).talk.applied?.[said.actions![0]!.id]).toBeTruthy();
    await expect(t.runs.talks.apply(t.rid, tid, said.actions![0]!.id)).rejects.toMatchObject({ status: 409 });
    // a new talk is a new context
    const other = await t.runs.talks.open(t.rid, 'What did it do so far?');
    await t.runs.idle();
    expect(other).not.toBe(tid);
    expect(t.runs.talks.list(t.rid)).toHaveLength(2);
  });

  it('a command in a talk asks the person, with the command shown; reads do not', async () => {
    const t = setup({ runId: 'feature-10' });
    await t.runs.start(t.folder, '/feature', { request: 'x' });
    await t.runs.idle();
    let outcome: unknown;
    t.ag.turns.push(async (c) => {
      outcome = await c.ask('git config', { command: 'git config --local core.autocrlf false' });
      await c.say('Done.');
    });
    const tid = await t.runs.talks.open(t.rid, 'Set autocrlf false');
    await until(() => !!t.runs.talks.get(t.rid, tid).talk.permission);
    expect(t.runs.talks.get(t.rid, tid).talk.permission).toMatchObject({ title: 'git config', detail: 'git config --local core.autocrlf false' });
    // the talk's permission is not a run item
    expect((await t.runs.view(t.rid)).run.items.some((i) => i.kind === 'permission')).toBe(false);
    t.runs.talks.permission(t.rid, tid, 'once');
    await t.runs.idle();
    expect(outcome).toEqual({ outcome: 'selected', optionId: 'once' });
    expect(t.runs.talks.get(t.rid, tid).talk.permission).toBeUndefined();
  });

  it('the brief names the open waits and the orchestrator\'s last lines', () => {
    const v = { workflow: 'Feature', command: '/feature', state: 'needs-you', current: 'Build', steps: [{ key: 'main.build', name: 'Build', kind: 'agent', depth: 0, status: 'start', waiting: true }], items: [{ id: 'i', rid: 'r', kind: 'halt', key: 'main.build', step: 'Build', question: 'autocrlf', answers: [], show: [], since: T0 }], files: [] } as never;
    const b = runBrief({ runId: 'f-1', folder: '/x' }, v, [{ at: T0, kind: 'text', text: 'Halting: autocrlf' }]);
    expect(b).toContain('- main.build (Build): waiting on the person');
    expect(b).toContain('- halt at Build: autocrlf');
    expect(b).toContain('Orchestrator: Halting: autocrlf');
  });
});

describe('an agent asks the person itself', () => {
  const lane = (o: Record<string, unknown>) => ({ id: 'a-t1', key: 'main.spec', kind: 'agent' as const, who: 'spec-writer', title: 'Write the spec', state: 'waiting' as const, result: 'ASK Which sessions should see each other?', ...o });
  it('cards the agent’s own words once, labelled with the agent', () => {
    expect(agentAsks([lane({})], [])).toEqual([{ lane: 'a-t1', who: 'spec-writer', question: 'Which sessions should see each other?', step: 'Write the spec' }]);
    expect(agentAsks([lane({ key: 'main.build.2', who: 'developer' })], [])[0]!.who).toBe('developer · 2');
    // already carded, still running, or done: nothing new
    expect(agentAsks([lane({})], [{ id: 'q', rid: 'r', kind: 'question', lane: 'a-t1', question: 'Which sessions should see each other?', answers: [], show: [], since: T0 }])).toEqual([]);
    expect(agentAsks([lane({ state: 'running' })], [])).toEqual([]);
    expect(agentAsks([lane({ state: 'done', result: 'DONE wrote spec.md' })], [])).toEqual([]);
  });
  it('the answer goes back to that agent word for word', () => {
    expect(LINE2.agentReply('spec-writer', 'Which sessions?', 'All windows')).toBe(
      'The person answers the question spec-writer asked ("Which sessions?"): "All windows". Pass this answer to spec-writer word for word, as your REPORT … ASK row says (SendMessage it, or run its fb.sh dispatch line again with --answer), add nothing, and act on its next REPORT line.',
    );
    expect(LINE2.message('x')).toContain('find that agent and pass it on');
  });
});
