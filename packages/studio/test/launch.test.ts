/**
 * "Run this workflow" (design-2 §1.3, ADR-0048): plan and launch against real temp git repos, with
 * the real compiler. The Gateway's preflight and the engine's start are fakes that record what
 * they were asked (the dress is planned by the Compiler and laid by the engine, ADR-0056: their
 * own tests). Nothing here may write the person's repository.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { WorkflowFile } from '@flowbench/schema';
import type { HarnessReadiness, MachineReadiness, PreflightAnswer, ReadinessAsk } from '@flowbench/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import {
  claudeMiddleware,
  configStore,
  createLauncher,
  createRunManager,
  realPath,
  STAGES,
  type EnginePreflight,
  type EngineReader,
  type EngineStart,
  type Fb,
  type LaunchPlan,
  type LaunchStep,
  type RunEvent,
} from '../src/index.js';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Door } from '@flowbench/mcp';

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

/** fb.sh is never called any more: a launch has no preflight of its own (ADR-0048). `calls` gets each call. */
function fakeFb(calls: string[][]): Fb {
  return (_at, args) => {
    calls.push(args);
    return Promise.resolve({ code: 2, stdout: '', stderr: `fb.sh: unknown ${args[0] ?? ''}` });
  };
}

type StartSpec = Parameters<EngineStart>[0];

/** The engine's start: records each spec and answers run-1, run-2…; `refuse` makes it throw. */
function fakeStart(o: { refuse?: string } = {}): { start: EngineStart; started: StartSpec[] } {
  const started: StartSpec[] = [];
  return {
    started,
    start: (s) => {
      if (o.refuse !== undefined) return Promise.reject(new Error(o.refuse));
      started.push(s);
      return Promise.resolve(`run-${String(started.length)}0000000`);
    },
  };
}

type PreSpec = Parameters<EnginePreflight>[0];
/** What the harness lays on a run's branch in these tests (the Compiler's plan, faked). */
const LAID: NonNullable<PreflightAnswer['dress']>['files'] = [
  { path: '.claude/agents/writer.md', action: 'create' },
  { path: '.flowbench/config.env', action: 'create' },
];

/** The Gateway's preflight: records each ask; answers ok with LAID unless `answer` says otherwise. */
function fakePreflight(answer: (s: PreSpec) => Partial<PreflightAnswer> & { conflicts?: Array<{ path: string; reason: string }>; blockers?: string[] } = () => ({})): { preflight: EnginePreflight; asked: PreSpec[] } {
  const asked: PreSpec[] = [];
  return {
    asked,
    preflight: (s) => {
      asked.push(s);
      const { conflicts = [], blockers = [], ...rest } = answer(s);
      const stop = conflicts.length > 0 || blockers.length > 0;
      return Promise.resolve({ ok: !stop && !(rest.problems ?? []).length, commit: s.at, problems: [], dress: { harness: { name: 'mini', version: '0.1.0', hash: 'h' }, files: LAID, conflicts, blockers }, ...rest });
    },
  };
}

function setup(folders: string[], o: { answer?: Parameters<typeof fakePreflight>[0] } = {}) {
  const root = join(TMP, `root${++n}`);
  const cfg = configStore(root);
  const streams = new Set<(e: RunEvent) => void>();
  const events: RunEvent[] = [];
  streams.add((e) => events.push(e));
  const calls: string[][] = [];
  const runs = createRunManager({ readDirs: folders, fb: fakeFb(calls), streams, recents: cfg });
  const engine = fakeStart();
  const pre = fakePreflight(o.answer);
  return { runs, launcher: createLauncher(runs, { start: engine.start, preflight: pre.preflight }), started: engine.started, asked: pre.asked, preflight: pre.preflight, cfg, events, calls, root };
}

const body = (folder: string, doc: WorkflowFile = MINI, version = 4) => ({ project: 'p1', workflow: 'main', version, doc, folder });
const stage = (p: LaunchPlan, s: string) => p.steps.find((x) => x.stage === s)!;
const headOf = (d: string) => sh(d, 'rev-parse', 'HEAD').trim();
/** The repository as git sees it: its branches' heads and its status. A run never changes it. */
const untouched = (d: string) => sh(d, 'for-each-ref', '--format=%(refname) %(objectname)') + status(d);

/** QA P5-4: words that tell the person to do something belong in a fix, with its action. */
const ORDERS = /\b(then (run|look) again|look again|fix (it|them)|set it|pick (a|the)|add it|commit (it|them)|check that|switch to|remove it)\b/i;
const ACTS = ['look', 'replace', 'workflow', 'settings', 'draft', 'republish'];
/** Every failed stage names its fix and the action that does it; no other words of a stage give orders. */
function actionable(steps: LaunchStep[]): void {
  for (const s of steps) {
    expect(s.text).not.toMatch(ORDERS);
    if (s.note) expect(s.note).not.toMatch(ORDERS);
    if (s.fix) expect(ACTS).toContain(s.fix.act);
  }
}

describe('POST /runs/launch/plan', { timeout: 60_000 }, () => { // real compiles and git: slow on Windows CI
  it('plans a clean repo in four stages through the Gateway preflight, and writes nothing', async () => {
    const d = repo();
    const { launcher, asked, calls } = setup([d]);
    const before = untouched(d);
    const p = await launcher.plan(body(d));
    expect(p.steps.map((s) => s.stage)).toEqual(['compile', 'agents', 'check', 'start']);
    expect(p.ok).toBe(true);
    expect(p.command).toBe('/mini');
    expect(p.workflowName).toBe('Mini');
    expect(p.inputs.map((i) => i.port)).toEqual(['request']);
    expect(p.base).toBe(headOf(d));
    expect(stage(p, 'compile')).toMatchObject({ state: 'done', text: `v4 compiles (#${p.harness.hash.slice(0, 8)})` });
    // no engine reader to ask about the machine's agents: the stage is skipped
    expect(stage(p, 'agents')).toMatchObject({ state: 'skip', text: 'No engine to ask' });
    expect(stage(p, 'check')).toMatchObject({ state: 'done', text: `${basename(d)} · main at ${headOf(d).slice(0, 8)}` });
    expect(stage(p, 'start')).toMatchObject({ state: 'todo', text: 'Starts /mini on a new branch · the harness laid on its branch (2 files)', output: 'create .claude/agents/writer.md\ncreate .flowbench/config.env' });
    expect(p.files).toEqual(LAID);
    // the preflight asks about the branch's commit, with the repository's picks; no fb.sh, nothing written
    expect(asked).toEqual([{ dir: d, project: 'p1', version: 4, workflow: 'main', at: headOf(d), bindings: [] }]);
    expect(calls).toEqual([]);
    expect(untouched(d)).toBe(before);
    actionable(p.steps);
  });

  it("lists every credential the run's agents will hold, and the run's repository, in the plan a start consents to (ADR-0047 amendment 1)", async () => {
    const d = repo();
    const credentials = [{ server: 'github', usedBy: "the run's tracker", secrets: [{ name: 'GITHUB_TOKEN', reach: 'every repository its owner can reach' }], limitedTo: 'acme/shop' }];
    const { launcher } = setup([d], { answer: () => ({ credentials, repository: 'acme/shop' }) });
    const p = await launcher.plan(body(d));
    expect(p.credentials).toEqual(credentials);
    expect(p.repository).toBe('acme/shop');
    // a plan with other credentials is another plan: its token changes, so a start consents to what it showed
    const other = setup([d], { answer: () => ({ credentials: [{ ...credentials[0]!, secrets: [{ name: 'GITHUB_TOKEN' }] }], repository: 'acme/shop' }) });
    expect((await other.launcher.plan(body(d))).token).not.toBe(p.token);
    // none: no list
    expect((await setup([d]).launcher.plan(body(d))).credentials).toBeUndefined();
  });

  it('says where the run can push and starts with the push credential the person picked, only one the check offered (ADR-0048 amendment 5)', async () => {
    const d = repo();
    const push = { origin: 'https://github.com/acme/shop.git', host: 'https://github.com', secrets: [{ name: 'GH_PUSH' }, { name: 'GITHUB_TOKEN', reach: 'every repository its owner can reach' }] };
    const { launcher, started } = setup([d], { answer: () => ({ push }) });
    const p = await launcher.plan(body(d));
    expect(p.push).toEqual(push);
    await expect(launcher.launch({ token: p.token, inputs: { request: 'x' }, push: 'OTHER' })).rejects.toThrow('Pick the push credential from GH_PUSH, GITHUB_TOKEN.');
    expect(await launcher.launch({ token: p.token, inputs: { request: 'x' }, push: 'GH_PUSH' })).toMatchObject({ ok: true });
    expect(started[0]?.push).toEqual({ secret: 'GH_PUSH' });
    // none picked: no grant, nothing filled in
    const q = await launcher.plan(body(d));
    expect(await launcher.launch({ token: q.token, inputs: { request: 'x' } })).toMatchObject({ ok: true });
    expect(started[1]?.push).toBeUndefined();
    // an origin git asks no credential for: nothing can be granted
    const ssh = setup([d], { answer: () => ({ push: { origin: 'git@github.com:acme/shop.git', secrets: [] } }) });
    const r = await ssh.launcher.plan(body(d));
    await expect(ssh.launcher.launch({ token: r.token, inputs: { request: 'x' }, push: 'GH_PUSH' })).rejects.toThrow('This repository takes no push credential. Start without one.');
  });

  it('starts a set of trials only as the person asked, 2 to 10 runs; once is a single run (ADR-0069)', async () => {
    const d = repo();
    const { launcher, started } = setup([d]);
    const p = await launcher.plan(body(d));
    for (const bad of [0, 11, 2.5, '3']) await expect(launcher.launch({ token: p.token, inputs: { request: 'x' }, trials: bad })).rejects.toThrow('Run it once, or 2 to 10 times as a set of trials.');
    const r = await launcher.launch({ token: p.token, inputs: { request: 'x' }, trials: 4 });
    expect(r).toMatchObject({ ok: true });
    expect(started[0]?.trials).toBe(4);
    const q = await launcher.plan(body(d));
    expect(await launcher.launch({ token: q.token, inputs: { request: 'x' }, trials: 1 })).toMatchObject({ ok: true });
    expect(started[1]?.trials).toBeUndefined();
  });

  it('checks the version against the machine\'s readiness, by the compiler\'s rules (ADR-0046)', async () => {
    const d = repo();
    const { runs, preflight, asked: preAsked } = setup([d]);
    const before = untouched(d);
    const at = '2026-12-06T10:00:00.000Z';
    const h = (harness: string, o: Partial<HarnessReadiness> = {}): HarnessReadiness => ({ harness, command: `${harness}-acp`, found: true, started: true, transports: { http: true, sse: true }, authMethods: [], signIn: 'signed-in', signInBy: 'agent', from: 'environment', checkedAt: at, ...o });
    const asks: ReadinessAsk[] = [];
    const reader = (answer: () => Promise<MachineReadiness>): EngineReader => ({
      run: () => Promise.reject(new Error('unused')),
      version: () => Promise.reject(new Error('unused')),
      readiness: (ask) => {
        asks.push(ask);
        return answer();
      },
    });
    const asked = (harnesses: HarnessReadiness[]) => createLauncher(runs, { start: fakeStart().start, preflight, engine: reader(() => Promise.resolve({ harnesses, secrets: [], programs: [], servers: [], checkedAt: at })) }).plan(body(d));
    // MINI's agents run on Claude Code
    const fine = await asked([h('claude')]);
    expect(stage(fine, 'compile').state).toBe('done');
    expect(stage(fine, 'agents')).toMatchObject({ state: 'done', text: 'Claude Code is set up and signed in' });
    expect(asks[0]).toEqual({ secrets: [], programs: [], harnesses: ['claude'], fresh: false });
    const none = await asked([h('codex')]);
    expect(none.ok).toBe(false);
    expect(stage(none, 'compile').state).toBe('done');
    expect(stage(none, 'agents')).toMatchObject({ state: 'failed', text: "v4's agents cannot run on this machine yet", fix: { text: 'Set it up in Settings › Runs.', act: 'settings' }, output: 'This workflow runs agents on Claude Code, and this machine runs no Claude Code agent. Add it in Settings › Runs (or FLOWBENCH_ENGINE_AGENTS).' });
    // one read, one row: a gap Agents ready shows stops the plan there, so Check never asks the preflight (which would name it again)
    expect(stage(none, 'check').state).toBe('todo');
    expect(preAsked).toHaveLength(1);
    const out = await asked([h('claude', { signIn: 'signed-out' }), h('codex')]);
    expect(stage(out, 'agents')).toMatchObject({ state: 'failed', output: 'Claude Code is not signed in where FlowBench runs it. Sign it in (docs/docker.md, "Sign in"), then check again in Settings › Runs.' });
    // an agent that cannot say is a note, never "ready"; a harness this version does not use stops nothing
    const unknown = await asked([h('claude', { signIn: 'unknown', signInBy: 'none' }), h('codex', { signIn: 'signed-out' })]);
    expect(stage(unknown, 'agents')).toMatchObject({ state: 'done', text: 'Claude Code is set up', note: "FlowBench can't tell if Claude Code is signed in. If it is not, its first step stops. Give it a readiness command in Settings › Runs to check." });
    // a key it was signed in with is set, not proven: no model call checks it, the first step does
    const keyed = await asked([h('claude', { signedInWith: ['ANTHROPIC_API_KEY'] })]);
    expect(stage(keyed, 'agents')).toMatchObject({ state: 'done', text: 'Claude Code is set up', note: "Claude Code has a key set (ANTHROPIC_API_KEY); it's checked when a step first runs." });
    const down = await createLauncher(runs, { start: fakeStart().start, preflight, engine: reader(() => Promise.reject(new Error('The Gateway does not answer.'))) }).plan(body(d));
    expect(stage(down, 'agents')).toMatchObject({ state: 'failed', text: 'FlowBench could not check the machine it runs on: The Gateway does not answer.', fix: { act: 'look' } });
    expect(untouched(d)).toBe(before);
  });

  it('a gap the preflight reads after Agents ready said ready shows on Agents ready, and Check stops there (the newer read wins)', async () => {
    const d = repo();
    const at = '2026-12-06T10:00:00.000Z';
    const signedOut = 'Claude Code is not signed in where FlowBench runs it. Sign it in (docs/docker.md, "Sign in"), then check again in Settings › Runs.';
    const claude = (signIn: HarnessReadiness['signIn']): MachineReadiness => ({ harnesses: [{ harness: 'claude', command: 'claude-acp', found: true, started: true, transports: { http: true, sse: true }, authMethods: [], signIn, signInBy: 'agent', from: 'environment', checkedAt: at }], secrets: [], programs: [], servers: [], checkedAt: at });
    // signed in at the first read, signed out by the preflight's
    const reads: ReadinessAsk[] = [];
    const engine: EngineReader = {
      run: () => Promise.reject(new Error('unused')),
      version: () => Promise.reject(new Error('unused')),
      readiness: (ask) => {
        reads.push(ask);
        return Promise.resolve(claude(reads.length === 1 ? 'signed-in' : 'signed-out'));
      },
    };
    const plan = (problems: string[]) => {
      reads.length = 0;
      const { runs, preflight } = setup([d], { answer: () => ({ problems }) });
      return createLauncher(runs, { start: fakeStart().start, preflight, engine }).plan(body(d));
    };
    const p = await plan([signedOut]);
    expect(p.ok).toBe(false);
    expect(stage(p, 'agents')).toMatchObject({ state: 'failed', text: "v4's agents cannot run on this machine yet", fix: { act: 'settings' }, output: signedOut });
    expect(stage(p, 'check')).toMatchObject({ state: 'skip', text: 'Stopped at Agents ready' });
    expect(reads.map((r) => r.fresh)).toEqual([false, true]);
    // anything else the preflight says stays on Check, once
    const both = await plan([signedOut, 'The secret JIRA_TOKEN is not set on this machine.']);
    expect(stage(both, 'agents')).toMatchObject({ state: 'failed', output: signedOut });
    expect(stage(both, 'check')).toMatchObject({ state: 'failed', text: 'The secret JIRA_TOKEN is not set on this machine.' });
  });

  it('fails the stage that cannot pass, with its fix and the action that does it (QA P5-4)', async () => {
    // not a git repository
    const plain = repo({ git: false });
    let p = await setup([plain]).launcher.plan(body(plain));
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', text: `${basename(plain)} is not a git repository`, fix: { act: 'look', text: expect.stringContaining('git init in that folder') } });
    actionable(p.steps);

    // a repository with no commit yet: a run starts from one
    const empty = join(TMP, `empty${++n}`);
    mkdirSync(empty);
    sh(empty, 'init', '-q');
    p = await setup([empty]).launcher.plan(body(empty));
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', text: `${basename(empty)} has no commit yet, and a run starts from one`, fix: { act: 'look' } });

    // a folder FlowBench may not use
    const d = repo();
    p = await setup([d]).launcher.plan(body(join(TMP, 'elsewhere')));
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', text: 'That folder is not open to FlowBench.', fix: { act: 'look' } });

    // a version with errors: its fix opens the workflow
    const bad = structuredClone(MINI) as unknown as { workflows: Array<{ steps: Array<{ agent?: string }> }> };
    bad.workflows[0]!.steps[1]!.agent = 'nobody';
    p = await setup([d]).launcher.plan(body(d, bad as unknown as WorkflowFile));
    expect(stage(p, 'compile')).toMatchObject({ state: 'failed', text: 'v4 has errors', fix: { act: 'workflow' } });
    expect(stage(p, 'check').state).toBe('todo');
    actionable(p.steps);

    // the engine would not admit it: its own words, and Settings › Runs
    const before = untouched(d);
    p = await setup([d], { answer: () => ({ problems: ['The tool server "atlassian" needs the secret JIRA_TOKEN, which this machine does not have.'] }) }).launcher.plan(body(d));
    expect(p.ok).toBe(false);
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', text: 'The tool server "atlassian" needs the secret JIRA_TOKEN, which this machine does not have.', fix: { act: 'settings' } });
    actionable(p.steps);

    // the dress cannot be planned on the branch
    p = await setup([d], { answer: () => ({ blockers: ['.claude/settings.json is not valid JSON.'] }) }).launcher.plan(body(d));
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', text: '.claude/settings.json is not valid JSON.', fix: { act: 'look' } });

    // ADR-0058, P7-2: the Registry refuses the plan of a version that cannot run as it is kept; the reason in its details picks the way on
    const refused = (republish: string, problems = [{ message: 'v4 keeps a run plan in the format flowbench.runplan/v9.' }]) =>
      createLauncher(setup([d]).runs, { start: fakeStart().start, preflight: () => Promise.reject(Object.assign(new Error('the Registry\'s own words'), { service: { code: 'refused', message: 'the Registry\'s own words', retryable: false, details: { republish, problems } } })) }).plan(body(d));
    p = await refused('plan-unreadable');
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', text: 'v4 keeps a run plan in a format this FlowBench cannot read', fix: { act: 'republish' }, output: 'v4 keeps a run plan in the format flowbench.runplan/v9.' });
    actionable(p.steps);
    p = await refused('does-not-compile', [{ message: 'The step "write" names no agent.' }]);
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', text: 'v4 cannot run as it is kept, and today\'s compiler cannot build it: The step "write" names no agent.', fix: { act: 'draft' } });
    actionable(p.steps);
    // an older Registry's word for it
    expect(stage(await refused('build-missing'), 'check').fix?.act).toBe('draft');
    // a reason this FlowBench does not know is never read as one it does
    p = await refused('needs-a-new-thing');
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', text: expect.stringContaining('update FlowBench') as string, fix: { act: 'look' } });

    // the Gateway does not answer
    const down = createLauncher(setup([d]).runs, { start: fakeStart().start, preflight: () => Promise.reject(new Error('The Gateway does not answer.')) });
    p = await down.plan(body(d));
    expect(stage(p, 'check')).toMatchObject({ state: 'failed', text: `FlowBench could not check ${basename(d)}: The Gateway does not answer.`, fix: { act: 'look' } });
    actionable(p.steps);
    expect(untouched(d)).toBe(before);
  });

  it('a checkout with changes, on a run branch or detached, still runs: from its commit, nothing written', async () => {
    const d = repo();
    writeFileSync(join(d, 'run-dashboard.cmd'), '@echo off\n');
    writeFileSync(join(d, 'README.md'), '# changed\n');
    const { launcher } = setup([d]);
    const before = untouched(d);
    let p = await launcher.plan(body(d));
    expect(p.ok).toBe(true);
    expect(stage(p, 'check')).toMatchObject({ state: 'done', note: "README.md, run-dashboard.cmd aren't committed, so this run won't see them." });
    actionable(p.steps);
    sh(d, 'stash', '-q', '--include-untracked');
    sh(d, 'checkout', '-q', '-b', 'flowbench/run-0123456789ab');
    p = await launcher.plan(body(d));
    expect(stage(p, 'check')).toMatchObject({ state: 'done', text: `${basename(d)} · flowbench/run-0123456789ab at ${headOf(d).slice(0, 8)}` });
    sh(d, 'checkout', '-q', '--detach');
    p = await launcher.plan(body(d));
    expect(stage(p, 'check')).toMatchObject({ state: 'done', text: `${basename(d)} · ${headOf(d).slice(0, 8)}` });
    expect(before).not.toBe(untouched(d)); // the test moved it, not the launcher
  });

  it('files of the repository that conflict with the harness: the fix plans again on the workflow\'s version', async () => {
    const d = repo();
    const conflicts = [{ path: '.claude/agents/writer.md', reason: 'yours differs from the harness\'s' }];
    const { launcher, asked, started } = setup([d], { answer: (s) => (s.dress?.replace ? {} : { conflicts }) });
    const c = await launcher.plan(body(d));
    expect(c.ok).toBe(false);
    expect(stage(c, 'check')).toMatchObject({ state: 'failed', text: `1 file of ${basename(d)} conflicts with the workflow's`, fix: { act: 'replace', text: "The run can use the workflow's .claude/agents/writer.md instead; yours stays as it is on main." }, output: ".claude/agents/writer.md: yours differs from the harness's" });
    actionable(c.steps);
    const p = await launcher.plan({ ...body(d), replace: true });
    expect(p.ok).toBe(true);
    expect(p.replace).toBe(true);
    expect(asked.at(-1)?.dress).toEqual({ replace: true });
    expect(p.token).not.toBe(c.token);
    expect(stage(p, 'check').note).toContain("The run uses the workflow's version of the files that conflicted");
    expect(await launcher.launch({ token: p.token, inputs: { request: 'x' } })).toMatchObject({ ok: true });
    expect(started[0]?.dress).toEqual({ replace: true });
    // a conflict the harness's version cannot stand in for: fixed in the repository
    const hard = setup([d], { answer: () => ({ conflicts }) });
    const r = await hard.launcher.plan({ ...body(d), replace: true });
    expect(stage(r, 'check')).toMatchObject({ state: 'failed', fix: { act: 'look' } });
  });

  it('another harness on the base is named: the run lays this one over it on its branch', async () => {
    const d = repo();
    const p = await setup([d], { answer: () => ({ dress: { harness: { name: 'mini', version: '0.1.0', hash: 'h' }, replaced: { name: 'other', version: '1.0.0' }, files: LAID, conflicts: [], blockers: [] } }) }).launcher.plan(body(d));
    expect(p.ok).toBe(true);
    expect(p.replaced).toEqual({ name: 'other', version: '1.0.0' });
    expect(stage(p, 'check').note).toBe("The run's branch uses mini instead of other 1.0.0.");
  });

  it('refuses a malformed body with 400', async () => {
    const { launcher } = setup([]);
    await expect(launcher.plan({ project: 'p1', workflow: 'main', version: 0, doc: MINI, folder: '/x' })).rejects.toThrow(/version/);
    await expect(launcher.plan({ project: '../x', workflow: 'main', version: 1, doc: MINI, folder: '/x' })).rejects.toThrow(/project/);
    for (const replace of ['x', ['a.md'], 1]) await expect(launcher.plan({ ...body('/x'), replace })).rejects.toMatchObject({ status: 400 });
  });
});

describe('POST /runs/launch', { timeout: 60_000 }, () => {
  it('binds every need to the servers of the plugin the repository picks (use_<need>), for any capability', async () => {
    const doc = structuredClone(MINI) as unknown as { library: { plugins?: unknown[] }; workflows: Array<{ steps: Array<{ id: string; needs?: unknown[] }> }> };
    doc.library.plugins = [
      { name: 'jira', description: 'Jira issues', servers: [{ name: 'atlassian', transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp' }], provides: ['tracker'] },
      { name: 'linear', description: 'Linear issues', servers: [{ name: 'linear-mcp', transport: 'http', url: 'https://mcp.linear.app/mcp' }, { name: 'linear-docs', transport: 'http', url: 'https://mcp.linear.app/docs' }], provides: ['tracker'] },
      { name: 'slack', description: 'Slack', servers: [{ name: 'slack-mcp', transport: 'http', url: 'https://slack.example/mcp' }], provides: ['chat'] },
      { name: 'teams', description: 'Teams', servers: [{ name: 'teams-mcp', transport: 'http', url: 'https://teams.example/mcp' }], provides: ['chat'] },
    ];
    const write = doc.workflows[0]!.steps.find((x) => x.id === 'write')!;
    write.needs = ['tracker', { capability: 'chat', optional: true }];
    const d = repo();
    const { launcher, started } = setup([d]);
    const p = await launcher.plan(body(d, doc as unknown as WorkflowFile));
    expect(p.settings?.map((x) => x.name)).toEqual(['use_tracker']);
    await expect(launcher.launch({ token: p.token, inputs: { request: 'Tea.' }, settings: { use_tracker: 'asana' } })).rejects.toThrow(/Pick the tracker/);
    const r = await launcher.launch({ token: p.token, inputs: { request: 'Tea.' }, settings: { use_tracker: 'linear' } });
    expect(r).toEqual({ ok: true, rid: 'run-10000000' });
    // the optional need the repo did not pick is left out; the picked plugin's servers, in its order
    expect(started[0]?.bindings).toEqual([{ capability: 'tracker', servers: ['linear-mcp', 'linear-docs'], plugin: 'linear' }]);
    // the pick travels with the run: a config.env the dress makes holds it; the repository is not written
    expect(started[0]?.dress).toEqual({ set: { use_tracker: 'linear' } });
    expect(status(d)).toBe('');
  });

  it('offers again the plugin picked at the project\'s last start on this repository, and checks the run with it (P17-1)', async () => {
    const doc = structuredClone(MINI) as unknown as { library: { plugins?: unknown[] }; workflows: Array<{ steps: Array<{ id: string; needs?: unknown[] }> }> };
    doc.library.plugins = [
      { name: 'jira', description: 'Jira issues', servers: [{ name: 'atlassian', transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp' }], provides: ['tracker'] },
      { name: 'linear', description: 'Linear issues', servers: [{ name: 'linear-mcp', transport: 'http', url: 'https://mcp.linear.app/mcp' }], provides: ['tracker'] },
    ];
    const write = doc.workflows[0]?.steps.find((x) => x.id === 'write');
    if (!write) throw new Error('MINI has no write step');
    write.needs = ['tracker'];
    const d = repo();
    // the engine keeps linear for p1 on this repository; and a plugin no longer in the Library is not offered
    const { launcher, asked, started } = setup([d], { answer: () => ({ picks: [{ capability: 'tracker', plugin: 'linear' }, { capability: 'chat', plugin: 'slack' }] }) });
    const p = await launcher.plan(body(d, doc as unknown as WorkflowFile));
    expect(p.settings).toEqual([expect.objectContaining({ name: 'use_tracker', need: 'tracker', hint: 'linear' })]);
    // asked once with what the repository picks (nothing), then again with the kept pick bound
    expect(asked.map((a) => a.bindings)).toEqual([[], [{ capability: 'tracker', servers: ['linear-mcp'], plugin: 'linear' }]]);
    const r = await launcher.launch({ token: p.token, inputs: { request: 'Tea.' }, settings: { use_tracker: 'linear' } });
    expect(r.ok).toBe(true);
    expect(started[0]?.bindings).toEqual([{ capability: 'tracker', servers: ['linear-mcp'], plugin: 'linear' }]);
    // a kept pick that is no longer one of the choices is not offered, and the plan asks once
    const gone = setup([d], { answer: () => ({ picks: [{ capability: 'tracker', plugin: 'asana' }] }) });
    const q = await gone.launcher.plan(body(d, doc as unknown as WorkflowFile));
    expect(q.settings?.[0]?.hint).toBeUndefined();
    expect(gone.asked).toHaveLength(1);
  });

  it('fills in each setting as given at the project\'s last start here, and preselects nothing the person did not pick: never a guess from the repository (P17-1)', async () => {
    const doc = structuredClone(MINI) as unknown as { params: unknown[]; harness: { version: string }; library: { plugins?: unknown[] }; workflows: Array<{ steps: Array<{ id: string; needs?: unknown[] }> }> };
    doc.library.plugins = [
      { name: 'github', description: 'GitHub issues', servers: [{ name: 'github', transport: 'http', url: 'https://api.githubcopilot.com/mcp/' }], provides: ['tracker'] },
      { name: 'atlassian', description: 'Jira issues', servers: [{ name: 'atlassian', transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp' }], provides: ['tracker'] },
    ];
    doc.params = [{ name: 'test_command', description: 'Runs the tests', scope: 'target' }];
    doc.harness.version = '0.1.9';
    const write = doc.workflows[0]?.steps.find((x) => x.id === 'write');
    if (!write) throw new Error('MINI has no write step');
    write.needs = ['tracker'];
    // a repository on github.com that already points at the GitHub server: still not a pick
    const d = repo();
    sh(d, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
    writeFileSync(join(d, '.mcp.json'), JSON.stringify({ mcpServers: { github: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' } } }));
    sh(d, 'add', '-A');
    sh(d, 'commit', '-qm', 'mcp');
    const fresh = setup([d]);
    const p = await fresh.launcher.plan(body(d, doc as unknown as WorkflowFile));
    expect(p.settings?.map((x) => [x.name, x.hint])).toEqual([
      ['test_command', undefined],
      ['use_tracker', undefined],
    ]);
    // the engine kept atlassian and the test command: both come back as given; a kept value never answers a need
    const kept = setup([d], { answer: () => ({ picks: [{ capability: 'tracker', plugin: 'atlassian' }], values: [{ name: 'test_command', value: 'npm run gate' }, { name: 'use_tracker', value: 'github' }, { name: 'unasked', value: 'x' }] }) });
    const q = await kept.launcher.plan(body(d, doc as unknown as WorkflowFile));
    expect(q.settings?.map((x) => [x.name, x.hint])).toEqual([
      ['test_command', 'npm run gate'],
      ['use_tracker', 'atlassian'],
    ]);
    expect(kept.asked.at(-1)?.bindings).toEqual([{ capability: 'tracker', servers: ['atlassian'], plugin: 'atlassian' }]);
    const r = await kept.launcher.launch({ token: q.token, inputs: { request: 'Tea.' }, settings: { test_command: 'npm run gate', use_tracker: 'atlassian' } });
    expect(r.ok).toBe(true);
    expect(kept.started[0]).toMatchObject({ params: { test_command: 'npm run gate', use_tracker: 'atlassian' }, bindings: [{ capability: 'tracker', servers: ['atlassian'], plugin: 'atlassian' }] });
  });

  it('starts on the engine from the commit the plan checked, and the repository stays as it was', async () => {
    const d = repo();
    const { runs, launcher, started, cfg, events, calls } = setup([d]);
    const p = await launcher.plan(body(d));
    const before = untouched(d);
    const r = await launcher.launch({ token: p.token, inputs: { request: 'A note about tea.' } });
    expect(r).toEqual({ ok: true, rid: 'run-10000000' });
    expect(untouched(d)).toBe(before);
    expect(calls).toEqual([]);

    // the engine starts the published version, in this repository, from its commit, with the inputs
    expect(started).toEqual([{ dir: d, project: 'p1', version: 4, baseRef: 'main', inputs: { request: 'A note about tea.' }, params: {}, bindings: [], workflow: 'main', base: headOf(d) }]);

    // launch events in stage order, each stage ending done
    const ls = events.filter((e): e is Extract<RunEvent, { type: 'launch' }> => e.type === 'launch' && e.token === p.token);
    const ends = ls.filter((e) => e.step.state !== 'running').map((e) => e.step.stage);
    expect(ends).toEqual([...STAGES]);
    expect(ls.at(-1)!.step).toMatchObject({ stage: 'start', state: 'done', text: 'Run 100000 started' });

    // recents, kept by a settings save
    expect(cfg.recent('p1')).toEqual([d]);
    cfg.save({ agent: 'claude', models: {} });
    expect(cfg.recent('p1')).toEqual([d]);
    const folders = await runs.folders('p1');
    expect(folders[0]).toMatchObject({ path: d, recent: true, dressed: false, git: { repo: true, branch: 'main' } });

    // two launches in one repository both start, each from its commit
    const again = await launcher.launch({ token: (await launcher.plan(body(d))).token, inputs: { request: 'two' } });
    expect(again.ok).toBe(true);
    expect(started.map((s) => s.inputs.request)).toEqual(['A note about tea.', 'two']);
  });

  it('without the engine service, or without a published version, or to continue a run, the plan says the run cannot start', async () => {
    const d = repo();
    const { runs, preflight } = setup([d]);
    const none = await createLauncher(runs).plan(body(d));
    expect(none.ok).toBe(false);
    expect(stage(none, 'start')).toMatchObject({ state: 'failed', text: expect.stringContaining('not connected') });
    const { launcher } = setup([d]);
    const unsaved = await launcher.plan({ workflow: 'main', doc: MINI, folder: d });
    expect(stage(unsaved, 'start')).toMatchObject({ state: 'failed', text: 'Only a published version of a project can run.', fix: { act: 'workflow' } });
    const cont = await createLauncher(runs, { start: fakeStart().start, preflight }).plan({ ...body(d), continues: 'run-1' });
    expect(stage(cont, 'start')).toMatchObject({ state: 'failed', text: expect.stringContaining('not connected') });
    // the engine's refusal stops the start, in its words
    const refusing = createLauncher(runs, { start: fakeStart({ refuse: 'That version is not runnable.' }).start, preflight });
    const r = await refusing.launch({ token: (await refusing.plan(body(d))).token, inputs: { request: 'x' } });
    expect(r).toMatchObject({ ok: false, error: 'That version is not runnable.' });
  });

  it('answers 409 with a new plan when the branch moved since the plan; uncommitted files do not count', async () => {
    const d = repo();
    const { launcher, started } = setup([d]);
    const p = await launcher.plan(body(d));
    writeFileSync(join(d, 'b.ts'), 'y\n');
    expect(await launcher.launch({ token: p.token, inputs: { request: 'x' } })).toMatchObject({ ok: true });
    const q = await launcher.plan(body(d));
    sh(d, 'add', 'b.ts');
    sh(d, 'commit', '-qm', 'b');
    await expect(launcher.launch({ token: q.token, inputs: { request: 'x' } })).rejects.toMatchObject({ status: 409, message: 'The repository changed since you looked. This is the plan now.', plan: expect.objectContaining({ ok: true, base: headOf(d) }) });
    await expect(launcher.launch({ token: 'nope', inputs: {} })).rejects.toMatchObject({ status: 409, message: 'The plan is too old.' });
    expect(started).toHaveLength(1);
  });
});

describe('the launch routes', { timeout: 60_000 }, () => {
  let server: Server | undefined;
  afterAll(() => server?.close());
  it('serves plan, launch, ?project=; refuses cross-site posts and has no route that writes the repository', async () => {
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
    expect(la.json).toEqual({ ok: true, rid: 'run-10000000' });
    const f = await call('GET', `${B}/folders?project=p1`);
    expect((f.json.folders as Array<{ recent?: true }>)[0]!.recent).toBe(true);
    const stale = await call('POST', `${B}/launch`, { token: plan.token, inputs: { request: 'x' } });
    expect(stale.status).toBe(409);
    // ADR-0048 item 4: the dialog changes nothing in the repository: no init, stash, switch, undress or commit
    writeFileSync(join(d, 'a.ts'), 'a\n');
    const before = untouched(d);
    for (const action of ['init', 'switch', 'undress', 'commit', 'stash']) expect((await call('POST', `${B}/folders/fix`, { folder: d, action })).status).toBe(404);
    expect(untouched(d)).toBe(before);
  });
});

/**
 * The MCP run tools (packages/mcp/src/runs.ts) against this real server: the repositories and the
 * launch plan are the app's own routes. Runs themselves go through the Gateway
 * (packages/mcp/test/runs.test.ts).
 */
describe('the MCP run tools', { timeout: 60_000 }, () => {
  let server: Server | undefined;
  afterAll(() => server?.close());
  it('list_repos and start_run from a file (dry): the app\'s own routes', async () => {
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
    r = await tool('start_run', { repo: basename(d), input: 'tea', dryRun: true });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('not dressed') });
    r = await tool('start_run', { repo: basename(d), input: 'tea' });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('saved version of a project') });

    // dry run: the four stages, nothing written
    const before = status(d);
    r = await tool('start_run', { repo: d, file: 'mini.workflow.json', dryRun: true });
    // a file is not a published version: it plans, but only a saved project version starts on the engine
    expect(r).toMatchObject({ ok: false, command: '/mini', inputs: [{ port: 'request' }], missing: ['request (request)'] });
    expect(r.stages).toHaveLength(4);
    expect(r.stages.at(-1)).toContain('start: failed · Only a published version of a project can run.');
    expect(status(d)).toBe(before);

    // a real start, the run's steps and answers go through the Gateway: packages/mcp/test/runs.test.ts
    await client.close();
  });

  it("find_workflow searches the Registry's projects through the Library; start_run runs one by project and workflow", async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { createServer: mcpServer, createClient } = await import('@flowbench/mcp');
    const d = repo();
    const s = setup([d]);
    const mw = claudeMiddleware({ readDirs: [d], config: s.cfg, runs: s.runs, launcher: s.launcher });
    const srv = createServer((req, res) => void mw(req, res, () => res.end('next')));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      // the Gateway as MCP reaches it: the Registry's catalog and the Library's Find
      const hit = { project: 'notes', projectName: 'mini', version: 2, workflow: 'main', name: 'mini', score: 1, coverage: 0.6, reasons: [{ label: 'Description', marks: ['note'] }] };
      const gateway = {
        catalogList: () => Promise.resolve({ ok: true as const, value: { items: [{ project: 'notes', name: 'mini', version: 2, hash: `sha256:${'1'.repeat(64)}`, runnable: true, doc: MINI }] } }),
        findWorkflows: () => Promise.resolve({ ok: true as const, value: { items: [hit], searched: 1, complete: true } }),
      } as unknown as Door;
      const [a, b] = InMemoryTransport.createLinkedPair();
      await mcpServer({ cwd: TMP }, { runs: createClient({ cwd: TMP, url, gateway }) }).connect(a);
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
      expect(r).toMatchObject({ ok: true, command: '/mini', files: ['create .claude/agents/writer.md', 'create .flowbench/config.env'] });
      r = await tool('start_run', { repo: d, project: 'draft', workflow: 'main', dryRun: true });
      expect(r).toMatchObject({ ok: false, error: expect.stringContaining('no project draft') });
      await client.close();
    } finally {
      srv.close();
    }
  });

  it('says plainly when the app is not running', async () => {
    const { createClient, callRunTool } = await import('@flowbench/mcp');
    const r = await callRunTool(createClient({ cwd: TMP, url: 'http://127.0.0.1:9' }), { cwd: TMP }, 'list_runs');
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('Is FlowBench running?') });
  });
});

describe('repo settings (config.env) at the base', { timeout: 60_000 }, () => {
  const withParam = (names: Array<[string, string | undefined]>): WorkflowFile => {
    const d = structuredClone(MINI) as unknown as { params: unknown[]; harness: { version: string } };
    d.params = names.map(([name, value]) => ({ name, description: `What ${name} is`, scope: 'target', ...(value !== undefined ? { value } : {}) }));
    d.harness.version = `0.1.${names.length}`;
    return d as unknown as WorkflowFile;
  };

  it('asks for a setting the base leaves empty; the values travel with the start, the repository is not written', async () => {
    const d = repo();
    const { launcher, started, asked } = setup([d]);
    // a setting with the version's own value: not asked, and the dress writes it into a config.env it makes
    let p = await launcher.plan(body(d, withParam([['test_command', 'npm test']])));
    expect(p.settings).toBeUndefined();
    expect(asked.at(-1)?.dress).toEqual({ set: { test_command: 'npm test' } });
    expect(await launcher.launch({ token: p.token, inputs: { request: 'one' } })).toMatchObject({ ok: true });
    expect(started[0]).toMatchObject({ params: { test_command: 'npm test' }, dress: { set: { test_command: 'npm test' } } });

    // one without a value: asked, checked, and carried
    const v2 = withParam([['test_command', 'npm test'], ['game_command', undefined]]);
    p = await launcher.plan(body(d, v2, 5));
    expect(p.ok).toBe(true);
    expect(p.settings).toEqual([{ name: 'game_command', description: 'What game_command is' }]);
    await expect(launcher.launch({ token: p.token, inputs: { request: 'two' } })).rejects.toThrow(/Fill in game_command/);
    await expect(launcher.launch({ token: p.token, inputs: { request: 'two' }, settings: { game_command: 'a\nb' } })).rejects.toThrow(/one line/);
    expect(await launcher.launch({ token: p.token, inputs: { request: 'two' }, settings: { game_command: 'npm start' } })).toMatchObject({ ok: true });
    expect(started.at(-1)).toMatchObject({ params: { test_command: 'npm test', game_command: 'npm start' }, dress: { set: { test_command: 'npm test', game_command: 'npm start' } } });
    expect(status(d)).toBe('');

    // a value the branch's commit holds is not asked; one only in the working tree is not read
    mkdirSync(join(d, '.flowbench'), { recursive: true });
    writeFileSync(join(d, '.flowbench/config.env'), 'game_command=go run .\n');
    p = await launcher.plan(body(d, v2, 5));
    expect(p.settings?.map((x) => x.name)).toEqual(['game_command']);
    sh(d, 'add', '.flowbench/config.env');
    sh(d, 'commit', '-qm', 'settings');
    p = await launcher.plan(body(d, v2, 5));
    expect(p.settings).toBeUndefined();
    expect(await launcher.launch({ token: p.token, inputs: { request: 'three' } })).toMatchObject({ ok: true });
    expect(started.at(-1)?.params).toEqual({ test_command: 'npm test', game_command: 'go run .' });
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

  it('asks only for the settings the chosen workflow uses', async () => {
    const d = repo();
    const { launcher, started } = setup([d]);
    const doc = twoFlows();
    let p = await launcher.plan(body(d, doc));
    expect(p.ok).toBe(true);
    expect(p.settings).toEqual([{ name: 'note_style', description: 'How notes read' }]);
    expect(await launcher.launch({ token: p.token, inputs: { request: 'one' }, settings: { note_style: 'plain' } })).toMatchObject({ ok: true });
    expect(started[0]?.params).toEqual({ note_style: 'plain' });
    p = await launcher.plan({ ...body(d, doc), workflow: 'game' });
    expect(p.settings).toEqual([{ name: 'game_command', description: 'Starts the game' }]);
  });

  it('an optional setting is not asked for', async () => {
    const d = repo();
    const { launcher } = setup([d]);
    const doc = twoFlows() as unknown as { params: Array<{ optional?: boolean; value?: string }> };
    doc.params[0]!.optional = true; // game_command may be empty
    doc.params[1]!.value = 'plain';
    const p = await launcher.plan({ ...body(d, doc as unknown as WorkflowFile), workflow: 'game' });
    expect(p.ok).toBe(true);
    expect(p.settings).toBeUndefined();
    expect(await launcher.launch({ token: p.token, inputs: {} })).toMatchObject({ ok: true });
  });
});

describe('Install harness (part 2b)', () => {
  const answer = { ok: true, branch: 'flowbench/install-p1-main-v4', commit: 'a'.repeat(40), made: true, files: [], conflicts: [], blockers: [] };

  it('asks the Gateway from the commit the folder is on, with the author when given, and changes nothing in the folder', async () => {
    const d = repo();
    const asked: unknown[] = [];
    const { runs } = setup([d]);
    const before = untouched(d);
    const l = createLauncher(runs, { install: (s) => (asked.push(s), Promise.resolve(answer)) });
    expect(await l.install({ project: 'p1', version: 4, folder: d })).toEqual(answer);
    expect(await l.install({ project: 'p1', version: 4, folder: d, author: { name: 'Dana', email: 'dana@example.invalid' } })).toEqual(answer);
    expect(await l.install({ project: 'p1', version: 4, folder: d, wayOfWorking: 'skill' })).toEqual(answer);
    expect(asked).toEqual([
      { dir: d, project: 'p1', version: 4, at: headOf(d) },
      { dir: d, project: 'p1', version: 4, at: headOf(d), author: { name: 'Dana', email: 'dana@example.invalid' } },
      { dir: d, project: 'p1', version: 4, at: headOf(d), wayOfWorking: 'skill' },
    ]);
    expect(untouched(d)).toBe(before);
  });

  it('refuses what it cannot send: no engine, a folder not open to FlowBench, a bad author or version', async () => {
    const d = repo();
    const { runs } = setup([d]);
    const ok = createLauncher(runs, { install: () => Promise.resolve(answer) });
    await expect(createLauncher(runs).install({ project: 'p1', version: 4, folder: d })).rejects.toMatchObject({ status: 503 });
    await expect(ok.install({ project: 'p1', version: 4, folder: join(TMP, 'elsewhere') })).rejects.toMatchObject({ status: 404 });
    await expect(ok.install({ project: 'p1', version: 4, folder: d, author: { name: 'A <x>', email: 'a' } })).rejects.toMatchObject({ status: 400 });
    await expect(ok.install({ project: 'p1', version: 0, folder: d })).rejects.toMatchObject({ status: 400 });
    await expect(ok.install({ project: 'p1', version: 4, folder: d, wayOfWorking: 'yes' })).rejects.toMatchObject({ status: 400 });
  });
});
