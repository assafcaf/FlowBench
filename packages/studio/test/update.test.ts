/**
 * Continue a run on a new version (docs/runs-update.md): which finished work carries over
 * (carry.ts, against real compiles), and the whole launch against real git repos: the new run
 * gets the old run's committed work, the steps that still hold, and a fresh session.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agent as agentApp, methods, type ClientApp } from '@agentclientprotocol/sdk';
import { compile, resolveTargets } from '@flowbench/core';
import { KIT } from '@flowbench/kit';
import type { WorkflowFile } from '@flowbench/schema';
import { afterAll, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { agentOf, claudeMiddleware, configStore, createLauncher, createRunManager, planCarry, realPath, shellFb, treeSide, type Fb, type FbState, type RunEvent } from '../src/index.js';

const TMP = realPath(mkdtempSync(join(tmpdir(), 'fb-update-')));
afterAll(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

type Doc = { library: { agents: Array<{ name: string; system: string }> }; workflows: Array<{ steps: Array<Record<string, unknown>>; connections: Array<Record<string, unknown>> }> };

/** Write a note, check it, approve it. */
const MINI = {
  format: 'flowbench.workflow/v1',
  harness: { name: 'mini', version: '0.1.0', description: 'Write a note and ask a person to approve it.' },
  params: [],
  library: {
    agents: [
      { name: 'writer', description: 'Writes a short note', system: 'You write one short note of two sentences. Nothing else.', model: 'haiku', tools: ['Read', 'Write'] },
      { name: 'reader', description: 'Reads the note', system: 'You read the note and say if it is clear.', model: 'haiku', tools: ['Read'] },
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

function side(doc: WorkflowFile) {
  const r = compile(doc, { kit: KIT, compilerVersion: '0.1.0', targets: resolveTargets(doc).map((t) => t.id) });
  if (!r.ok || !r.tree || !r.manifest) throw new Error(r.diagnostics.map((d) => d.message).join('\n'));
  return treeSide(r.tree, r.manifest);
}

const state = (steps: Record<string, string>, gates: Record<string, string> = {}): FbState =>
  ({ steps, gates: Object.fromEntries(Object.entries(gates).map(([k, v]) => [k, { decision: v }])), loops: {}, retries: [], waits: [] }) as unknown as FbState;

const fates = (rows: Array<{ key: string; fate: string }>) => Object.fromEntries(rows.map((r) => [r.key, r.fate]));

describe('what carries over (planCarry)', () => {
  const old = side(MINI);
  const ran = state({ 'main.write': 'done', 'main.read': 'done', 'main.ok': 'start' });

  it('the same harness keeps every finished step', () => {
    const p = planCarry({ old, next: side(MINI), root: 'main', state: ran });
    expect(fates(p.rows)).toEqual({ 'main.write': 'keep', 'main.read': 'keep', 'main.ok': 'todo', 'main.done': 'todo' });
    expect(p.keys).toEqual(['main.read', 'main.write']);
    expect(p.startsAt).toBe('Approve note');
  });

  it("a changed step runs again, and so does every step after it; the steps before it stay", () => {
    const p = planCarry({ old, next: side(edit((d) => (d.library.agents[1]!.system = 'You read the note twice.'))), root: 'main', state: ran });
    expect(fates(p.rows)).toEqual({ 'main.write': 'keep', 'main.read': 'again', 'main.ok': 'todo', 'main.done': 'todo' });
    expect(p.rows.find((r) => r.key === 'main.read')).toMatchObject({ why: "its agent's definition", own: true });
    expect(p.keys).toEqual(['main.write']);
    expect(p.startsAt).toBe('Read note');

    const up = planCarry({ old, next: side(edit((d) => (d.workflows[0]!.steps[1]!.task = 'Write three sentences.'))), root: 'main', state: ran });
    expect(fates(up.rows)).toMatchObject({ 'main.write': 'again', 'main.read': 'again' });
    expect(up.rows.find((r) => r.key === 'main.read')).toMatchObject({ why: 'Write note changed' });
    expect(up.keys).toEqual([]);
  });

  it('the person may keep a step that changed itself; what follows then holds too', () => {
    const next = side(edit((d) => (d.workflows[0]!.steps[1]!.task = 'Write three sentences.')));
    const p = planCarry({ old, next, root: 'main', state: ran, force: ['main.write'] });
    expect(fates(p.rows)).toMatchObject({ 'main.write': 'keep', 'main.read': 'keep' });
    expect(p.rows.find((r) => r.key === 'main.write')).toMatchObject({ forced: true });
  });

  it('a step added before where the run is runs, and what follows it runs again', () => {
    const next = side(
      edit((d) => {
        const w = d.workflows[0]!;
        w.steps.splice(2, 0, { id: 'polish', kind: 'agent', name: 'Polish note', agent: 'writer', task: 'Polish the note.', inputs: [{ name: 'note', artifact: 'note' }], outputs: [{ name: 'note2', artifact: 'note' }] });
        w.connections = w.connections.filter((c) => c.id !== 'c2');
        w.connections.push({ id: 'c6', kind: 'handoff', from: { step: 'write', port: 'note' }, to: { step: 'polish', port: 'note' } });
        w.connections.push({ id: 'c7', kind: 'handoff', from: { step: 'polish', port: 'note2' }, to: { step: 'read', port: 'note' } });
      }),
    );
    const p = planCarry({ old, next, root: 'main', state: ran });
    expect(fates(p.rows)).toMatchObject({ 'main.write': 'keep', 'main.polish': 'new', 'main.read': 'again' });
    expect(p.startsAt).toBe('Polish note');
  });

  it('a gate answer carries only with the step; a changed question asks again; a removed step with progress is listed as gone', () => {
    const answered = state({ 'main.write': 'done', 'main.read': 'done', 'main.ok': 'done' }, { 'main.ok': 'approve' });
    expect(planCarry({ old, next: side(MINI), root: 'main', state: answered }).keys).toEqual(['main.ok', 'main.read', 'main.write']);
    const asked = planCarry({ old, next: side(edit((d) => (d.workflows[0]!.steps[3]!.question = 'Ship this note?'))), root: 'main', state: answered });
    expect(fates(asked.rows)).toMatchObject({ 'main.ok': 'again' });
    expect(asked.rows.find((r) => r.key === 'main.ok')).toMatchObject({ why: 'its question or answers' });

    const gone = planCarry({
      old,
      next: side(
        edit((d) => {
          const w = d.workflows[0]!;
          w.steps = w.steps.filter((s) => s.id !== 'read');
          w.connections = w.connections.filter((c) => c.id !== 'c2' && c.id !== 'c3');
          w.steps.find((s) => s.id === 'ok')!.inputs = [{ name: 'note', artifact: 'note' }];
          w.steps.find((s) => s.id === 'done')!.inputs = [{ name: 'note', artifact: 'note' }];
          w.connections.push({ id: 'c8', kind: 'handoff', from: { step: 'write', port: 'note' }, to: { step: 'ok', port: 'note' } });
          w.connections.find((c) => c.id === 'c4')!.to = { step: 'done', port: 'note' };
        }),
      ),
      root: 'main',
      state: ran,
    });
    expect(gone.rows.find((r) => r.key === 'main.read')).toMatchObject({ fate: 'gone', was: 'done' });
    expect(gone.keys).toEqual(['main.write']);
  });

  it("a fan-out's finished items carry while the step is under way", () => {
    const p = planCarry({ old, next: side(MINI), root: 'main', state: state({ 'main.write': 'start', 'main.write.1': 'done', 'main.write.2': 'start' }) });
    expect(p.keys).toEqual(['main.write.1']);
  });
});

/* ───────── the launch, against real git ───────── */

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function repo(): string {
  const d = join(TMP, `repo${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'README.md'), '# A repo\n');
  sh(d, 'init', '-q');
  sh(d, 'symbolic-ref', 'HEAD', 'refs/heads/main'); // git 2.23 has no init -b
  sh(d, 'config', 'user.name', 'Test');
  sh(d, 'config', 'user.email', 'test@local');
  sh(d, 'add', '-A');
  sh(d, 'commit', '-q', '-m', 'init');
  return d;
}

/** Remembers each prompt; declines every turn (so each agent step halts). */
function agent(prompts: string[], sessions: string[]) {
  let n = 0;
  const app = agentApp({ name: 'fake-claude' })
    .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, systemPrompt: {} } }, authMethods: [] }))
    .onRequest(methods.agent.session.new, () => {
      const id = `s${++n}`;
      sessions.push(id);
      return { sessionId: id };
    })
    .onRequest(methods.agent.session.resume, () => ({}))
    .onRequest(methods.agent.session.prompt, async ({ params }) => {
      prompts.push(params.prompt.map((b) => (b.type === 'text' ? b.text : '')).join(''));
      return { stopReason: 'refusal' as const };
    });
  return ((cApp: ClientApp) => {
    const c = cApp.connect(app);
    return { agent: c.agent, close: () => c.close() };
  }) as never;
}

/** Real preflight and log; run-start makes a real git worktree on a run branch, as fb.sh does. */
function fakeFb(): Fb {
  let made = 0;
  return async (at, args, stdin) => {
    const folder = at.replace(/[\\/]\.work[\\/]run-wt[\\/].*$/, '');
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
    switch (args[0]) {
      case 'preflight':
        return shellFb(folder, args, stdin);
      case 'run-start': {
        if (!args.includes('--new')) return ok(`RESUME ${args[args.indexOf('--resume') + 1]}\n`);
        const id = `mini-20261130-08000${made++}`;
        const dir = join(folder, '.work', 'runs', id);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'log.md'), `# Run ${id}\n\n- 2026-11-30T08:00:00Z run started (/mini)\n`);
        writeFileSync(join(dir, 'run.env'), `command=mini\nbranch=flowbench/${id}\nbase=main\nworktree=.work/run-wt/${id}\n`);
        const wt = join(folder, '.work', 'run-wt', id);
        sh(folder, 'worktree', 'add', '-q', '-b', `flowbench/${id}`, wt, 'HEAD');
        return ok(`BRANCH flowbench/${id}\nDIR ${wt}\nRUN ${id}\n`);
      }
      case 'put':
        writeFileSync(join(folder, args[2]!), stdin ?? '');
        return ok('PUT\n');
      case 'log':
        return ok('');
      case 'state':
        return ok('');
      default:
        return { code: 2, stdout: '', stderr: `fb.sh: unknown ${args[0]}` };
    }
  };
}

describe('continue a run on a new version', { timeout: 60_000 }, () => {
  it('plans what carries, then starts a linked run on a new branch with the old work, the kept steps and a fresh session', async () => {
    const d = repo();
    const root = join(TMP, `root${Math.random().toString(36).slice(2, 8)}`);
    const prompts: string[] = [];
    const sessions: string[] = [];
    const runs = createRunManager({ root, readDirs: [d], agent: () => ({ agent: agentOf('claude')! }), fb: fakeFb(), connect: agent(prompts, sessions), refreshMs: 50, streams: new Set<(e: RunEvent) => void>(), recents: configStore(root) });
    const launcher = createLauncher(runs);
    const body = (doc: WorkflowFile, version: number) => ({ project: 'p1', workflow: 'main', version, doc, folder: d });

    const p1 = launcher.plan(body(MINI, 1));
    const r1 = await launcher.launch({ token: p1.token, inputs: { request: 'A note about tea.' } });
    const old = (r1 as { rid: string }).rid;
    await runs.idle();
    const oldId = runs.record(old).runId;
    const oldWt = runs.record(old).dir!;
    // the old run wrote its note, committed some work and got as far as the gate
    const oldRun = join(d, '.work', 'runs', oldId);
    mkdirSync(join(oldRun, 'steps'), { recursive: true });
    writeFileSync(join(oldRun, 'steps', 'main.write.status'), 'done\n');
    writeFileSync(join(oldRun, 'steps', 'main.read.status'), 'done\n');
    writeFileSync(join(oldRun, 'steps', 'main.ok.status'), 'start\n');
    writeFileSync(join(oldRun, 'note.md'), 'Tea is good.\n');
    writeFileSync(join(oldRun, 'review.md'), 'Clear.\n');
    writeFileSync(join(oldWt, 'tea.ts'), 'export const tea = 1;\n');
    sh(oldWt, 'add', 'tea.ts');
    sh(oldWt, 'commit', '-q', '-m', 'tea');
    // a script kept records in git under the run id: a saved spec, a child's, the branch tip; and another run's
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: d, input: 'the spec\n', encoding: 'utf8' }).trim();
    sh(d, 'update-ref', `refs/pad/spec/${oldId}`, blob);
    sh(d, 'update-ref', `refs/pad/failed/${oldId}/${oldId}-w1-T1`, blob);
    sh(d, 'update-ref', `refs/pad/tip/${oldId}`, sh(oldWt, 'rev-parse', 'HEAD').trim());
    sh(d, 'update-ref', `refs/pad/spec/${oldId}-w1-T1`, blob);

    // a working run cannot continue; the same version has nothing to continue on
    expect(launcher.plan({ ...body(MINI, 1), continues: old }).update).toMatchObject({ blocked: 'The run already works with this version.' });

    // v2 changes the reader: Write note carries, Read note runs again
    const v2 = edit((d2) => (d2.library.agents[1]!.system = 'You read the note twice.'));
    const p2 = launcher.plan({ ...body(v2, 2), continues: old });
    expect(p2.ok).toBe(true);
    expect(p2.update).toMatchObject({ from: { rid: old, runId: oldId }, carried: 1, startsAt: 'Read note', branch: `flowbench/${oldId}` });
    expect(fates(p2.update!.rows)).toMatchObject({ 'main.write': 'keep', 'main.read': 'again' });
    // the repo is dressed with v2 on main like a Run; the old run's worktree is not touched
    expect(p2.steps.find((s) => s.stage === 'dress')!.state).toBe('todo');
    const oldHead = sh(oldWt, 'rev-parse', 'HEAD').trim();

    // the same plan over MCP (continue_run, dry run), through the app's HTTP API
    const { callRunTool, createClient } = await import('@flowbench/mcp');
    const server = createServer((req, res) => void claudeMiddleware({ readDirs: [d], config: configStore(root), runs, launcher })(req, res, () => res.end('next')));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      writeFileSync(join(TMP, 'v2.workflow.json'), JSON.stringify(v2));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const dry = await callRunTool(createClient({ cwd: TMP, url }), { cwd: TMP }, 'continue_run', { run: old, file: 'v2.workflow.json', dryRun: true });
      expect(dry).toMatchObject({ ok: true, carried: 1, picksUpAt: 'Read note' });
      expect(dry.steps).toEqual(['keep main.write (Write note)', "again main.read (Read note) · its agent's definition · keepable"]);
    } finally {
      server.close();
    }
    expect(sh(oldWt, 'rev-parse', 'HEAD').trim()).toBe(oldHead);

    const r2 = await launcher.launch({ token: p2.token });
    expect(r2).toMatchObject({ ok: true });
    const nrid = (r2 as { rid: string }).rid;
    await runs.idle();
    const n = runs.record(nrid);
    expect(n).toMatchObject({ continues: old, version: 2, inputs: { request: 'A note about tea.' } });
    expect(runs.record(old)).toMatchObject({ continuedAs: nrid });
    expect(runs.record(old).endedAt).toBeUndefined(); // the old run stays as it was: it can still resume on v1
    expect(sh(oldWt, 'rev-parse', 'HEAD').trim()).toBe(oldHead);

    // the new run's branch has v2's harness and the old run's work
    const nwt = n.dir!;
    expect(readFileSync(join(nwt, 'tea.ts'), 'utf8')).toBe('export const tea = 1;\n');
    expect(readFileSync(join(nwt, '.claude', 'agents', 'reader.md'), 'utf8')).toContain('You read the note twice.');
    expect(readFileSync(join(oldWt, '.claude', 'agents', 'reader.md'), 'utf8')).not.toContain('twice');
    // its state: Write note carried done; the engine picked up at Read note (this fake reader
    // declines, so it halts there); the old files came along
    const nrun = join(d, '.work', 'runs', n.runId);
    expect(readFileSync(join(nrun, 'steps', 'main.write.status'), 'utf8').trim()).toBe('done');
    expect(readFileSync(join(nrun, 'log.md'), 'utf8')).not.toMatch(/STEP main\.write start/);
    expect(readFileSync(join(nrun, 'steps', 'main.read.status'), 'utf8').trim()).toBe('blocked');
    expect(existsSync(join(nrun, 'steps', 'main.ok.status'))).toBe(false);
    expect(readFileSync(join(nrun, 'note.md'), 'utf8')).toBe('Tea is good.\n');
    // the records kept in git carry under the new id; the tip names the new branch's head; a child run's own record does not
    const ref = (r: string) => execFileSync('git', ['rev-parse', '-q', '--verify', r], { cwd: d, encoding: 'utf8' }).trim();
    expect(ref(`refs/pad/spec/${n.runId}`)).toBe(blob);
    expect(ref(`refs/pad/failed/${n.runId}/${oldId}-w1-T1`)).toBe(blob);
    expect(ref(`refs/pad/tip/${n.runId}`)).toBe(sh(nwt, 'rev-parse', 'HEAD').trim());
    expect(ref(`refs/pad/spec/${oldId}`)).toBe(blob); // the old run keeps its own
    expect(() => ref(`refs/pad/spec/${n.runId}-w1-T1`)).toThrow();
    // a fresh session for the step it picks up at, never the carried one
    expect(sessions.length).toBe(2);
    expect(prompts.filter((p) => p.includes(n.runId)).map((p) => p.split('\n')[0])).toEqual(['Read the note.']);
    // the summaries link both ways; the view draws the new run with v2's steps
    const v = await runs.view(nrid);
    expect(v.run).toMatchObject({ continues: old, version: 2 });
    expect((await runs.view(old)).run).toMatchObject({ continuedAs: nrid });

    // once continued, it cannot be continued again
    const v3 = edit((d3) => (d3.library.agents[1]!.system = 'You read the note three times.'));
    expect(launcher.plan({ ...body(v3, 3), continues: old }).update?.blocked).toBe('This run was already continued on a newer version.');

    // Restart of the v1 run runs v1 again, though the repo has v2 installed: the definition it is pinned to
    const again = await runs.restart(old);
    await runs.idle();
    const a = runs.record(again);
    expect(a.version).toBe(1);
    expect(readFileSync(join(d, '.work', 'runs', a.runId, 'definition.json'), 'utf8')).toBe(
      readFileSync(join(d, '.work', 'runs', oldId, 'definition.json'), 'utf8'),
    );
    expect(readFileSync(join(a.dir!, '.claude', 'agents', 'reader.md'), 'utf8')).not.toContain('twice');
  });
});
