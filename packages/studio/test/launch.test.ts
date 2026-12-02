/**
 * "Run this workflow" (design-2 §1.3, §5): plan and launch against real temp git repos, with the
 * real compiler, kit and dresser. fb.sh's preflight is the real one; run-start / put / state are a
 * small fake, and the ACP agent is an in-process one that just ends its turn.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { agent as agentApp, methods, type ClientApp } from '@agentclientprotocol/sdk';
import type { WorkflowFile } from '@flowbench/schema';
import { afterAll, describe, expect, it } from 'vitest';
import {
  agentOf,
  catalogStore,
  claudeMiddleware,
  configStore,
  createLauncher,
  createRunManager,
  realPath,
  shellFb,
  STAGES,
  type Fb,
  type LaunchPlan,
  type RunEvent,
} from '../src/index.js';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-launch-')));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })); // Windows may still hold a file briefly

/** examples/dogfood/mini.workflow.json */
const MINI: WorkflowFile = {
  format: 'flowbench.workflow/v1',
  harness: { name: 'mini', version: '0.1.0', description: 'Write a note and ask a person to approve it.' },
  params: [],
  library: {
    agents: [{ name: 'writer', description: 'Writes a short note', system: 'You write one short note of two sentences. Nothing else.', model: 'haiku', tools: ['Read', 'Write'] }],
    skills: [],
    rules: [],
    artifacts: [
      { name: 'request', description: 'What the note is about', format: 'markdown' },
      { name: 'note', description: 'The note', format: 'markdown', path: '.work/runs/{run}/note.md' },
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
        { id: 'ok', kind: 'gate', name: 'Approve note', question: 'Keep this note?', inputs: [{ name: 'note', artifact: 'note' }] },
        { id: 'done', kind: 'end', name: 'Done', result: 'success', inputs: [{ name: 'note', artifact: 'note' }] },
      ],
      connections: [
        { id: 'c1', kind: 'handoff', from: { step: 'start', port: 'request' }, to: { step: 'write', port: 'request' } },
        { id: 'c2', kind: 'handoff', from: { step: 'write', port: 'note' }, to: { step: 'ok', port: 'note' } },
        { id: 'c3', kind: 'handoff', from: { step: 'ok', port: 'approve' }, to: { step: 'done', port: 'note' } },
        { id: 'c4', kind: 'loop', from: { step: 'ok', port: 'reject' }, to: { step: 'write', port: 'request' }, maxAttempts: 2 },
      ],
    },
  ],
  root: 'main',
} as unknown as WorkflowFile;

const withSystem = (system: string): WorkflowFile => {
  const d = structuredClone(MINI) as unknown as { library: { agents: Array<{ system: string }> } };
  d.library.agents[0]!.system = system;
  return d as unknown as WorkflowFile;
};

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const status = (cwd: string) => sh(cwd, 'status', '--porcelain', '--untracked-files=all');

let n = 0;
function repo(o: { git?: boolean } = {}): string {
  const d = join(TMP, `repo${++n}`);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'README.md'), '# A repo\n');
  if (o.git === false) return d;
  sh(d, 'init', '-q');
  sh(d, 'symbolic-ref', 'HEAD', 'refs/heads/main'); // git 2.23 has no init -b
  sh(d, 'config', 'user.name', 'Test');
  sh(d, 'config', 'user.email', 'test@local');
  sh(d, 'add', '-A');
  sh(d, 'commit', '-q', '-m', 'init');
  return d;
}

/** An ACP agent that answers every prompt with "Ok." and ends its turn. */
function quietAgent() {
  const app = agentApp({ name: 'fake-claude' })
    .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, systemPrompt: {} } }, authMethods: [] }))
    .onRequest(methods.agent.session.new, () => ({ sessionId: 's1' }))
    .onRequest(methods.agent.session.resume, () => ({}))
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
      await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Ok.' } } });
      return { stopReason: 'end_turn' as const };
    });
  return ((cApp: ClientApp) => {
    const c = cApp.connect(app);
    return { agent: c.agent, close: () => c.close() };
  }) as never;
}

/** Real preflight; run-start / put / state kept the way fb.sh keeps them. A new run gets the next id
 *  (mini-20261130-080000, then …-2) and, with --worktree, its own folder .work/run-wt/<id> (a plain
 *  folder: the fake makes no git worktree). `cwds` gets the folder of each call. */
function fakeFb(calls: string[][], cwds: string[] = []): Fb {
  const first = 'mini-20261130-080000';
  let made = 0;
  return async (at, args, stdin) => {
    calls.push(args);
    cwds.push(at);
    const folder = at.replace(/[\\/]\.work[\\/]run-wt[\\/].*$/, '');
    const runId = args[0] === 'run-start' ? (args.includes('--new') ? (made++ ? `${first}-${made}` : first) : args[args.indexOf('--resume') + 1] ?? first) : (args[1] ?? first);
    const dir = join(folder, '.work', 'runs', runId);
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
    switch (args[0]) {
      case 'preflight':
        return shellFb(folder, args, stdin);
      case 'run-start': {
        if (!args.includes('--new')) return ok(`RESUME ${runId}\n`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'log.md'), `# Run ${runId}\n\n- 2026-11-30T08:00:00Z run started (/mini)\n`);
        if (!args.includes('--worktree')) return ok(`RUN ${runId}\n`);
        const wt = join(folder, '.work', 'run-wt', runId);
        mkdirSync(wt, { recursive: true });
        return ok(`BRANCH flowbench/${runId}\nDIR ${wt}\nRUN ${runId}\n`);
      }
      case 'put':
        writeFileSync(join(folder, args[2]!), stdin ?? '');
        return ok('PUT\n');
      case 'abandon':
        writeFileSync(join(dir, 'abandoned'), `2026-11-30T08:01:00Z\t${args[2] ?? ''}\n`);
        return ok(`ABANDONED ${runId}\n`);
      case 'state':
        return ok('BRANCH main\n');
      default:
        return { code: 2, stdout: '', stderr: `fb.sh: unknown ${args[0]}` };
    }
  };
}

function setup(folders: string[], at?: string) {
  const root = at ?? join(TMP, `root${++n}`);
  const cfg = configStore(root);
  const streams = new Set<(e: RunEvent) => void>();
  const events: RunEvent[] = [];
  streams.add((e) => events.push(e));
  const calls: string[][] = [];
  const cwds: string[] = [];
  const runs = createRunManager({ root, readDirs: folders, agent: () => ({ agent: agentOf('claude')! }), fb: fakeFb(calls, cwds), connect: quietAgent(), refreshMs: 50, streams, recents: cfg });
  return { runs, launcher: createLauncher(runs), cfg, events, calls, cwds, root };
}

const body = (folder: string, doc: WorkflowFile = MINI, version = 4) => ({ project: 'p1', workflow: 'main', version, doc, folder });
const stage = (p: LaunchPlan, s: string) => p.steps.find((x) => x.stage === s)!;

describe('POST /runs/launch/plan', () => {
  it('plans a clean repo in six stages and writes nothing', () => {
    const d = repo();
    const { launcher } = setup([d]);
    const before = status(d);
    const p = launcher.plan(body(d));
    expect(p.steps.map((s) => s.stage)).toEqual([...STAGES]);
    expect(p.ok).toBe(true);
    expect(p.dress).toBe('new');
    expect(p.command).toBe('/mini');
    expect(p.workflowName).toBe('Mini');
    expect(p.inputs.map((i) => i.port)).toEqual(['request']);
    expect(stage(p, 'compile')).toMatchObject({ state: 'done', text: `v4 compiles (#${p.harness.hash.slice(0, 8)})` });
    expect(stage(p, 'check')).toMatchObject({ state: 'done', text: expect.stringContaining('on main · clean') });
    expect(stage(p, 'dress').text).toBe(`Writes ${p.files.length} files`);
    expect(p.files.length).toBeGreaterThan(5);
    expect(p.files.map((f) => f.path)).toContain('.flowbench/bin/fb.sh');
    expect(p.commit).toMatchObject({ message: `Dress with mini 0.1.0 (#${p.harness.hash.slice(0, 8)})`, branch: 'main' });
    expect(p.commit!.paths).toContain('.flowbench/lock.json');
    expect(status(d)).toBe(before);
  });

  it('fails the stage that cannot pass, with its fix, and writes nothing', () => {
    // a dirty file the dress writes: Check names it and offers to commit it or set it aside
    const dirty = repo();
    writeFileSync(join(dirty, '.gitignore'), 'mine\n');
    sh(dirty, 'add', '.gitignore');
    sh(dirty, 'commit', '-q', '-m', 'ignore');
    writeFileSync(join(dirty, '.gitignore'), 'mine\nmore\n');
    const { launcher } = setup([dirty]);
    const before = status(dirty);
    let p = launcher.plan(body(dirty));
    expect(p.ok).toBe(false);
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', text: '.gitignore has changes not committed yet', fix: expect.stringContaining('This run would write over it'), dirty: ['.gitignore'] });
    expect(stage(p, 'dress').state).toBe('todo');
    expect(status(dirty)).toBe(before);

    // not a git repository
    const plain = repo({ git: false });
    p = setup([plain]).launcher.plan(body(plain));
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', text: 'Not a git repository', fix: expect.stringContaining('git init') });

    // a detached HEAD
    const det = repo();
    sh(det, 'checkout', '-q', '--detach');
    p = setup([det]).launcher.plan(body(det));
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', text: 'No branch checked out' });
    expect(status(det)).toBe('');

    // a folder FlowBench may not use
    p = setup([det]).launcher.plan(body(join(TMP, 'elsewhere')));
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', fix: expect.stringContaining('Add a folder') });

    // a version with errors
    const bad = structuredClone(MINI) as unknown as { workflows: Array<{ steps: Array<{ agent?: string }> }> };
    bad.workflows[0]!.steps[1]!.agent = 'nobody';
    p = setup([det]).launcher.plan(body(det, bad as unknown as WorkflowFile));
    expect(stage(p, 'compile')).toMatchObject({ state: 'failed', text: 'v4 has errors' });
    expect(stage(p, 'check').state).toBe('todo');
  });

  it('refuses a malformed body with 400', () => {
    const { launcher } = setup([]);
    expect(() => launcher.plan({ project: 'p1', workflow: 'main', version: 0, doc: MINI, folder: '/x' })).toThrow(/version/);
    expect(() => launcher.plan({ project: '../x', workflow: 'main', version: 1, doc: MINI, folder: '/x' })).toThrow(/project/);
  });
});

describe('POST /runs/launch', { timeout: 60_000 }, () => { // git + dress + bash preflight: slow on Windows CI
  it('dresses, commits exactly the plan paths, preflights and starts; then plans skip; a changed doc updates', async () => {
    const d = repo();
    const { runs, launcher, cfg, events, calls, root } = setup([d]);
    const p = launcher.plan(body(d));
    const head0 = sh(d, 'rev-parse', 'HEAD').trim();
    const r = await launcher.launch({ token: p.token, inputs: { request: 'A note about tea.' } });
    expect(r).toMatchObject({ ok: true });
    const rid = (r as { rid: string }).rid;
    await runs.idle();

    // one commit on main, exactly the plan's paths, with the message
    expect(sh(d, 'rev-list', '--count', `${head0}..HEAD`).trim()).toBe('1');
    expect(sh(d, 'log', '-1', '--format=%s').trim()).toBe(p.commit!.message);
    const committed = sh(d, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort();
    expect(committed).toEqual(p.commit!.paths);
    expect(sh(d, 'status', '--porcelain', '--untracked-files=all', '--', '.', ':!.work').trim()).toBe('');
    expect(calls.filter((c) => c[0] === 'preflight')).toHaveLength(1); // not run twice

    // launch events in stage order, each stage ending done
    const ls = events.filter((e): e is Extract<RunEvent, { type: 'launch' }> => e.type === 'launch' && e.token === p.token);
    const ends = ls.filter((e) => e.step.state !== 'running').map((e) => e.step.stage);
    expect(ends).toEqual([...STAGES]);
    expect(ls.at(-1)!.step).toMatchObject({ stage: 'start', state: 'done', text: 'Run mini-20261130-080000 started' });

    // the record and the summary carry project, workflow, version and hash
    const list = await runs.list('p1');
    expect(list.map((x) => x.rid)).toEqual([rid]);
    expect(list[0]).toMatchObject({ project: 'p1', workflowId: 'main', version: 4, harnessHash: p.harness.hash });
    expect(await runs.list('p2')).toEqual([]);
    expect((await runs.list()).length).toBe(1);
    const view = await runs.view(rid);
    expect(view.run.steps.find((s) => s.key === 'main.write')?.outputs).toEqual(['.work/runs/mini-20261130-080000/note.md']);

    // recents, kept by a settings save
    expect(cfg.recent('p1')).toEqual([d]);
    cfg.save({ agent: 'claude', models: {} });
    expect(cfg.recent('p1')).toEqual([d]);
    expect(JSON.parse(readFileSync(cfg.file, 'utf8')).runs.recent.p1).toEqual([d]);
    const folders = await runs.folders('p1');
    expect(folders[0]).toMatchObject({ path: d, recent: true, dressed: true, git: { repo: true, branch: 'main' }, harness: { name: 'mini', hash: p.harness.hash }, open: { rid, count: 1 } });
    // the run works in its own worktree; the record keeps the repo as its folder
    expect(view.run).toMatchObject({ folder: d, dir: join(d, '.work', 'run-wt', 'mini-20261130-080000') });
    expect(calls.find((c) => c[0] === 'run-start' && c.includes('--new'))).toEqual(['run-start', '/mini', '--new', '--worktree']);

    // while that run is unfinished, a new one still plans: it gets its own worktree
    const beside = launcher.plan(body(d));
    expect(beside.ok).toBe(true);
    expect(stage(beside, 'check')).toMatchObject({ state: 'done', text: expect.stringContaining('1 run open, this one gets its own worktree') });
    await runs.abandon(rid, 'done looking');
    expect((await runs.folders('p1'))[0]!.open).toBeUndefined();
    // after a restart, a finished run whose record has no endedAt is not "open" once settled
    const file = join(root, '.flowbench', 'runs', `${rid}.json`);
    const { endedAt: _e, ...noEnd } = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify(noEnd));
    const fresh = setup([d], root).runs;
    await fresh.settle();
    expect((await fresh.folders('p1'))[0]!.open).toBeUndefined();

    // the same version again: nothing to dress or commit
    const again = launcher.plan(body(d));
    expect(again.dress).toBe('same');
    expect(stage(again, 'dress')).toMatchObject({ state: 'skip', text: 'Already dressed with this harness · skipped' });
    expect(stage(again, 'commit')).toMatchObject({ state: 'skip' });
    expect(again.files).toEqual([]);
    expect(again.commit).toBeUndefined();

    // a changed doc: an update
    const next = launcher.plan(body(d, withSystem('You write one short note of three sentences.'), 5));
    expect(next.dress).toBe('update');
    expect(next.files.some((f) => f.action === 'update')).toBe(true);
  });

  it('two launches in one repo both start, each run in its own worktree', async () => {
    const d = repo();
    const { runs, launcher, cwds, calls } = setup([d]);
    const r1 = await launcher.launch({ token: launcher.plan(body(d)).token, inputs: { request: 'one' } });
    const r2 = await launcher.launch({ token: launcher.plan(body(d)).token, inputs: { request: 'two' } });
    expect([r1.ok, r2.ok]).toEqual([true, true]);
    await runs.idle();
    const ids = ['mini-20261130-080000', 'mini-20261130-080000-2'];
    const views = await Promise.all([r1, r2].map((r) => runs.view((r as { rid: string }).rid)));
    expect(views.map((v) => [v.run.runId, v.run.folder, v.run.dir])).toEqual(ids.map((id) => [id, d, join(d, '.work', 'run-wt', id)]));
    // each run's input is in its own run folder (written in-process, not through fb.sh), and its drive resumed it from the repo
    expect(calls.some((c) => c[0] === 'put')).toBe(false);
    expect(ids.map((id) => readFileSync(join(d, '.work', 'runs', id, 'request.md'), 'utf8'))).toEqual(['one', 'two']);
    const resumes = calls.map((c, i) => [c, cwds[i]] as const).filter(([c]) => c[0] === 'run-start' && c.includes('--resume'));
    expect(resumes.map(([c, at]) => [c.at(-1), at]).sort()).toEqual(ids.map((id) => [id, d]));
    expect((await runs.folders('p1'))[0]!.open).toMatchObject({ count: 2 });
    expect(sh(d, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('main');
  });

  it('a file of yours the run does not touch stays out of the commit and does not block the run', async () => {
    const d = repo();
    writeFileSync(join(d, 'run-dashboard.cmd'), '@echo off\n');
    const { launcher } = setup([d]);
    const p = launcher.plan(body(d));
    expect(p.ok).toBe(true);
    expect(stage(p, 'check')).toMatchObject({ state: 'done', text: expect.stringContaining('1 file not committed'), note: "run-dashboard.cmd isn't committed, so this run won't see it.", dirty: ['run-dashboard.cmd'] });
    expect(p.commit!.paths).not.toContain('run-dashboard.cmd');
  });

  it("the dialog's fixes commit or set aside the files Check names, and nothing else", () => {
    const d = repo();
    writeFileSync(join(d, 'a.ts'), 'a\n');
    writeFileSync(join(d, 'b.ts'), 'b\n');
    const { launcher } = setup([d]);
    expect(launcher.fixFolder({ folder: d, action: 'commit', paths: ['a.ts'] })).toMatchObject({ ok: true, text: 'Committed a.ts on main.' });
    expect(sh(d, 'log', '-1', '--format=%s').trim()).toBe('Add a.ts');
    expect(status(d).trim()).toBe('?? b.ts');
    expect(launcher.fixFolder({ folder: d, action: 'stash', paths: ['b.ts'] })).toMatchObject({ ok: true, text: expect.stringContaining('Set aside b.ts') });
    expect(status(d).trim()).toBe('');
    expect(sh(d, 'stash', 'list').trim()).toContain('Set aside by FlowBench');
    expect(launcher.fixFolder({ folder: d, action: 'commit', paths: ['gone.ts'] })).toMatchObject({ text: 'Nothing left to commit.' });
    expect(() => launcher.fixFolder({ folder: d, action: 'commit', paths: 'a.ts' })).toThrow(/as a list/);
  });

  it('refuses a repo whose checkout is on a run branch: the dress would commit onto that run', () => {
    const d = repo();
    sh(d, 'checkout', '-q', '-b', 'flowbench/feature-20261101-090000');
    const { launcher } = setup([d]);
    const p = launcher.plan(body(d));
    expect(p.ok).toBe(false);
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', text: `${basename(d)} is on the run branch flowbench/feature-20261101-090000`, fix: expect.stringContaining('git checkout main') });
    expect(stage(p, 'commit').state).toBe('todo');
  });

  it('the dialog\'s fix switches a clean checkout off a run branch; the run branch stays', async () => {
    const d = repo();
    sh(d, 'checkout', '-q', '-b', 'flowbench/feature-20261101-090000');
    const { launcher, runs } = setup([d]);
    expect((await runs.folders('p1'))[0]!.git).toMatchObject({ branch: 'flowbench/feature-20261101-090000', base: 'main' });
    writeFileSync(join(d, 'b.ts'), 'y\n');
    expect(() => launcher.fixFolder({ folder: d, action: 'switch' })).toThrow(/b\.ts has changes not committed/);
    rmSync(join(d, 'b.ts'));
    expect(launcher.fixFolder({ folder: d, action: 'switch' })).toMatchObject({ ok: true, text: expect.stringContaining('is on main') });
    expect(sh(d, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('main');
    expect(sh(d, 'branch', '--list', 'flowbench/*').trim()).toBe('flowbench/feature-20261101-090000');
    expect(launcher.plan(body(d)).ok).toBe(true);
    expect(() => launcher.fixFolder({ folder: d, action: 'switch' })).toThrow(/not on a run branch/);
    expect(() => launcher.fixFolder({ folder: '/nowhere', action: 'switch' })).toThrow(/not open/);
  });

  it('the dialog\'s fix removes another harness and commits that, so this one can dress', async () => {
    const d = repo();
    const { runs, launcher } = setup([d]);
    const other = { ...MINI, harness: { ...MINI.harness, name: 'other' } } as WorkflowFile;
    const first = launcher.plan(body(d, other));
    expect((await launcher.launch({ token: first.token, inputs: { request: 'x' } })).ok).toBe(true);
    await runs.idle();
    const blocked = launcher.plan(body(d));
    expect(stage(blocked, 'check')).toMatchObject({ state: 'failed', text: 'Dressed with another harness "other"' });
    const before = Number(sh(d, 'rev-list', '--count', 'HEAD').trim());
    expect(launcher.fixFolder({ folder: d, action: 'undress' })).toMatchObject({ ok: true, text: expect.stringContaining('Removed other') });
    expect(Number(sh(d, 'rev-list', '--count', 'HEAD').trim())).toBe(before + 1);
    expect(sh(d, 'log', '-1', '--format=%s').trim()).toMatch(/^Remove harness other /);
    expect(sh(d, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(d, '.flowbench', 'lock.json'))).toBe(false);
    expect(launcher.plan(body(d)).ok).toBe(true);
    expect(() => launcher.fixFolder({ folder: d, action: 'undress' })).toThrow(/not dressed/);
  });

  it('answers 409 with a new plan when the repo changed since the plan', async () => {
    const d = repo();
    const { launcher } = setup([d]);
    const p = launcher.plan(body(d));
    writeFileSync(join(d, 'b.ts'), 'y\n');
    const before = status(d);
    await expect(launcher.launch({ token: p.token, inputs: { request: 'x' } })).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Look again'), plan: expect.objectContaining({ ok: true }) });
    expect(status(d)).toBe(before);
    await expect(launcher.launch({ token: 'nope', inputs: {} })).rejects.toMatchObject({ status: 409 });
  });

  it('a conflict fails Dress and writes nothing', async () => {
    const d = repo();
    const { runs, launcher } = setup([d]);
    const p = launcher.plan(body(d));
    const first = await launcher.launch({ token: p.token, inputs: { request: 'x' } });
    await runs.idle();
    await runs.abandon((first as { rid: string }).rid, 'start over');
    sh(d, 'checkout', '-q', 'main');
    // the person edits the agent's prompt line, and the new version changes the same line
    const agentFile = sh(d, 'ls-files', '.claude/agents').trim().split('\n')[0]!;
    const text = readFileSync(join(d, agentFile), 'utf8').replace('You write one short note of two sentences. Nothing else.', 'Mine: write a haiku.');
    writeFileSync(join(d, agentFile), text);
    sh(d, 'commit', '-q', '-am', 'mine');
    const before = sh(d, 'rev-parse', 'HEAD');
    const c = launcher.plan(body(d, withSystem('Theirs: write a limerick.'), 5));
    expect(stage(c, 'dress')).toMatchObject({ state: 'failed', text: expect.stringMatching(/conflicts? with yours/), link: 'dress' });
    expect(c.ok).toBe(false);
    const r = await launcher.launch({ token: c.token, inputs: { request: 'x' } });
    expect(r).toMatchObject({ ok: false });
    expect(sh(d, 'rev-parse', 'HEAD')).toBe(before);
    expect(sh(d, 'status', '--porcelain', '--', '.', ':!.work')).toBe('');
  });

  it('a failed commit stops at Commit; the next plan offers to commit what was written', async () => {
    const d = repo();
    const { launcher } = setup([d]);
    sh(d, 'config', 'core.hooksPath', join(TMP, `hooks${n}`));
    mkdirSync(join(TMP, `hooks${n}`), { recursive: true });
    writeFileSync(join(TMP, `hooks${n}`, 'pre-commit'), '#!/bin/sh\necho "no commits today" >&2\nexit 1\n', { mode: 0o755 });
    const p = launcher.plan(body(d));
    const r = await launcher.launch({ token: p.token, inputs: { request: 'x' } });
    expect(r).toMatchObject({ ok: false, error: 'no commits today' });
    const after = launcher.plan(body(d));
    expect(after.dress).toBe('same');
    expect(stage(after, 'check')).toMatchObject({ state: 'done', text: expect.stringContaining('harness files to commit') });
    expect(stage(after, 'dress').state).toBe('skip');
    expect(stage(after, 'commit').state).toBe('todo');
    expect(after.ok).toBe(true);
  });
});

describe('the launch routes', { timeout: 60_000 }, () => {
  let server: Server | undefined;
  afterAll(() => server?.close());
  it('serves plan, launch, ?project= and refuses cross-site posts', async () => {
    const d = repo();
    const s = setup([d]);
    const mw = claudeMiddleware({ readDirs: [d], config: s.cfg, runs: s.runs, launcher: s.launcher });
    server = createServer((req, res) => void mw(req, res, () => res.end('next')));
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const call = (method: string, path: string, b?: unknown, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; json: Record<string, unknown> }>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, method, path, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
          let t = '';
          res.on('data', (c: Buffer) => (t += c.toString()));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(t) as Record<string, unknown> }));
        });
        req.on('error', reject);
        req.end(b === undefined ? undefined : JSON.stringify(b));
      });
    const B = '/__flowbench/claude/runs';
    expect((await call('POST', `${B}/launch/plan`, body(d), { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await call('POST', `${B}/launch/plan`, { folder: d })).status).toBe(400);
    const pl = await call('POST', `${B}/launch/plan`, body(d));
    expect(pl.status).toBe(200);
    const plan = pl.json.plan as LaunchPlan;
    expect(plan.ok).toBe(true);
    const la = await call('POST', `${B}/launch`, { token: plan.token, inputs: { request: 'x' } });
    expect(la.json).toMatchObject({ ok: true, rid: expect.any(String) });
    await s.runs.idle();
    const mine = await call('GET', `${B}?project=p1`);
    expect((mine.json.runs as unknown[]).length).toBe(1);
    expect(((await call('GET', `${B}?project=p9`)).json.runs as unknown[]).length).toBe(0);
    const f = await call('GET', `${B}/folders?project=p1`);
    expect((f.json.folders as Array<{ recent?: true }>)[0]!.recent).toBe(true);
    const stale = await call('POST', `${B}/launch`, { token: plan.token, inputs: { request: 'x' } });
    expect(stale.status).toBe(409);
  });
});

/**
 * The MCP run tools (packages/mcp/src/runs.ts) against this real server: a Claude session drives
 * the same runs the app shows. The fake agent ends every turn with "Ok." and no fb.sh step, so the
 * run stops and asks the person: a question item, answered over MCP.
 */
describe('the MCP run tools', { timeout: 60_000 }, () => {
  let server: Server | undefined;
  afterAll(() => server?.close());
  it('list_repos, start_run from a file (dry, then real), list_runs, get_run, wait_for_run, answer_need, message_run', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { createServer: mcpServer, createClient } = await import('@flowbench/mcp');
    const d = repo();
    const s = setup([d]);
    const mw = claudeMiddleware({ readDirs: [d], config: s.cfg, runs: s.runs, launcher: s.launcher });
    server = createServer((req, res) => void mw(req, res, () => res.end('next')));
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const file = join(TMP, 'mini.workflow.json');
    writeFileSync(file, JSON.stringify(MINI));

    const [a, b] = InMemoryTransport.createLinkedPair();
    await mcpServer({ cwd: TMP }, { runs: createClient({ cwd: TMP, url }) }).connect(a);
    const client = new Client({ name: 't', version: '0' });
    await client.connect(b);
    const tool = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await client.callTool({ name, arguments: args });
      const text = (r.content as Array<{ text: string }>)[0]!.text;
      return (text.startsWith('{') ? JSON.parse(text) : { ok: false, error: text }) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    };

    const tools = (await client.listTools()).tools;
    expect(tools.find((t) => t.name === 'abandon_run')!.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false });
    expect(tools.find((t) => t.name === 'get_run')!.annotations).toMatchObject({ readOnlyHint: true });

    let r = await tool('list_repos');
    expect(r).toMatchObject({ ok: true, app: url, repos: [{ repo: basename(d), dressed: false, workflows: [] }] });
    r = await tool('start_run', { repo: basename(d), input: 'tea' });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('not dressed') });

    // dry run: the six stages, nothing written
    const before = status(d);
    r = await tool('start_run', { repo: d, file: 'mini.workflow.json', dryRun: true });
    expect(r).toMatchObject({ ok: true, command: '/mini', dress: 'new', inputs: [{ port: 'request' }], missing: ['request (request)'] });
    expect(r.stages).toHaveLength(6);
    expect(status(d)).toBe(before);

    r = await tool('start_run', { repo: d, file: 'mini.workflow.json', input: 'A note about tea.' });
    expect(r).toMatchObject({ ok: true, rid: expect.any(String), dress: 'new' });
    const rid = r.rid as string;
    await s.runs.idle();

    // the run is the app's run: no project, so it shows in every project
    r = await tool('list_runs', { state: 'unfinished' });
    expect(r.runs.map((x: { rid: string }) => x.rid)).toEqual([rid]);
    expect((await s.runs.list('p1')).map((x) => x.rid)).toEqual([rid]);

    // now dressed: list_repos names the workflow and its input
    r = await tool('list_repos');
    expect(r.repos[0]).toMatchObject({ dressed: true, workflows: [{ command: '/mini', inputs: [{ port: 'request' }] }] });

    // the writer ended its turn without writing its note: the person decides, never a nudge; wait
    // returns at once
    r = await tool('wait_for_run', { run: rid, timeoutSec: 10 });
    expect(r).toMatchObject({ ok: true, returned: 'already', rid, state: 'needs-you' });
    const item = r.needsYou[0];
    expect(item).toMatchObject({ kind: 'question', answers: [{ id: 'reply' }] });

    r = await tool('list_needs');
    expect(r).toMatchObject({ open: 1, items: [{ item: item.item, rid }] });
    r = await tool('get_run', { run: rid });
    expect(r).toMatchObject({ ok: true, rid, workflow: 'Mini', needsYou: [{ item: item.item }] });
    expect(r.transcript.some((l: string) => l.includes('Ok.'))).toBe(true);

    // a reply goes through
    r = await tool('answer_need', { item: item.item, answer: 'reply', comment: 'Carry on with the note.' });
    expect(r).toMatchObject({ ok: true, rid });
    await s.runs.idle();
    const v = await s.runs.view(rid);
    expect(v.run.items.find((i) => i.id === item.item)?.answered).toMatchObject({ answer: 'reply', comment: 'Carry on with the note.' });

    // it still wrote nothing and waits on the person again: a message to "the run" goes to it, the
    // one agent waiting; so does one to the writer by name
    r = await tool('message_run', { run: rid, text: 'Keep it short.' });
    expect(r).toMatchObject({ ok: true, delivery: 'sent' });
    await s.runs.idle();
    r = await tool('message_run', { run: rid, text: 'Keep it short.', agent: 'e-main.write' });
    expect(r).toMatchObject({ ok: true, delivery: 'sent' });
    await s.runs.idle();

    r = await tool('abandon_run', { run: rid, reason: ' ' });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('why') });
    r = await tool('abandon_run', { run: rid, reason: 'Only a test.' });
    expect(r).toMatchObject({ ok: true, did: 'Abandoned.' });
    r = await tool('wait_for_run', { run: rid, timeoutSec: 5 });
    expect(r).toMatchObject({ returned: 'already', state: 'abandoned' });
    await client.close();
  });

  it('find_workflow searches the projects the app sent; start_run runs one by project and workflow', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { createServer: mcpServer, createClient } = await import('@flowbench/mcp');
    const d = repo();
    const s = setup([d]);
    const mw = claudeMiddleware({ readDirs: [d], config: s.cfg, runs: s.runs, launcher: s.launcher, catalog: catalogStore(mkdtempSync(join(TMP, 'cat-'))) });
    const srv = createServer((req, res) => void mw(req, res, () => res.end('next')));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const put = await fetch(`${url}/__flowbench/claude/catalog`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projects: [{ id: 'notes', name: 'mini', version: 2, doc: MINI }, { id: 'draft', name: 'Draft', doc: MINI }] }) });
      expect(put.status).toBe(200);
      const [a, b] = InMemoryTransport.createLinkedPair();
      await mcpServer({ cwd: TMP }, { runs: createClient({ cwd: TMP, url }) }).connect(a);
      const client = new Client({ name: 't', version: '0' });
      await client.connect(b);
      const tool = async (name: string, args: Record<string, unknown> = {}) => JSON.parse((((await client.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0]!.text)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

      let r = await tool('find_workflow', { query: 'get a person to sign off a short note' });
      expect(r.ok).toBe(true);
      expect(r.matches[0]).toMatchObject({ key: 'notes/main', project: 'notes', version: 2, workflow: 'main', command: '/mini' });
      expect(r.matches[0].why.length).toBeGreaterThan(0);
      expect(r.matches[0].summary).toContain('Steps:');
      r = await tool('find_workflow', { query: 'note', project: 'nope' });
      expect(r).toMatchObject({ ok: false, error: expect.stringContaining('no project nope') });

      r = await tool('start_run', { repo: d, project: 'notes', workflow: 'main', dryRun: true });
      expect(r).toMatchObject({ ok: true, command: '/mini', dress: 'new' });
      r = await tool('start_run', { repo: d, project: 'draft', workflow: 'main', dryRun: true });
      expect(r).toMatchObject({ ok: false, error: expect.stringContaining('no saved version') });
      await client.close();
    } finally {
      srv.close();
    }
  });

  it('says plainly when the app is not running', async () => {
    const { createClient, callRunTool } = await import('@flowbench/mcp');
    const r = await callRunTool(createClient({ cwd: TMP, url: 'http://127.0.0.1:9' }), { cwd: TMP }, 'list_runs');
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('FlowBench is not running') });
  });
});

describe('repo settings (config.env) before preflight', { timeout: 60_000 }, () => {
  const withParam = (names: Array<[string, string | undefined]>): WorkflowFile => {
    const d = structuredClone(MINI) as unknown as { params: unknown[]; harness: { version: string } };
    d.params = names.map(([name, value]) => ({ name, description: `What ${name} is`, scope: 'target', ...(value !== undefined ? { value } : {}) }));
    d.harness.version = `0.1.${names.length}`;
    return d as unknown as WorkflowFile;
  };

  it('asks for a setting the repo leaves empty, writes and commits it before preflight', async () => {
    const d = repo();
    const { launcher, calls, runs } = setup([d]);
    // the first dress: one setting with a default
    let p = launcher.plan(body(d, withParam([['test_command', 'npm test']])));
    expect(p.settings).toBeUndefined();
    let a = await launcher.launch({ token: p.token, inputs: { request: 'one' } });
    expect(a.ok).toBe(true);
    await runs.idle();
    expect(readFileSync(join(d, '.flowbench/config.env'), 'utf8')).toContain('test_command=npm test');

    // v2 needs two more: one with a default (the re-dress adds it), one without (asked for)
    const v2 = withParam([['test_command', 'npm test'], ['game_command', undefined], ['lint_command', 'npm run lint']]);
    p = launcher.plan(body(d, v2, 5));
    expect(p.ok).toBe(true);
    expect(p.settings).toEqual([{ name: 'game_command', description: 'What game_command is' }]);
    expect(p.files).toContainEqual({ path: '.flowbench/config.env', action: 'merge' });
    expect(p.commit!.paths).toContain('.flowbench/config.env');
    const before = calls.filter((c) => c[0] === 'preflight').length;
    await expect(launcher.launch({ token: p.token, inputs: { request: 'two' } })).rejects.toThrow(/Fill in game_command/);
    await expect(launcher.launch({ token: p.token, inputs: { request: 'two' }, settings: { game_command: 'a\nb' } })).rejects.toThrow(/one line/);
    a = await launcher.launch({ token: p.token, inputs: { request: 'two' }, settings: { game_command: 'npm start' } });
    expect(a).toMatchObject({ ok: true });
    await runs.idle();
    expect(calls.filter((c) => c[0] === 'preflight')).toHaveLength(before + 1);
    const cfg = readFileSync(join(d, '.flowbench/config.env'), 'utf8');
    expect(cfg).toContain('test_command=npm test');
    expect(cfg).toContain('lint_command=npm run lint');
    expect(cfg).toContain('game_command=npm start');
    expect(status(d)).toBe('');
    expect(sh(d, 'show', '--stat', '--format=%s', 'HEAD')).toContain('.flowbench/config.env');

    // already dressed with v2 and every setting set: nothing asked, nothing committed
    p = launcher.plan(body(d, v2, 5));
    expect(p.settings).toBeUndefined();
    expect(p.commit).toBeUndefined();
  });

  it('asks on a repo already dressed with this harness whose setting is empty, and commits only that', async () => {
    const d = repo();
    const { launcher, runs } = setup([d]);
    const doc = withParam([['game_command', undefined]]);
    let p = launcher.plan(body(d, doc));
    expect(p.settings).toEqual([{ name: 'game_command', description: 'What game_command is' }]);
    let a = await launcher.launch({ token: p.token, inputs: { request: 'one' }, settings: { game_command: 'go run .' } });
    expect(a.ok).toBe(true);
    await runs.idle();
    // the person empties it by hand and commits that
    writeFileSync(join(d, '.flowbench/config.env'), readFileSync(join(d, '.flowbench/config.env'), 'utf8').replace('game_command=go run .', 'game_command='));
    sh(d, 'commit', '-qam', 'empty it');
    p = launcher.plan(body(d, doc));
    expect(stage(p, 'dress').state).toBe('skip');
    expect(p.commit).toMatchObject({ message: 'Set FlowBench settings: game_command', paths: ['.flowbench/config.env'] });
    a = await launcher.launch({ token: p.token, inputs: { request: 'two' }, settings: { game_command: 'go run ./cmd' } });
    expect(a.ok).toBe(true);
    await runs.idle();
    expect(sh(d, 'log', '-1', '--format=%s')).toContain('Set FlowBench settings: game_command');
    expect(status(d)).toBe('');
  });
});

describe('settings per workflow', { timeout: 60_000 }, () => {
  /** MINI plus a second started workflow, "game", whose one script reads game_command. */
  const twoFlows = (): WorkflowFile => {
    const d = structuredClone(MINI) as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    d.params = [
      { name: 'game_command', description: 'Starts the game', scope: 'target' },
      { name: 'note_style', description: 'How notes read', scope: 'target' },
    ];
    d.library.agents[0].system = 'You write one short note in the {{note_style}} style.';
    d.library.scripts = [{ name: 'launch-game', description: 'Starts the game', runtime: 'bash', body: 'cmd="$(bash .flowbench/bin/fb.sh config game_command)"\nbash -c "$cmd"\n' }];
    d.workflows.push({
      id: 'game',
      name: 'Play',
      description: 'Start the game.',
      steps: [
        { id: 'go', kind: 'trigger', name: 'Go', on: 'manual', command: 'play', outputs: [] },
        { id: 'launch', kind: 'script', name: 'Launch', script: 'launch-game' },
        { id: 'end', kind: 'end', name: 'End', result: 'success' },
      ],
      connections: [
        { id: 'g1', kind: 'after', from: { step: 'go' }, to: { step: 'launch' } },
        { id: 'g2', kind: 'after', from: { step: 'launch' }, to: { step: 'end' } },
      ],
    });
    return d as unknown as WorkflowFile;
  };

  it('asks only for the settings the chosen workflow uses, and preflight checks only those', async () => {
    const d = repo();
    const { launcher, runs, calls } = setup([d]);
    const doc = twoFlows();
    let p = launcher.plan(body(d, doc));
    expect(p.ok).toBe(true);
    expect(p.settings).toEqual([{ name: 'note_style', description: 'How notes read' }]);
    const a = await launcher.launch({ token: p.token, inputs: { request: 'one' }, settings: { note_style: 'plain' } });
    expect(a).toMatchObject({ ok: true });
    await runs.idle();
    expect(calls.find((c) => c[0] === 'preflight')).toEqual(['preflight', '--workflow', 'main']);
    const m = JSON.parse(readFileSync(join(d, '.flowbench/manifest.json'), 'utf8')) as { params: unknown[] };
    expect(m.params).toEqual([
      { name: 'game_command', workflows: ['game'] },
      { name: 'note_style', workflows: ['main'] },
    ]);
    // the real fb.sh: main passes without game_command; game, and the whole harness, do not
    const pre = (args: string[]) => shellFb(d, ['preflight', ...args]).then((r) => r.stdout.trim().split('\n'));
    expect((await pre(['--workflow', 'main'])).at(-1)).toBe('PREFLIGHT OK');
    const game = await pre(['--workflow', 'game']);
    expect(game.at(-1)).toMatch(/^PREFLIGHT FAILED/);
    expect(game.join('\n')).toContain('"game_command" is not set');
    expect(game.join('\n')).not.toContain('config note_style');
    expect((await pre([])).at(-1)).toMatch(/^PREFLIGHT FAILED/);
    // planning the game workflow asks for game_command only
    p = launcher.plan({ ...body(d, doc), workflow: 'game' });
    expect(p.settings).toEqual([{ name: 'game_command', description: 'Starts the game' }]);
  });

  it('an optional setting is not asked for, and preflight passes with it empty', async () => {
    const d = repo();
    const { launcher, runs } = setup([d]);
    const doc = twoFlows() as unknown as { params: Array<{ optional?: boolean; value?: string }> };
    doc.params[0]!.optional = true; // game_command may be empty
    doc.params[1]!.value = 'plain';
    const p = launcher.plan({ ...body(d, doc as unknown as WorkflowFile), workflow: 'game' });
    expect(p.ok).toBe(true);
    expect(p.settings).toBeUndefined();
    expect(await launcher.launch({ token: p.token, inputs: {} })).toMatchObject({ ok: true });
    await runs.idle();
    const m = JSON.parse(readFileSync(join(d, '.flowbench/manifest.json'), 'utf8')) as { params: unknown[] };
    expect(m.params).toContainEqual({ name: 'game_command', workflows: ['game'], optional: true });
    const pre = (await shellFb(d, ['preflight', '--workflow', 'game'])).stdout.trim().split('\n');
    expect(pre).toContain('ok    config game_command (empty, optional)');
    expect(pre.at(-1)).toBe('PREFLIGHT OK');
  });
});
