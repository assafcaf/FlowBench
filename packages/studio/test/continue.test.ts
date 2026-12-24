/**
 * Continue a run on a newer version (docs/runs-update.md), through the Run dialog's launch: the
 * carry rule against real compiles (CONT1), what the plan refuses (CONT2), and the start against a
 * real git repo: the run starts from the old run's work, and what it carries (CONT3, CONT4). The
 * engine and the Gateway's preflight are faked: the log is written here, start and preflight record
 * what they were asked.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EngineEvent } from '@flowbench/contracts';
import { runPlan } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { configStore, createLauncher, createRunManager, realPath, type EnginePreflight, type EngineReader, type EngineStart, type Fb, type LaunchPlan } from '../src/index.js';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-continue-')));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

type Doc = { library: { agents: Array<{ name: string; system: string }> }; workflows: Array<{ steps: Array<Record<string, unknown>> }> };

/** Write a note, read it, approve it. */
const MINI = {
  format: 'flowbench.workflow/v1',
  harness: { name: 'mini', version: '0.1.0', description: 'Write a note and ask a person to approve it.' },
  params: [],
  library: {
    agents: [
      { name: 'writer', description: 'Writes a short note', system: 'You write one short note of two sentences. Nothing else.', model: 'haiku', tools: ['Read', 'Write'] },
      { name: 'reader', description: 'Reads the note', system: 'You read the note and say if it is clear.', model: 'haiku', tools: ['Read', 'Write'] },
    ],
    skills: [],
    rules: [],
    artifacts: [
      { name: 'request', description: 'What the note is about', format: 'markdown' },
      { name: 'note', description: 'The note', format: 'markdown', path: '.work/runs/{run}/note.md' },
      { name: 'review', description: 'What the reader thinks', format: 'markdown', path: '.work/runs/{run}/review.md' },
    ],
    scripts: [],
  },
  workflows: [
    {
      id: 'main',
      name: 'Mini',
      description: 'Write a note and approve it.',
      steps: [
        { id: 'start', kind: 'trigger', name: 'Start', on: 'manual', command: 'mini', outputs: [{ name: 'request', artifact: 'request' }] },
        { id: 'write', kind: 'agent', name: 'Write note', agent: 'writer', task: 'Write a two-sentence note about the request.', inputs: [{ name: 'request', artifact: 'request' }], outputs: [{ name: 'note', artifact: 'note' }] },
        { id: 'read', kind: 'agent', name: 'Read note', agent: 'reader', task: 'Read the note.', inputs: [{ name: 'note', artifact: 'note' }], outputs: [{ name: 'review', artifact: 'review' }] },
        { id: 'ok', kind: 'gate', name: 'Approve note', question: 'Keep this note?', inputs: [{ name: 'review', artifact: 'review' }] },
        { id: 'done', kind: 'end', name: 'Done', result: 'success', inputs: [{ name: 'review', artifact: 'review' }] },
      ],
      connections: [
        { id: 'c1', kind: 'handoff', from: { step: 'start', port: 'request' }, to: { step: 'write', port: 'request' } },
        { id: 'c2', kind: 'handoff', from: { step: 'write', port: 'note' }, to: { step: 'read', port: 'note' } },
        { id: 'c3', kind: 'handoff', from: { step: 'read', port: 'review' }, to: { step: 'ok', port: 'review' } },
        { id: 'c4', kind: 'handoff', from: { step: 'ok', port: 'approve' }, to: { step: 'done', port: 'review' } },
        { id: 'c5', kind: 'loop', from: { step: 'ok', port: 'reject' }, to: { step: 'write', port: 'request' }, maxAttempts: 2 },
      ],
    },
  ],
  root: 'main',
} as unknown as WorkflowFile;

const edit = (f: (d: Doc) => void): WorkflowFile => {
  const d = structuredClone(MINI) as unknown as Doc;
  f(d);
  return d as unknown as WorkflowFile;
};

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let n = 0;
function repo(): string {
  const d = join(TMP, `repo${String(++n)}`);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'README.md'), '# A repo\n');
  sh(d, 'init', '-q');
  sh(d, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  sh(d, 'config', 'user.name', 'Test');
  sh(d, 'config', 'user.email', 'test@local');
  sh(d, 'add', '-A');
  sh(d, 'commit', '-q', '-m', 'init');
  return d;
}

/** The old run's branch, from the repo's head, with one commit of work (`file` gets `text`). */
function runBranch(d: string, branch: string, file = 'note.md', text = 'A note.\n'): string {
  sh(d, 'checkout', '-q', '-b', branch);
  writeFileSync(join(d, file), text);
  sh(d, 'add', '-A');
  sh(d, 'commit', '-q', '-m', 'the run wrote its note');
  const head = sh(d, 'rev-parse', 'HEAD');
  sh(d, 'checkout', '-q', 'main');
  return head;
}

const AT = '2026-12-02T10:00:00.000Z';
/**
 * The old run's log: started on v4 of MINI on `branch`, with these steps done (and `more` after).
 * `head`: where its checkout stood as each step ended (ADR-0059 amendment 1), on `headBranch`
 * (default `branch`); none for a run from before the engine recorded it.
 */
function log(o: { branch: string; done: string[]; more?: Array<Record<string, unknown>>; version?: number; head?: string; headBranch?: string; base?: string }): EngineEvent[] {
  const plan = runPlan(MINI);
  if (!plan.ok) throw new Error('MINI has no plan');
  const bodies: Array<Record<string, unknown>> = [
    {
      type: 'RunStarted',
      contract: 'engine/1.0',
      runId: 'old',
      plan: plan.plan,
      project: 'p1',
      versionHash: 'h',
      version: o.version ?? 4,
      harness: `sha256:${'0'.repeat(64)}`,
      place: { repo: 'r', base: o.base ?? '0'.repeat(40), branch: o.branch },
      bindings: [],
      workflow: 'main',
      inputs: { request: 'a note on tea' },
      params: { lang: 'en' },
      secrets: {},
    },
    ...o.done.flatMap((s) => [
      { type: 'InstanceReady', inst: `main:${s}`, attempt: 1 },
      { type: 'InstanceDone', inst: `main:${s}` },
    ]),
    ...(o.more ?? []),
  ];
  const head = o.head === undefined ? undefined : { commit: o.head, branch: o.headBranch ?? o.branch };
  return bodies.map((b, i) => ({ ...b, ...(head !== undefined && b['type'] === 'InstanceDone' ? { head } : {}), seq: i + 1, at: AT }) as unknown as EngineEvent);
}
/** Where `branch` stands in `d`: the head a run on it recorded. */
const headOf = (d: string, branch: string) => sh(d, 'rev-parse', branch);

/** fb.sh is never called (ADR-0048). */
const noFb: Fb = () => Promise.resolve({ code: 2, stdout: '', stderr: 'no' });

function setup(d: string, read: Partial<{ events: EngineEvent[]; dir?: string; continuedAs?: string; fail: string; doc: unknown }>) {
  const runs = createRunManager({ readDirs: [d], fb: noFb, streams: new Set(), recents: configStore(join(TMP, `root${String(++n)}`)) });
  const started: Array<Parameters<EngineStart>[0]> = [];
  const start: EngineStart = (s) => {
    started.push(s);
    return Promise.resolve(`run-${String(started.length)}0000000`);
  };
  const engine: EngineReader = {
    run: () => (read.fail !== undefined ? Promise.reject(new Error(read.fail)) : Promise.resolve({ events: read.events ?? [], ...('dir' in read ? (read.dir !== undefined ? { dir: read.dir } : {}) : { dir: d }), ...(read.continuedAs !== undefined ? { continuedAs: read.continuedAs } : {}) })),
    version: () => Promise.resolve(read.doc ?? MINI),
    readiness: () => Promise.resolve({ harnesses: [{ harness: 'claude', command: 'claude-acp', found: true, started: true, transports: { http: true, sse: true }, authMethods: [], signIn: 'signed-in', signInBy: 'agent', from: 'environment', checkedAt: '2026-12-06T10:00:00.000Z' }], secrets: [], programs: [], servers: [], checkedAt: '2026-12-06T10:00:00.000Z' }),
  };
  const asked: Array<Parameters<EnginePreflight>[0]> = [];
  const preflight: EnginePreflight = (q) => {
    asked.push(q);
    return Promise.resolve({ ok: true, commit: q.at, problems: [], dress: { harness: { name: 'mini', version: '0.1.0', hash: 'h' }, files: [], conflicts: [], blockers: [] } });
  };
  return { runs, launcher: createLauncher(runs, { start, preflight, engine }), started, asked };
}

const cont = (doc: WorkflowFile, o: { version?: number; rerun?: string[] } = {}) => ({ project: 'p1', workflow: 'ignored', version: o.version ?? 5, doc, folder: 'r', continues: 'old', ...(o.rerun ? { rerun: o.rerun } : {}) });
const fates = (p: LaunchPlan) => Object.fromEntries((p.update?.rows ?? []).map((r) => [r.key, r.fate]));
const startText = (p: LaunchPlan) => p.steps.find((s) => s.stage === 'start')?.text;

// real compiles, dresses and git: slower than the default 5 s on Windows runners
vi.setConfig({ testTimeout: 90_000 });

describe('CONT1: what carries over, against real compiles', () => {
  it('a changed agent definition runs that step again, and what follows; the steps before it carry', async () => {
    const d = repo();
    runBranch(d, 'flowbench/run-a');
    const { launcher } = setup(d, { events: log({ branch: 'flowbench/run-a', head: headOf(d, 'flowbench/run-a'), done: ['start', 'write', 'read'] }) });
    const p = await launcher.plan(cont(edit((x) => (x.library.agents[1]!.system = 'You read the note twice.'))));
    expect(p.ok).toBe(true);
    expect(fates(p)).toEqual({ 'main.write': 'keep', 'main.read': 'again', 'main.ok': 'todo', 'main.done': 'todo' });
    expect(p.update).toMatchObject({ from: { runId: 'old', version: 4 }, carried: 1, startsAt: 'Read note', branch: 'flowbench/run-a' });
    expect(p.update?.rows.find((r) => r.key === 'main.read')).toMatchObject({ why: "its agent's definition", own: true });
    expect(startText(p)).toBe('Continues old on a new branch, with its work');
    // ADR-0059: a step the rule runs again cannot be carried; naming it changes nothing
    const refused = await launcher.plan(cont(edit((x) => (x.library.agents[1]!.system = 'You read the note twice.')), { rerun: ['main.read'] }));
    expect(fates(refused)).toEqual(fates(p));
    expect(refused.update?.carried).toBe(1);
    // the person unticks a carry: it runs again, and everything after it
    const unticked = await launcher.plan(cont(edit((x) => (x.library.agents[1]!.system = 'You read the note twice.')), { rerun: ['main.write'] }));
    expect(fates(unticked)).toMatchObject({ 'main.write': 'again', 'main.read': 'again' });
    expect(unticked.update?.rows.find((r) => r.key === 'main.write')).toMatchObject({ why: 'you chose to run it again', rerun: true });
    expect(unticked.update).toMatchObject({ carried: 0, startsAt: 'Write note' });
    expect(unticked.token).not.toBe(p.token);
  });

  it('a changed task (the brief the engine sends) is a changed step', async () => {
    const d = repo();
    runBranch(d, 'flowbench/run-b');
    const { launcher } = setup(d, { events: log({ branch: 'flowbench/run-b', head: headOf(d, 'flowbench/run-b'), done: ['start', 'write', 'read'] }) });
    const p = await launcher.plan(cont(edit((x) => (x.workflows[0]!.steps[1]!['task'] = 'Write three sentences.'))));
    expect(fates(p)).toMatchObject({ 'main.write': 'again', 'main.read': 'again' });
    expect(p.update?.rows.find((r) => r.key === 'main.write')).toMatchObject({ why: 'its instructions' });
    // nothing but the trigger carries: the start still names its source, so the two runs link
    expect(p.ok).toBe(true);
    expect(p.update?.carried).toBe(0);
  });
});

describe('CONT2: what the plan refuses', () => {
  const next = edit((x) => (x.workflows[0]!.steps[3]!['question'] = 'Ship this note?'));
  it('a run that is working, continued already, or on this version; an ended run continues (ADR-0059)', async () => {
    const d = repo();
    runBranch(d, 'flowbench/run-c');
    const at = (more: Array<Record<string, unknown>>, o: { continuedAs?: string; version?: number } = {}) =>
      setup(d, { events: log({ branch: 'flowbench/run-c', head: headOf(d, 'flowbench/run-c'), done: ['start', 'write'], more, ...(o.version !== undefined ? { version: o.version } : {}) }), ...(o.continuedAs !== undefined ? { continuedAs: o.continuedAs } : {}) }).launcher.plan(cont(next));
    const working = await at([
      { type: 'InstanceReady', inst: 'main:read', attempt: 1 },
      { type: 'EffectRequested', id: 'e1', inst: 'main:read', input: { kind: 'turn', inst: 'main:read', agent: 'reader', me: 'reader', prompt: 'p', cwd: '.', worktree: false } },
      { type: 'EffectStarted', id: 'e1' },
    ]);
    expect(working.update?.blocked).toMatch(/Stop it first/);
    // the refusal carries the action its words ask for (QA P5-4)
    expect(working.update?.act).toBe('stop');
    for (const result of ['success', 'failure', 'cancelled', 'abandoned']) {
      const ended = await at([{ type: 'RunEnded', result, notice: 'Ended.' }]);
      expect(ended.update?.blocked).toBeUndefined();
      expect(ended.ok).toBe(true);
    }
    expect((await at([], { continuedAs: 'newer' })).update?.blocked).toMatch(/already continued/);
    const same = await setup(d, { events: log({ branch: 'flowbench/run-c', head: headOf(d, 'flowbench/run-c'), done: ['start'], version: 5 }) }).launcher.plan(cont(next));
    expect(same.update?.blocked).toMatch(/already works with this version/);
    expect(same.ok).toBe(false);
    expect(startText(same)).toMatch(/already works/);
  });

  it('no engine, a run it cannot read, a repository this server does not know, a branch that is gone, an old version that does not compile, nothing finished', async () => {
    const d = repo();
    runBranch(d, 'flowbench/run-d');
    const events = log({ branch: 'flowbench/run-d', head: headOf(d, 'flowbench/run-d'), done: ['start', 'write'] });
    const runs = createRunManager({ readDirs: [d], fb: noFb, streams: new Set(), recents: configStore(join(TMP, 'rootx')) });
    expect((await createLauncher(runs, {}).plan({ ...cont(next), folder: d })).update?.blocked).toMatch(/not connected/);
    expect((await setup(d, { fail: 'No such run.' }).launcher.plan({ ...cont(next), folder: d })).update?.blocked).toBe('The run could not be read: No such run.');
    const unknown = (await setup(d, { events, dir: undefined }).launcher.plan({ ...cont(next), folder: d })).update;
    expect(unknown).toMatchObject({ blocked: expect.stringMatching(/does not know the run's repository r/), act: 'look' });
    // a run from before the engine recorded where its work stands, whose branch is gone: nothing of it to start from
    expect((await setup(d, { events: log({ branch: 'flowbench/gone', done: ['start', 'write'] }) }).launcher.plan(cont(next))).update).toMatchObject({ blocked: expect.stringMatching(/neither its branch nor a branch with its commits is in/), act: 'restart' });
    expect((await setup(d, { events, doc: { broken: true } }).launcher.plan(cont(next))).update?.blocked).toMatch(/v4 of the run cannot be compiled here/);
    expect((await setup(d, { events: log({ branch: 'flowbench/run-d', head: headOf(d, 'flowbench/run-d'), done: [] }) }).launcher.plan(cont(next))).update?.blocked).toMatch(/Nothing of the run has finished/);
    // a new version that does not compile says so on its compile stage, and the continue refuses with it
    const bad = await setup(d, { events }).launcher.plan(cont(edit((x) => (x.workflows[0]!.steps[1]!['agent'] = 'nobody'))));
    expect(bad.ok).toBe(false);
    expect(bad.update?.blocked).toBeDefined();
  });
});

describe('CONT3–4: the start', () => {
  it('starts from the new dress with the old branch merged in, carrying what holds, with the old run’s input', async () => {
    const d = repo();
    const work = runBranch(d, 'flowbench/run-e');
    const { launcher, started, asked } = setup(d, { events: log({ branch: 'flowbench/run-e', head: headOf(d, 'flowbench/run-e'), done: ['start', 'write'] }) });
    const p = await launcher.plan(cont(edit((x) => (x.workflows[0]!.steps[3]!['question'] = 'Ship this note?'))));
    expect(p.ok).toBe(true);
    // ADR-0069: a continued run runs once
    await expect(launcher.launch({ token: p.token, inputs: { request: 'ignored' }, trials: 3 })).rejects.toThrow('A run that continues another runs once. Start it without trials.');
    const r = await launcher.launch({ token: p.token, inputs: { request: 'ignored' } });
    expect(r).toMatchObject({ ok: true });
    const s = started[0]!;
    expect(s).toMatchObject({ dir: d, project: 'p1', version: 5, inputs: { request: 'a note on tea' }, params: { lang: 'en' } });
    // CONT3 (ADR-0048): the old run's head travels as it is; the engine merges it onto the new run's branch
    expect(s.continues).toEqual({ run: 'old', commit: work, carry: ['main:start', 'main:write'] });
    // it starts from that work, and the preflight checked the same commit
    expect(s.base).toBe(work);
    expect(asked.every((q) => q.at === work)).toBe(true);
    // the person's checkout is not touched
    expect(sh(d, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(sh(d, 'status', '--porcelain')).toBe('');
  });

  it('CONT4: the old run\'s work is merged by the engine, not here: the launcher passes the old head as it is', async () => {
    const e = repo();
    sh(e, 'branch', 'flowbench/run-g');
    const g = setup(e, { events: log({ branch: 'flowbench/run-g', head: headOf(e, 'flowbench/run-g'), done: ['start', 'write'] }) });
    const q = await g.launcher.plan(cont(edit((x) => (x.workflows[0]!.steps[3]!['question'] = 'Ship this note?'))));
    expect(await g.launcher.launch({ token: q.token, inputs: {} })).toMatchObject({ ok: true });
    expect(g.started[0]!.continues).toEqual({ run: 'old', commit: sh(e, 'rev-parse', 'flowbench/run-g'), carry: ['main:start', 'main:write'] });
    expect(g.started[0]!.continues).not.toHaveProperty('base');
    expect(g.started[0]!.base).toBe(sh(e, 'rev-parse', 'flowbench/run-g'));
  });
});

describe('START: where a new run starts (ADR-0059 item 6)', () => {
  const fresh = (d: string, o: Record<string, unknown> = {}) => ({ project: 'p1', workflow: 'main', version: 4, doc: MINI, folder: d, ...o });
  const checkText = (p: LaunchPlan) => p.steps.find((s) => s.stage === 'check')?.text;

  it('by default from the checked-out branch, named as the base branch; the folder\'s own branches are offered, never the platform\'s', async () => {
    const d = repo();
    sh(d, 'branch', 'feature/x');
    runBranch(d, 'flowbench/run-h');
    const { launcher, started } = setup(d, {});
    const p = await launcher.plan(fresh(d));
    expect(p.ok).toBe(true);
    expect(p.branches).toEqual(['feature/x', 'main']);
    expect(p).not.toHaveProperty('from');
    expect(await launcher.launch({ token: p.token, inputs: { request: 'tea' } })).toMatchObject({ ok: true });
    expect(started[0]).toMatchObject({ base: sh(d, 'rev-parse', 'main'), baseRef: 'main' });
  });

  it('from another branch: its head, and the run names that branch as its base', async () => {
    const d = repo();
    sh(d, 'checkout', '-q', '-b', 'feature/x');
    writeFileSync(join(d, 'x.md'), 'x\n');
    sh(d, 'add', '-A');
    sh(d, 'commit', '-q', '-m', 'x');
    sh(d, 'checkout', '-q', 'main');
    const { launcher, started } = setup(d, {});
    const p = await launcher.plan(fresh(d, { from: { branch: 'feature/x' } }));
    expect(p).toMatchObject({ ok: true, from: { branch: 'feature/x' }, base: sh(d, 'rev-parse', 'feature/x') });
    expect(await launcher.launch({ token: p.token, inputs: { request: 'tea' } })).toMatchObject({ ok: true });
    expect(started[0]).toMatchObject({ base: sh(d, 'rev-parse', 'feature/x'), baseRef: 'feature/x' });
    expect(started[0]).not.toHaveProperty('continues');
    // the person's checkout is not touched
    expect(sh(d, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
  });

  it("from a past run's last commit: its branch head, with no base branch", async () => {
    const d = repo();
    const work = runBranch(d, 'flowbench/run-i');
    const { launcher, started } = setup(d, { events: log({ branch: 'flowbench/run-i', head: headOf(d, 'flowbench/run-i'), done: ['start', 'write'], more: [{ type: 'RunEnded', result: 'failure', notice: 'Failed.' }] }) });
    const p = await launcher.plan(fresh(d, { from: { run: 'old' } }));
    expect(p).toMatchObject({ ok: true, from: { run: 'old' }, base: work });
    expect(await launcher.launch({ token: p.token, inputs: { request: 'tea' } })).toMatchObject({ ok: true });
    expect(started[0]?.base).toBe(work);
    expect(started[0]).not.toHaveProperty('baseRef');
    expect(started[0]).not.toHaveProperty('continues');
  });

  it('refuses a branch that is not there, and never starts from another commit in its place', async () => {
    const d = repo();
    const p = await setup(d, {}).launcher.plan(fresh(d, { from: { branch: 'nope' } }));
    expect(p.ok).toBe(false);
    expect(p).not.toHaveProperty('base');
    expect(p.steps.find((s) => s.stage === 'check')).toMatchObject({ state: 'failed', fix: { text: 'Pick another place to start from.' } });
    expect(checkText(p)).toMatch(/nope/);
  });

  it("refuses a run of another repository, a run that cannot be read, and a run that recorded no last commit (ADR-0059 amendment 1)", async () => {
    const d = repo();
    runBranch(d, 'flowbench/run-j');
    const other = await setup(d, { events: log({ branch: 'flowbench/run-j', head: headOf(d, 'flowbench/run-j'), done: ['start'] }), dir: join(TMP, 'elsewhere') }).launcher.plan(fresh(d, { from: { run: 'old' } }));
    expect(other.ok).toBe(false);
    expect(checkText(other)).toMatch(/of another repository/);
    const unread = await setup(d, { fail: 'No such run.' }).launcher.plan(fresh(d, { from: { run: 'old' } }));
    expect(checkText(unread)).toBe('Run old could not be read: No such run.');
    const gone = await setup(d, { events: log({ branch: 'flowbench/gone', done: ['start'] }) }).launcher.plan(fresh(d, { from: { run: 'old' } }));
    expect(gone.ok).toBe(false);
    expect(gone).not.toHaveProperty('base');
    expect(checkText(gone)).toMatch(/from before FlowBench recorded where a run's work stands.*Start from its branch \(flowbench\/gone\)/);
  });

  it('refuses a start point together with a run to continue, and a start point that is not one', async () => {
    const d = repo();
    const { launcher } = setup(d, {});
    await expect(launcher.plan(fresh(d, { continues: 'old', from: { run: 'other' } }))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/send no other run to start from/) });
    for (const from of [null, 'main', ['main'], {}, { branch: 'main', run: 'old' }, { branch: 'main', x: 1 }, { branch: '-x' }, { branch: 'a..b' }, { branch: 'a b' }, { branch: 'a\u0001' }, { branch: 'a\u007f' }, { branch: 7 }, { run: '../x' }, { run: '' }])
      await expect(launcher.plan(fresh(d, { from }))).rejects.toMatchObject({ status: 400 });
    for (const rerun of ['main.write', [7], ['write']]) await expect(launcher.plan({ ...cont(MINI), rerun })).rejects.toMatchObject({ status: 400 });
  });
});

/** QA P17-5's shape (matt-peacock v4 → v5): Main runs Develop in place; Develop grills, a gate loops back to the grill, then writes a spec. */
const DEVELOP = {
  format: 'flowbench.workflow/v1',
  harness: { name: 'dev', version: '0.1.0', description: 'Grill, agree the plan, write the spec.' },
  params: [],
  library: {
    agents: [
      { name: 'griller', description: 'Grills the person', system: 'You ask until the plan is clear.', model: 'haiku', tools: ['Read', 'Write'] },
      { name: 'writer', description: 'Writes the spec', system: 'You write the spec from the plan.', model: 'haiku', tools: ['Read', 'Write'] },
    ],
    skills: [],
    rules: [],
    artifacts: [
      { name: 'request', description: 'What to build', format: 'markdown' },
      { name: 'plan', description: 'The plan', format: 'markdown', path: '.work/runs/{run}/plan.md' },
      { name: 'spec', description: 'The spec', format: 'markdown', path: '.work/runs/{run}/spec.md' },
    ],
    scripts: [],
  },
  workflows: [
    {
      id: 'main',
      name: 'Main',
      description: 'Develop it.',
      steps: [
        { id: 'start', kind: 'trigger', name: 'Start', on: 'manual', command: 'dev', outputs: [{ name: 'request', artifact: 'request' }] },
        { id: 'develop', kind: 'workflow', name: 'Grill, spec, TDD', workflow: 'develop' },
        { id: 'done', kind: 'end', name: 'Done', result: 'success', inputs: [{ name: 'spec', artifact: 'spec' }] },
      ],
      connections: [
        { id: 'c1', kind: 'handoff', from: { step: 'start', port: 'request' }, to: { step: 'develop', port: 'topic' } },
        { id: 'c2', kind: 'handoff', from: { step: 'develop', port: 'spec' }, to: { step: 'done', port: 'spec' } },
      ],
    },
    {
      id: 'develop',
      name: 'Develop',
      description: 'Grill, agree, spec.',
      steps: [
        { id: 'start', kind: 'trigger', name: 'Start', on: 'manual', command: 'develop', outputs: [{ name: 'topic', artifact: 'request' }] },
        { id: 'grill', kind: 'agent', name: 'Grill me', agent: 'griller', task: 'Grill the person on the topic, then write the plan.', inputs: [{ name: 'topic', artifact: 'request' }], outputs: [{ name: 'plan', artifact: 'plan' }] },
        { id: 'plan-ok', kind: 'gate', name: 'Plan agreed?', question: 'Is the plan complete?', inputs: [{ name: 'plan', artifact: 'plan' }] },
        { id: 'spec', kind: 'agent', name: 'Write the spec', agent: 'writer', task: 'Write the spec from the plan.', inputs: [{ name: 'plan', artifact: 'plan' }], outputs: [{ name: 'spec', artifact: 'spec' }] },
        { id: 'done', kind: 'end', name: 'Done', result: 'success', inputs: [{ name: 'spec', artifact: 'spec' }] },
      ],
      connections: [
        { id: 'd1', kind: 'handoff', from: { step: 'start', port: 'topic' }, to: { step: 'grill', port: 'topic' } },
        { id: 'd2', kind: 'handoff', from: { step: 'grill', port: 'plan' }, to: { step: 'plan-ok', port: 'plan' } },
        { id: 'd3', kind: 'handoff', from: { step: 'plan-ok', port: 'approve' }, to: { step: 'spec', port: 'plan' } },
        { id: 'd4', kind: 'loop', from: { step: 'plan-ok', port: 'reject' }, to: { step: 'grill', port: 'topic' }, maxAttempts: 5 },
        { id: 'd5', kind: 'handoff', from: { step: 'spec', port: 'spec' }, to: { step: 'done', port: 'spec' } },
      ],
    },
  ],
  root: 'main',
} as unknown as WorkflowFile;

describe('CARRY at every depth (ADR-0059 amendment 1, QA P17-5)', () => {
  it("QA's v4 → v5: the old run's plan came from an older compiler; the grill inside the block still carries, and only the changed spec runs again", async () => {
    const d = repo();
    runBranch(d, 'flowbench/run-q');
    const v5 = structuredClone(DEVELOP) as unknown as { workflows: Array<{ steps: Array<Record<string, unknown>> }> };
    v5.workflows[1]!.steps[3]!['task'] = 'Write the spec from the plan, one story per heading.';
    // the plan the old run started with, as the compiler of its day wrote it: no loop text in the grill's brief
    const old = runPlan(DEVELOP);
    if (!old.ok) throw new Error('DEVELOP has no plan');
    const older = structuredClone(old.plan) as unknown as { workflows: Record<string, { steps: Record<string, { kind: string; brief?: { again?: unknown } }> }> };
    let stripped = 0;
    for (const w of Object.values(older.workflows))
      for (const st of Object.values(w.steps))
        if (st.kind === 'agent' && st.brief?.again !== undefined) {
          delete st.brief.again;
          stripped++;
        }
    expect(stripped).toBe(1);
    const events = log({ branch: 'flowbench/run-q', head: headOf(d, 'flowbench/run-q'), done: ['start'], more: [
      { type: 'InstanceReady', inst: 'main:develop', attempt: 1 },
      { type: 'ScopeOpened', scope: 'main/develop', workflow: 'develop', parent: 'main:develop' },
      ...['start', 'grill', 'plan-ok', 'spec'].flatMap((s) => [{ type: 'InstanceReady', inst: `main/develop:${s}`, attempt: 1 }, { type: 'InstanceDone', inst: `main/develop:${s}` }]),
    ] }).map((e) => (e.type === 'RunStarted' ? ({ ...e, plan: older } as unknown as EngineEvent) : e));
    const p = await setup(d, { events, doc: DEVELOP }).launcher.plan(cont(v5 as unknown as WorkflowFile));
    expect(p.ok).toBe(true);
    expect(fates(p)).toMatchObject({ 'develop.grill': 'keep', 'develop.plan-ok': 'keep', 'develop.spec': 'again', 'main.develop': 'todo' });
    expect(p.update?.rows.find((r) => r.key === 'develop.spec')).toMatchObject({ why: 'its instructions', own: true });
    expect(p.update).toMatchObject({ carried: 2, startsAt: 'Grill, spec, TDD' });
    // the engine carries each finished step inside the block, by its own instance
    const r = await setup(d, { events, doc: DEVELOP });
    const q = await r.launcher.plan(cont(v5 as unknown as WorkflowFile));
    expect(await r.launcher.launch({ token: q.token, inputs: {} })).toMatchObject({ ok: true });
    expect(r.started[0]?.continues?.carry).toEqual(['main/develop:grill', 'main/develop:plan-ok', 'main/develop:start', 'main:start']);
  });
});

describe('FROM: where a continued run starts (ADR-0059 amendment 1, QA P17-5)', () => {
  const next = edit((x) => (x.workflows[0]!.steps[3]!['question'] = 'Ship this note?'));
  const startsFrom = (p: LaunchPlan) => p.startsFrom;

  it("starts from the head the old run last recorded, on the branch its workflow moved to, never its run branch's head", async () => {
    const d = repo();
    runBranch(d, 'flowbench/run-k');
    // the run's own workflow moved its work to a feature branch of its own (run-3a283b11's shape)
    const feature = runBranch(d, 'feature/fleet', 'fleet.md', 'Fleet.\n');
    const { launcher, started, asked } = setup(d, { events: log({ branch: 'flowbench/run-k', head: feature, headBranch: 'feature/fleet', done: ['start', 'write'] }) });
    const p = await launcher.plan(cont(next));
    expect(p.ok).toBe(true);
    expect(startsFrom(p)).toEqual({ commit: feature, branch: 'feature/fleet' });
    expect(p.update).not.toHaveProperty('pick');
    // the engine checks the carried steps' files at Check, before anything starts
    expect(asked.at(-1)).toMatchObject({ at: feature, continues: { run: 'old', carry: ['main:start', 'main:write'] } });
    expect(await launcher.launch({ token: p.token, inputs: {} })).toMatchObject({ ok: true });
    expect(started[0]).toMatchObject({ base: feature, continues: { run: 'old', commit: feature } });
    // a run that recorded its place takes no other start point
    const other = await launcher.plan({ ...cont(next), from: { branch: 'main' } });
    expect(other.ok).toBe(false);
    expect(other.update?.blocked).toMatch(/recorded where its work stands \(feature\/fleet @ [0-9a-f]{7}\).*send no other place/);
    expect(other).not.toHaveProperty('startsFrom');
  });

  it('a run from before the record offers no default: the person picks its branch or a branch its commits reach', async () => {
    const d = repo();
    const work = runBranch(d, 'flowbench/run-l');
    // a feature branch the run's work reached, and one it did not
    sh(d, 'branch', 'feature/onward', work);
    sh(d, 'branch', 'feature/other', 'main');
    const { launcher, started } = setup(d, { events: log({ branch: 'flowbench/run-l', base: headOf(d, 'main'), done: ['start', 'write'] }) });
    const p = await launcher.plan(cont(next));
    expect(p.ok).toBe(false);
    expect(p.update).toMatchObject({ pick: ['flowbench/run-l', 'feature/onward'], blocked: expect.stringMatching(/Pick where the new run starts under Start from: flowbench\/run-l, feature\/onward/) });
    expect(p).not.toHaveProperty('startsFrom');
    // a branch that holds none of its work is refused
    const wrong = await launcher.plan({ ...cont(next), from: { branch: 'feature/other' } });
    expect(wrong.update?.blocked).toMatch(/feature\/other holds none of this run's work/);
    // the pick is where it starts, named
    const picked = await launcher.plan({ ...cont(next), from: { branch: 'feature/onward' } });
    expect(picked.ok).toBe(true);
    expect(startsFrom(picked)).toEqual({ commit: work, branch: 'feature/onward' });
    expect(picked.update?.pick).toEqual(['flowbench/run-l', 'feature/onward']);
    expect(picked.token).not.toBe(p.token);
    expect(await launcher.launch({ token: picked.token, inputs: {} })).toMatchObject({ ok: true });
    expect(started[0]).toMatchObject({ base: work, continues: { run: 'old', commit: work } });
  });

  it('every plan names where it starts: the checked-out branch, a picked branch', async () => {
    const d = repo();
    const { launcher } = setup(d, {});
    const here = await launcher.plan({ project: 'p1', workflow: 'main', version: 4, doc: MINI, folder: d });
    expect(startsFrom(here)).toEqual({ commit: headOf(d, 'main'), branch: 'main' });
    sh(d, 'branch', 'feature/y');
    const there = await launcher.plan({ project: 'p1', workflow: 'main', version: 4, doc: MINI, folder: d, from: { branch: 'feature/y' } });
    expect(startsFrom(there)).toEqual({ commit: headOf(d, 'feature/y'), branch: 'feature/y' });
  });
});
