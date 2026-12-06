/**
 * Continue a run on a newer version (docs/runs-update.md), through the Run dialog's launch: the
 * carry rule against real compiles (CONT1), what the plan refuses (CONT2), and the start against a
 * real git repo: the new version's dress with the old run's branch merged in, and what it carries
 * (CONT3, CONT4). The engine is faked: its log is written here, its start records what it was asked.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EngineEvent } from '@flowbench/contracts';
import { runPlan } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { configStore, createLauncher, createRunManager, realPath, shellFb, type EngineReader, type EngineStart, type Fb, type LaunchPlan } from '../src/index.js';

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
/** The old run's log: started on v4 of MINI on `branch`, with these steps done (and `more` after). */
function log(o: { branch: string; done: string[]; more?: Array<Record<string, unknown>>; version?: number }): EngineEvent[] {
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
      place: { repo: 'r', base: '0'.repeat(40), branch: o.branch },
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
  return bodies.map((b, i) => ({ ...b, seq: i + 1, at: AT }) as unknown as EngineEvent);
}

const preflightOnly: Fb = async (at, args, stdin) => (args[0] === 'preflight' ? shellFb(at, args, stdin) : { code: 2, stdout: '', stderr: 'no' });

function setup(d: string, read: Partial<{ events: EngineEvent[]; dir?: string; continuedAs?: string; fail: string; doc: unknown }>) {
  const runs = createRunManager({ readDirs: [d], fb: preflightOnly, streams: new Set(), recents: configStore(join(TMP, `root${String(++n)}`)) });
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
  return { runs, launcher: createLauncher(runs, { start, engine }), started };
}

/** Dress the repo with v4 and commit it, as the first run did. */
async function dressed(d: string): Promise<void> {
  const { launcher } = setup(d, {});
  const p = await launcher.plan({ project: 'p1', workflow: 'main', version: 4, doc: MINI, folder: d });
  expect(p.ok).toBe(true);
  expect(await launcher.launch({ token: p.token, inputs: { request: 'tea' } })).toMatchObject({ ok: true });
}

const cont = (doc: WorkflowFile, o: { version?: number; force?: string[] } = {}) => ({ project: 'p1', workflow: 'ignored', version: o.version ?? 5, doc, folder: 'r', continues: 'old', ...(o.force ? { force: o.force } : {}) });
const fates = (p: LaunchPlan) => Object.fromEntries((p.update?.rows ?? []).map((r) => [r.key, r.fate]));
const startText = (p: LaunchPlan) => p.steps.find((s) => s.stage === 'start')?.text;

// real compiles, dresses and git: slower than the default 5 s on Windows runners
vi.setConfig({ testTimeout: 90_000 });

describe('CONT1: what carries over, against real compiles', () => {
  it('a changed agent definition runs that step again, and what follows; the steps before it carry', async () => {
    const d = repo();
    await dressed(d);
    runBranch(d, 'flowbench/run-a');
    const { launcher } = setup(d, { events: log({ branch: 'flowbench/run-a', done: ['start', 'write', 'read'] }) });
    const p = await launcher.plan(cont(edit((x) => (x.library.agents[1]!.system = 'You read the note twice.'))));
    expect(p.ok).toBe(true);
    expect(fates(p)).toEqual({ 'main.write': 'keep', 'main.read': 'again', 'main.ok': 'todo', 'main.done': 'todo' });
    expect(p.update).toMatchObject({ from: { runId: 'old', version: 4 }, carried: 1, startsAt: 'Read note', branch: 'flowbench/run-a' });
    expect(p.update?.rows.find((r) => r.key === 'main.read')).toMatchObject({ why: "its agent's definition", own: true });
    expect(startText(p)).toBe('Continues old on a new branch, with its work');
    // the person keeps the changed step: what follows holds too
    const kept = await launcher.plan(cont(edit((x) => (x.library.agents[1]!.system = 'You read the note twice.')), { force: ['main.read'] }));
    expect(fates(kept)).toMatchObject({ 'main.read': 'keep' });
    expect(kept.update?.carried).toBe(2);
    expect(kept.token).not.toBe(p.token);
  });

  it('a changed task (the brief the engine sends) is a changed step', async () => {
    const d = repo();
    await dressed(d);
    runBranch(d, 'flowbench/run-b');
    const { launcher } = setup(d, { events: log({ branch: 'flowbench/run-b', done: ['start', 'write', 'read'] }) });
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
  it('a run that is working, finished, continued already, or on this version', async () => {
    const d = repo();
    await dressed(d);
    runBranch(d, 'flowbench/run-c');
    const at = (more: Array<Record<string, unknown>>, o: { continuedAs?: string; version?: number } = {}) =>
      setup(d, { events: log({ branch: 'flowbench/run-c', done: ['start', 'write'], more, ...(o.version !== undefined ? { version: o.version } : {}) }), ...(o.continuedAs !== undefined ? { continuedAs: o.continuedAs } : {}) }).launcher.plan(cont(next));
    const working = await at([
      { type: 'InstanceReady', inst: 'main:read', attempt: 1 },
      { type: 'EffectRequested', id: 'e1', inst: 'main:read', input: { kind: 'turn', inst: 'main:read', agent: 'reader', me: 'reader', prompt: 'p', cwd: '.', worktree: false } },
      { type: 'EffectStarted', id: 'e1' },
    ]);
    expect(working.update?.blocked).toMatch(/Stop it first/);
    expect((await at([{ type: 'RunEnded', result: 'success', notice: 'Done.' }])).update?.blocked).toMatch(/finished/);
    expect((await at([], { continuedAs: 'newer' })).update?.blocked).toMatch(/already continued/);
    const same = await setup(d, { events: log({ branch: 'flowbench/run-c', done: ['start'], version: 5 }) }).launcher.plan(cont(next));
    expect(same.update?.blocked).toMatch(/already works with this version/);
    expect(same.ok).toBe(false);
    expect(startText(same)).toMatch(/already works/);
  });

  it('no engine, a run it cannot read, a repository this server does not know, a branch that is gone, an old version that does not compile, nothing finished', async () => {
    const d = repo();
    await dressed(d);
    runBranch(d, 'flowbench/run-d');
    const events = log({ branch: 'flowbench/run-d', done: ['start', 'write'] });
    const runs = createRunManager({ readDirs: [d], fb: preflightOnly, streams: new Set(), recents: configStore(join(TMP, 'rootx')) });
    expect((await createLauncher(runs, {}).plan({ ...cont(next), folder: d })).update?.blocked).toMatch(/not connected/);
    expect((await setup(d, { fail: 'No such run.' }).launcher.plan({ ...cont(next), folder: d })).update?.blocked).toBe('The run could not be read: No such run.');
    expect((await setup(d, { events, dir: undefined }).launcher.plan({ ...cont(next), folder: d })).update?.blocked).toMatch(/does not know the run's repository r/);
    expect((await setup(d, { events: log({ branch: 'flowbench/gone', done: ['start', 'write'] }) }).launcher.plan(cont(next))).update?.blocked).toMatch(/branch flowbench\/gone is not in/);
    expect((await setup(d, { events, doc: { broken: true } }).launcher.plan(cont(next))).update?.blocked).toMatch(/v4 of the run cannot be compiled here/);
    expect((await setup(d, { events: log({ branch: 'flowbench/run-d', done: [] }) }).launcher.plan(cont(next))).update?.blocked).toMatch(/Nothing of the run has finished/);
    // a new version that does not compile says so on its compile stage, and the continue refuses with it
    const bad = await setup(d, { events }).launcher.plan(cont(edit((x) => (x.workflows[0]!.steps[1]!['agent'] = 'nobody'))));
    expect(bad.ok).toBe(false);
    expect(bad.update?.blocked).toBeDefined();
  });
});

describe('CONT3–4: the start', () => {
  it('starts from the new dress with the old branch merged in, carrying what holds, with the old run’s input', async () => {
    const d = repo();
    await dressed(d);
    const work = runBranch(d, 'flowbench/run-e');
    const { launcher, started } = setup(d, { events: log({ branch: 'flowbench/run-e', done: ['start', 'write'] }) });
    const p = await launcher.plan(cont(edit((x) => (x.workflows[0]!.steps[3]!['question'] = 'Ship this note?'))));
    expect(p.ok).toBe(true);
    const r = await launcher.launch({ token: p.token, inputs: { request: 'ignored' } });
    expect(r).toMatchObject({ ok: true });
    const s = started[0]!;
    expect(s).toMatchObject({ dir: d, project: 'p1', version: 5, inputs: { request: 'a note on tea' }, params: { lang: 'en' } });
    expect(s.continues).toMatchObject({ run: 'old', commit: work, carry: ['main:start', 'main:write'] });
    const base = s.continues!.base;
    // CONT3: the base has the dress of v5 (on main) and the run's work (its branch) as parents
    expect(sh(d, 'rev-list', '--parents', '-n', '1', base).split(' ').slice(1)).toEqual([sh(d, 'rev-parse', 'main'), work]);
    expect(sh(d, 'show', `${base}:note.md`)).toBe('A note.');
    expect(sh(d, 'show', `${base}:.flowbench/manifest.json`)).toContain('Ship this note?');
    // the person's checkout is not touched by the merge
    expect(sh(d, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(sh(d, 'status', '--porcelain')).toBe('');
  });

  it('CONT4: work that conflicts with the new version stops the start, naming the file; a head that holds the work is the base', async () => {
    const d = repo();
    await dressed(d);
    runBranch(d, 'flowbench/run-f', 'README.md', '# Theirs\n');
    writeFileSync(join(d, 'README.md'), '# Ours\n');
    sh(d, 'commit', '-q', '-am', 'ours');
    const { launcher, started } = setup(d, { events: log({ branch: 'flowbench/run-f', done: ['start', 'write'] }) });
    const p = await launcher.plan(cont(edit((x) => (x.workflows[0]!.steps[3]!['question'] = 'Ship this note?'))));
    const r = await launcher.launch({ token: p.token, inputs: {} });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('conflicts with the new version in README.md') });
    expect(started).toHaveLength(0);

    const e = repo();
    await dressed(e);
    sh(e, 'branch', 'flowbench/run-g');
    const g = setup(e, { events: log({ branch: 'flowbench/run-g', done: ['start', 'write'] }) });
    const q = await g.launcher.plan(cont(edit((x) => (x.workflows[0]!.steps[3]!['question'] = 'Ship this note?'))));
    expect(await g.launcher.launch({ token: q.token, inputs: {} })).toMatchObject({ ok: true });
    expect(g.started[0]!.continues!.base).toBe(sh(e, 'rev-parse', 'main'));
  });
});
