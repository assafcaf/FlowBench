/**
 * "Run this workflow" (design-2 §1.3): the browser sends the project's saved version; the server
 * compiles it itself (core + KIT, the call the CLI and the Compile page make), checks the repo,
 * dresses it, commits exactly what the dress touched, runs preflight and starts the run.
 *
 * `plan` writes nothing and answers the six stages. `launch` plans again, compares the token (so
 * the files you confirmed are the files written), then does each stage, sending `launch` events.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { CONFIG_PATH, LOCK_PATH, applySet, needHint, providersOf, baseCopies, envValue, basePath, compile, lockChanged, planDress, planIsNoop, planUndress, resolveTargets, validate } from '@flowbench/core';
import { KIT } from '@flowbench/kit';
import { applyPlan, hasLegacyBase, readTarget } from '@flowbench/kit/node';
import type { DressAction, DressLock, DressPlan, FileTree, Manifest, TargetSnapshot, WorkflowFile } from '@flowbench/schema';
import { commitPaths, defaultBranch, git, gitInfo, isRunBranch, type GitInfo } from './git.js';
import { NEEDS_CLAUDE, paramsFor, preflightArgs, RunError } from './common.js';
import type { RunManager } from './manager.js';
import type { LaunchPlan, LaunchStage, LaunchStep, RunRecord, UpdatePlan } from './types.js';
import { runDirOf } from './fb.js';
import { readInputs } from './history.js';
import { carryRefs, carryState, checkoutSide, mergeOldWork, readStateFiles, treeSide } from './update.js';
import { planCarry, type CarryPlan } from './carry.js';
import { dirOf } from './files.js';

import { COMPILER_VERSION } from './protocol.js';
export { COMPILER_VERSION };
export const PLAN_TTL_MS = 10 * 60_000;
export const STAGES: readonly LaunchStage[] = ['compile', 'check', 'dress', 'commit', 'preflight', 'start'];
const SHOWN = 3;
const WRITES = new Set<DressAction>(['create', 'update', 'merge', 'delete', 'backup']);
const PROJECT = /^[A-Za-z0-9_.-]{1,64}$/;
const SLUG = /^[A-Za-z0-9_.-]{1,80}$/;

/** `POST /runs/launch/plan` body. A launch from a workflow file (the MCP `start_run`) has no
 *  project and no saved version: its run then shows in every project, like a run started in a
 *  dressed repo. */
export interface LaunchBody {
  project?: string;
  workflow: string;
  version?: number;
  doc: WorkflowFile;
  folder: string;
  /** Continue this run (its rid) on the version sent (docs/runs-update.md); folder and workflow are the run's. */
  continues?: string;
  /** Step keys kept although they changed (the person's choice on the plan). */
  force?: string[];
}

/** The commit message, as `commitCommand` in apps/web/src/export/commands.ts words it. */
export const commitMessage = (name: string, version: string, hash: string): string => `Dress with ${name} ${version} (#${hash.slice(0, 8)})`;

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const listed = (ps: string[]) => ps.slice(0, SHOWN).join(', ') + (ps.length > SHOWN ? `, and ${ps.length - SHOWN} more` : '');

/** Throws 400 unless `b` is a plan body. */
export function launchBody(b: Record<string, unknown>): LaunchBody {
  const { project, workflow, version, doc, folder } = b;
  if (project !== undefined && (typeof project !== 'string' || !PROJECT.test(project))) throw new RunError(400, 'Send the project id.');
  if (typeof workflow !== 'string' || !SLUG.test(workflow)) throw new RunError(400, 'Send the workflow id.');
  if (version !== undefined && (typeof version !== 'number' || !Number.isInteger(version) || version < 1)) throw new RunError(400, 'Send the saved version number.');
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new RunError(400, 'Send the saved version (doc).');
  if (typeof folder !== 'string' || !folder) throw new RunError(400, 'Pick a repository.');
  const { continues, force } = b;
  if (continues !== undefined && (typeof continues !== 'string' || !continues)) throw new RunError(400, 'Send the run to continue.');
  if (force !== undefined && (!Array.isArray(force) || force.some((k) => typeof k !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(k)))) throw new RunError(400, 'Send the steps to keep as step keys.');
  return {
    ...(project !== undefined ? { project } : {}),
    workflow,
    ...(version !== undefined ? { version } : {}),
    doc: doc as WorkflowFile,
    folder,
    ...(continues ? { continues } : {}),
    ...(force?.length ? { force: [...new Set(force as string[])].sort() } : {}),
  };
}

/** Every path a dress with `lock` writes: the files it owns, its merges, .gitignore, .gitattributes, base copies and the lock. */
export function ownedBy(lock: DressLock | undefined): (path: string) => boolean {
  const own = new Set<string>([LOCK_PATH, ...(lock?.files ?? []).map((f) => f.path), ...(lock?.merges ?? []).map((m) => m.path)]);
  if (lock?.settings) own.add(lock.settings.path);
  if (lock?.claudeMd) own.add(lock.claudeMd.path);
  if (lock?.gitignore?.added.length) own.add('.gitignore');
  if (lock?.gitattributes?.added.length) own.add('.gitattributes');
  return (p) => own.has(p) || p.startsWith('.flowbench/base/');
}

interface Analysis {
  plan: LaunchPlan;
  body: LaunchBody;
  dir?: string;
  tree?: FileTree;
  snapshot?: TargetSnapshot;
  dress?: DressPlan;
  manifest?: Manifest;
  /** The dress stage writes nothing. */
  noop: boolean;
  /** Paths a commit may take (applied files, base copies, the lock, owned dirty paths). */
  candidates: string[];
  /** Repo settings the person must give before preflight (config.env leaves them empty). */
  settings: string[];
  /** Continue a run: the old run and what carries over. */
  old?: RunRecord;
  carry?: CarryPlan;
}

/** A repo setting's value as typed: one line, at most 1000 characters. */
const SETTING_VALUE = /^[^\r\n]{1,1000}$/;

/** The settings in `want` that `text` (a config.env) leaves empty, as fb.sh preflight reads them. */
export function emptySettings(text: string | undefined, want: string[]): string[] {
  return want.filter((k) => !(envValue(text ?? '', k) ?? ''));
}

/**
 * The new engine's start (docs/cutover-spec.md §1): after the repository is dressed, committed and
 * preflighted here, the run is started by the engine through the Gateway, pinned to the published
 * version. Answers the run id. Without it the old orchestrator starts the run (until it is retired).
 */
export type EngineStart = (o: { dir: string; project: string; version: number; inputs: Record<string, string>; params: Record<string, string> }) => Promise<string>;

export function createLauncher(runs: RunManager, o: { now?: () => number; start?: EngineStart } = {}) {
  const now = o.now ?? Date.now;
  const plans = new Map<string, { body: LaunchBody; at: number }>();
  const prune = () => {
    for (const [k, v] of plans) if (now() - v.at > PLAN_TTL_MS) plans.delete(k);
  };

  function analyse(body: LaunchBody): Analysis {
    const doc = body.doc;
    const steps: LaunchStep[] = STAGES.map((stage) => ({ stage, state: 'todo', text: '' }));
    const at = (s: LaunchStage) => steps[STAGES.indexOf(s)]!;
    const fail = (s: LaunchStage, text: string, fix?: string, extra: Partial<LaunchStep> = {}) => Object.assign(at(s), { state: 'failed', text, ...(fix ? { fix } : {}), ...extra });
    const v = body.version !== undefined ? `v${body.version}` : 'The workflow';
    const name = typeof doc.harness?.name === 'string' ? doc.harness.name : '';
    const plan: LaunchPlan = {
      token: '',
      folder: body.folder,
      folderName: basename(body.folder),
      harness: { name, version: String(doc.harness?.version ?? ''), hash: '' },
      command: '',
      workflowName: doc.workflows?.find?.((w) => w.id === body.workflow)?.name ?? body.workflow,
      inputs: [],
      dress: 'new',
      files: [],
      steps,
      ok: false,
    };
    const out: Analysis = { plan, body, noop: false, candidates: [], settings: [] };
    const finish = (g?: GitInfo, dress?: DressPlan): Analysis => {
      plan.ok = !steps.some((s) => s.state === 'failed');
      plan.token = createHash('sha256')
        .update(JSON.stringify([plan.harness.hash, out.dir ?? body.folder, g?.head ?? '', g?.dirty ?? [], (dress?.steps ?? []).map((s) => `${s.action} ${s.path}`), plan.ok]))
        .digest('hex');
      return out;
    };

    /* 1 · Compile */
    const errors = validate(doc).filter((d) => d.level === 'error');
    if (errors.length) {
      fail('compile', `${v} has errors`, 'Fix them, save a version, then Run.', { output: errors.map((e) => e.message).join('\n') });
      return finish();
    }
    const targets: string[] = resolveTargets(doc).map((t) => t.id);
    // the harness the run's agent reads: its own target's files (Claude Code's agents, or the exec layer Codex and Pi read)
    const runner = runs.agent().agent;
    if (!targets.includes(runner.target ?? 'claude')) {
      fail('compile', `Running with ${runner.step ? runner.name : 'Claude Code'} needs the ${runner.step ? runner.name : 'Claude Code'} target.`, 'Add it in Project settings.');
      return finish();
    }
    const res = compile(doc, { kit: KIT, compilerVersion: COMPILER_VERSION, targets });
    if (!res.ok || !res.tree || !res.manifest) {
      fail('compile', `${v} has errors`, 'Fix them, save a version, then Run.', { output: res.diagnostics.filter((d) => d.level === 'error').map((e) => e.message).join('\n') });
      return finish();
    }
    const tree = res.tree;
    const m = res.manifest;
    out.tree = tree;
    out.manifest = m;
    plan.harness.hash = tree.hash;
    const wf = m.workflows.find((w) => w.id === body.workflow);
    const entry = m.entries.find((e) => e.workflow === body.workflow);
    if (!wf || !entry) {
      fail('compile', wf ? 'The workflow has no Trigger with a command.' : `${v} has no workflow "${body.workflow}".`, 'Add a Trigger with a command, save a version, then Run.');
      return finish();
    }
    plan.workflowName = wf.name;
    plan.command = entry.command;
    const trig = wf.steps.find((s) => s.id === entry.trigger);
    plan.inputs = (trig?.outputs ?? []).map((p) => ({ port: p.port, ...(p.artifact ? { artifact: p.artifact } : {}), path: p.path ?? '', label: p.artifact ?? p.port }));
    Object.assign(at('compile'), { state: 'done', text: `${v} compiles (#${tree.hash.slice(0, 8)})` });

    /* 2 · Check */
    const dir = runs.known(body.folder);
    if (!dir) {
      fail('check', 'That folder is not open to FlowBench.', 'Add it under the repository list (Add a folder…), then Run again.');
      return finish();
    }
    out.dir = dir;
    plan.folder = dir;
    plan.folderName = basename(dir);
    const g = gitInfo(dir);
    if (g.branch) plan.branch = g.branch;
    const snap = readTarget(dir, tree);
    out.snapshot = snap;
    const lock = snap.lock;
    const same = lock?.harness.hash === tree.hash;
    plan.dress = same ? 'same' : lock && lock.harness.name === name ? 'update' : 'new';
    const owned = ownedBy(lock);
    const set = Object.fromEntries((doc.params ?? []).filter((p) => p.scope === 'target' && p.value !== undefined && p.value !== '').map((p) => [p.name, String(p.value)]));
    // Uncommitted files the harness does not own and the dress does not write stay out of the dress
    // commit, and the run's worktree starts from the last commit, so they never reach the run: they
    // do not block it. The rest (harness files, files the dress writes) still do.
    const written = (): Set<string> => {
      try {
        return new Set(planDress(tree, snap, { set, allowDirty: true }).steps.filter((s) => WRITES.has(s.action)).map((s) => s.path));
      } catch {
        return new Set(g.dirty);
      }
    };
    const writes = g.dirty.some((p) => !owned(p)) ? written() : new Set<string>();
    const loose = g.dirty.filter((p) => !owned(p) && !writes.has(p));
    const held = g.dirty.filter((p) => !loose.includes(p));
    const recover = same && held.length > 0 && held.every(owned);
    // Each run gets its own worktree from this checkout's HEAD, so other runs, finished or not, do
    // not stand in the way. The dress commits here, so this checkout must be the repo's own branch.
    const open = runs.openIn(dir);
    const base = isRunBranch(g.branch) ? defaultBranch(dir) : undefined;
    if (!g.repo) fail('check', 'Not a git repository', 'Run `git init` there, then Run again.');
    else if (!g.branch) fail('check', 'No branch checked out', 'Check out a branch first, then Run again.');
    else if (isRunBranch(g.branch))
      fail('check', `${plan.folderName} is on the run branch ${g.branch}`, `A new run starts from your own branch, and the dress commits there. Check out ${base ?? 'your base branch'} in ${dir} (\`git checkout ${base ?? '<branch>'}\`), then Run again.`);
    else if (runs.isBusy(dir)) fail('check', `Another run is working in ${plan.folderName}'s checkout`, 'Wait for it or stop it, then Run again.');
    else if (lock && lock.harness.name !== name) fail('check', `Dressed with another harness "${lock.harness.name}"`, 'Remove it on Dress, then Run again.', { link: 'dress' });
    else if (held.length && !recover)
      fail('check', `${listed(held)} ${held.length === 1 ? 'has changes' : 'have changes'} not committed yet`, `This run would write over ${held.length === 1 ? 'it' : 'them'}. Commit to keep ${held.length === 1 ? 'it' : 'them'} on ${g.branch}, or set ${held.length === 1 ? 'it' : 'them'} aside to bring back later.`, { dirty: held });
    else
      Object.assign(at('check'), {
        state: 'done',
        text: `${plan.folderName} · on ${g.branch} · ${recover ? 'harness files to commit' : loose.length ? `${plural(loose.length, 'file')} not committed` : 'clean'}${open ? ` · ${plural(open.count, 'run')} open, this one gets its own worktree` : ''}`,
        ...(loose.length ? { note: `${listed(loose)} ${loose.length === 1 ? "isn't" : "aren't"} committed, so this run won't see ${loose.length === 1 ? 'it' : 'them'}.`, dirty: loose } : {}),
      });
    if (at('check').state === 'failed') return finish(g);

    /* 3 · Dress */
    const dp = planDress(tree, snap, { set });
    out.dress = dp;
    out.noop = same && planIsNoop(dp, snap, tree) && !hasLegacyBase(dir);
    if (dp.summary.conflict > 0) {
      fail('dress', `${plural(dp.summary.conflict, 'file')} conflict with yours`, 'Resolve them on Dress, then Run again.', { link: 'dress', output: dp.steps.filter((s) => s.action === 'conflict').map((s) => `${s.path}: ${s.reason}`).join('\n') });
      return finish(g, dp);
    }
    if (dp.blockers.length) {
      fail('dress', dp.blockers[0]!, 'Fix it on Dress, then Run again.', { link: 'dress', output: dp.blockers.join('\n') });
      return finish(g, dp);
    }
    if (!out.noop) {
      plan.files = dp.steps.filter((s) => WRITES.has(s.action)).map((s) => ({ path: s.path, action: s.action === 'backup' ? 'update' : (s.action as 'create' | 'update' | 'merge' | 'delete') }));
      const b = baseCopies(tree, snap, dp);
      out.candidates = [...plan.files.map((f) => f.path), ...Object.keys(b.write).map(basePath), ...b.remove.map(basePath), ...(lockChanged(dp, snap) ? [LOCK_PATH] : [])];
      Object.assign(at('dress'), { state: 'todo', text: `Writes ${plural(plan.files.length, 'file')}` });
    } else Object.assign(at('dress'), { state: 'skip', text: 'Already dressed with this harness · skipped' });
    if (recover) out.candidates.push(...held);

    // Settings preflight checks (config.env), as the file will be after the dress: the empty ones
    // are asked for in the dialog, written before the commit and committed with it, so preflight
    // never fails after the dress has already landed on the branch.
    const cfgStep = dp.steps.find((s) => s.path === CONFIG_PATH && typeof s.content === 'string' && WRITES.has(s.action));
    const cfgFile = join(dir, CONFIG_PATH);
    const cfgText = cfgStep ? cfgStep.content : existsSync(cfgFile) ? readFileSync(cfgFile, 'utf8') : undefined;
    out.settings = emptySettings(cfgText, paramsFor(m.params, body.workflow).filter((p) => !p.optional).map((p) => p.name));
    if (out.settings.length) {
      plan.settings = out.settings.map((k) => {
        const need = m.params.find((p) => p.name === k && p.need);
        if (need?.need) {
          // a step's need: pick the plugin, with the one the repo already points at preselected
          const choices = providersOf(doc as WorkflowFile, need.need).filter((p) => !need.choices || need.choices.includes(p.name));
          const mcp = join(dir, '.mcp.json');
          const hint = needHint(choices, { ...(existsSync(mcp) ? { mcpJson: readFileSync(mcp, 'utf8') } : {}), remotes: git(dir, ['remote', '-v']).stdout.split('\n').map((l) => l.split(/\s+/)[1] ?? '').filter(Boolean) });
          return { name: k, need: need.need, choices: choices.map((p) => ({ name: p.name, description: p.description })), ...(hint ? { hint } : {}) };
        }
        const d = doc.params?.find((p) => p.name === k)?.description;
        return { name: k, ...(d ? { description: d } : {}) };
      });
      out.candidates.push(CONFIG_PATH);
    }
    out.candidates = [...new Set(out.candidates)].sort();

    /* 4 · Commit */
    if (out.candidates.length) {
      const message = out.noop && !recover && out.settings.length ? `Set FlowBench settings: ${out.settings.join(', ')}` : commitMessage(name, plan.harness.version, tree.hash);
      plan.commit = { message, branch: g.branch!, paths: out.candidates };
      Object.assign(at('commit'), { state: 'todo', text: `On ${g.branch}: ${plan.commit.message}` });
    } else Object.assign(at('commit'), { state: 'skip', text: 'Skipped' });

    /* 5 · Preflight, 6 · Start */
    Object.assign(at('preflight'), { text: `Checks the harness for ${plan.workflowName} (PREFLIGHT OK)` });
    if (!o.start && !runs.agent().agent.step) fail('start', NEEDS_CLAUDE, 'Choose Claude Code, Codex or Pi on Settings · Agent.');
    else Object.assign(at('start'), { text: `Starts ${plan.command}` });
    return finish(g, dp);
  }

  /**
   * A launch that continues a run on this version (docs/runs-update.md): the run's repo and
   * workflow, the launch stages as for Run, and what carries over from the old run. The token also
   * covers the carry, so what was confirmed is what is carried.
   */
  function analyseAll(body: LaunchBody): Analysis {
    const a = analyseContinue(body);
    // the token names the plan as asked too (project, version), so two asks of one repo never share it
    a.plan.token = createHash('sha256').update(JSON.stringify([a.plan.token, body.project ?? '', body.version ?? 0])).digest('hex');
    return a;
  }

  function analyseContinue(body: LaunchBody): Analysis {
    if (!body.continues) return analyse(body);
    const old = runs.record(body.continues);
    const b = { ...body, folder: old.folder, workflow: old.workflowId };
    const a = analyse(b);
    a.body = b;
    a.old = old;
    const oldRunDir = runDirOf(old.folder, old.runId);
    const u: UpdatePlan = { from: { rid: old.rid, runId: old.runId, ...(old.n ? { n: old.n } : {}), ...(old.version !== undefined ? { version: old.version } : {}) }, rows: [], carried: 0, dirty: 0 };
    const block = (t: string) => {
      u.blocked ??= t;
    };
    const ended = existsSync(join(oldRunDir, 'abandoned')) || /Run finished:/.test(existsSync(join(oldRunDir, 'log.md')) ? readFileSync(join(oldRunDir, 'log.md'), 'utf8') : '');
    if (runs.working(old.rid)) block('The run is working. Stop it first: the new run picks up from where it stopped.');
    else if (ended) block('The run is finished. Start a new run instead.');
    else if (old.continuedAs) block('This run was already continued on a newer version.');
    const oldDir = dirOf(old);
    const oldSide = existsSync(oldDir) ? checkoutSide(oldDir) : undefined;
    if (!oldSide) block("The run's checkout is gone, so its harness cannot be compared. Restart it from scratch instead.");
    if (a.tree && a.manifest && oldSide) {
      if (oldSide.manifest.harness?.sourceHash === a.manifest.harness.sourceHash) block('The run already works with this version.');
      const { state, targets } = readStateFiles(oldRunDir);
      if (!state.branch) block('The run has no branch, so its work cannot come along. Restart it from scratch instead.');
      const carry = planCarry({ old: oldSide, next: treeSide(a.tree, a.manifest), root: old.workflowId, state, targets, ...(body.force ? { force: body.force } : {}) });
      a.carry = carry;
      u.rows = carry.rows;
      u.carried = carry.keys.length;
      if (carry.startsAt) u.startsAt = carry.startsAt;
      u.dirty = gitInfo(oldDir).dirty.length;
      if (state.branch) u.branch = state.branch;
    }
    a.plan.update = u;
    const start = a.plan.steps[STAGES.indexOf('start')]!;
    if (u.blocked) {
      a.plan.ok = false;
      if (start.state !== 'failed') Object.assign(start, { state: 'failed', text: u.blocked });
    } else if (start.state !== 'failed') start.text = `Continues ${old.n ? `#${old.n}` : old.runId} on a new branch, with its work`;
    a.plan.token = createHash('sha256').update(JSON.stringify([a.plan.token, u, body.force ?? []])).digest('hex');
    return a;
  }

  /** Dry run: writes nothing; the plan is kept for PLAN_TTL_MS under its token. */
  function plan(b: Record<string, unknown>): LaunchPlan {
    runs.init();
    prune();
    const body = launchBody(b);
    const a = analyseAll(body);
    plans.set(a.plan.token, { body: a.body, at: now() });
    return a.plan;
  }

  async function launch(b: Record<string, unknown>): Promise<{ ok: true; rid: string } | { ok: false; error: string; steps: LaunchStep[] }> {
    runs.init();
    prune();
    const token = typeof b.token === 'string' ? b.token : '';
    const kept = plans.get(token);
    if (!kept) throw new RunError(409, 'The plan is too old. Look again.');
    const a = analyseAll(kept.body);
    if (a.plan.token !== token) {
      plans.set(a.plan.token, { body: kept.body, at: now() });
      throw Object.assign(new RunError(409, 'The repo changed since you looked. Look again.'), { plan: a.plan });
    }
    const steps = a.plan.steps.map((s) => ({ ...s }));
    const failed = (text: string) => ({ ok: false as const, error: text, steps });
    if (!a.plan.ok) return failed(steps.find((s) => s.state === 'failed')!.text);
    const old = a.old;
    const command = old ? old.command : typeof b.command === 'string' && b.command ? b.command : a.plan.command;
    const entry = a.manifest!.entries.find((e) => e.workflow === kept.body.workflow && (e.command === command || e.command === `/${command.replace(/^\//, '')}`));
    if (!entry) throw new RunError(400, `This workflow has no command ${command}.`);
    // a continued run keeps the old run's input
    const inputs: Record<string, unknown> = old
      ? { ...(old.inputs && Object.keys(old.inputs).length ? old.inputs : readInputs(a.manifest, old)) }
      : b.inputs && typeof b.inputs === 'object' && !Array.isArray(b.inputs)
        ? (b.inputs as Record<string, unknown>)
        : {};
    const trig = a.manifest!.workflows.find((w) => w.id === entry.workflow)?.steps.find((s) => s.id === entry.trigger);
    for (const p of trig?.outputs ?? []) {
      const v = inputs[p.port];
      if (typeof v !== 'string' || !v.trim()) throw new RunError(400, `Write the ${p.artifact ?? p.port} first.`);
    }
    const given = b.settings && typeof b.settings === 'object' && !Array.isArray(b.settings) ? (b.settings as Record<string, unknown>) : {};
    const settings: Record<string, string> = {};
    for (const k of a.settings) {
      const v = typeof given[k] === 'string' ? (given[k] as string).trim() : '';
      const asked = a.plan.settings?.find((x) => x.name === k);
      if (asked?.need) {
        if (!asked.choices?.some((c) => c.name === v)) throw new RunError(400, `Pick the ${asked.need} ${a.plan.folderName} uses${asked.choices?.length ? `: ${asked.choices.map((c) => c.name).join(', ')}` : ''}.`);
      } else if (!SETTING_VALUE.test(v)) throw new RunError(400, v ? `${k} must be one line.` : `Fill in ${k} first.`);
      settings[k] = v;
    }

    const dir = a.dir!;
    const set = (stage: LaunchStage, patch: Partial<LaunchStep>) => {
      const s = steps[STAGES.indexOf(stage)]!;
      Object.assign(s, patch);
      runs.broadcast({ type: 'launch', token, step: { ...s } });
    };
    const stop = (stage: LaunchStage, text: string, fix?: string, output?: string) => {
      set(stage, { state: 'failed', text, ...(fix ? { fix } : {}), ...(output ? { output } : {}) });
      return failed(text);
    };
    set('compile', {});
    set('check', {});
    const release = runs.hold(dir);
    try {
      /* Dress */
      if (steps[2]!.state === 'skip') set('dress', {});
      else {
        set('dress', { state: 'running' });
        try {
          applyPlan(dir, a.dress!, a.snapshot!, a.tree);
        } catch (e) {
          return stop('dress', 'The files could not be written', 'Look at Dress, then Run again.', (e as Error).message);
        }
        set('dress', { state: 'done', text: `Wrote ${plural(a.plan.files.length, 'file')}` });
      }
      /* The settings asked for: into config.env, which the commit then takes */
      if (a.settings.length) {
        const file = join(dir, CONFIG_PATH);
        try {
          writeFileSync(file, applySet(existsSync(file) ? readFileSync(file, 'utf8') : '', settings));
        } catch (e) {
          return stop('dress', `${CONFIG_PATH} could not be written`, 'Look at the file, then Run again.', (e as Error).message);
        }
      }
      /* Commit: what the dress wrote and git sees as changed, nothing else */
      if (a.plan.commit) {
        set('commit', { state: 'running' });
        const want = new Set(a.candidates);
        const paths = gitInfo(dir).dirty.filter((p) => want.has(p) || a.candidates.some((c) => p.startsWith(`${c}/`)));
        if (paths.length) {
          const r = commitPaths(dir, paths, a.plan.commit.message);
          if (r.code !== 0) {
            const msg = (r.stderr || r.stdout).trim().split('\n').filter(Boolean).at(-1) ?? 'git commit failed';
            const who = /user\.(name|email)|tell me who you are|identity/i.test(r.stderr + r.stdout);
            return stop('commit', msg, who ? 'Set `git user.name` and `user.email`, then Run again.' : 'Fix what git says, then Run again.', (r.stderr + r.stdout).trim());
          }
        }
        set('commit', { state: 'done' });
      } else set('commit', {});
      /* Preflight */
      set('preflight', { state: 'running' });
      const pre = await runs.fb(dir, preflightArgs(a.manifest, kept.body.workflow));
      const lines = pre.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.at(-1) !== 'PREFLIGHT OK') return stop('preflight', 'The harness check failed', 'Fix what it names, then Run again.', (pre.stdout + pre.stderr).trim());
      set('preflight', { state: 'done', text: 'PREFLIGHT OK' });
      /* Start */
      set('start', { state: 'running' });
      let rid: string;
      if (o.start) {
        if (old) return stop('start', 'Continuing a run on a newer version is not available on the new engine yet.', 'Restart it from scratch instead.');
        if (!kept.body.project || kept.body.version === undefined) return stop('start', 'Only a published version of a project can run.', 'Save a version, then Run again.');
        try {
          rid = await o.start({ dir, project: kept.body.project, version: kept.body.version, inputs: Object.fromEntries(Object.entries(inputs).filter((e): e is [string, string] => typeof e[1] === 'string')), params: settings });
        } catch (e) {
          return stop('start', (e as Error).message);
        }
        set('start', { state: 'done', text: `Run ${rid.slice(4, 10)} started` });
        plans.delete(token);
        runs.recents?.addRecent(kept.body.project, dir);
        return { ok: true, rid };
      }
      try {
        const carry = a.carry;
        const continues =
          old && carry
            ? {
                rid: old.rid,
                prepare: async (id: string, runDir: string) => {
                  const branch = a.plan.update?.branch;
                  const oldTip = branch ? git(runDir, ['rev-parse', '-q', '--verify', `${branch}^{commit}`]).stdout.trim() : '';
                  if (branch) {
                    const m = mergeOldWork(runDir, branch, `Continue ${old.runId} on ${kept.body.version !== undefined ? `v${kept.body.version}` : 'a new version'}`);
                    if (!m.ok) throw new RunError(409, `${branch} does not merge cleanly onto the new harness. Nothing was started.`, m.output);
                  }
                  carryState(runDirOf(old.folder, old.runId), runDirOf(dir, id), carry);
                  // records a harness keeps in git under the run id (a saved spec, a plan) carry too
                  const head = git(runDir, ['rev-parse', '-q', '--verify', 'HEAD']).stdout.trim();
                  carryRefs(runDir, old.runId, id, oldTip && head ? { from: oldTip, to: head } : undefined);
                  await runs.fb(runDir, ['log', id, `continues ${old.runId}: ${carry.keys.length} finished step${carry.keys.length === 1 ? '' : 's'} carried over`]);
                },
              }
            : undefined;
        rid = await runs.start(dir, entry.command, inputs, {
          ...(kept.body.project ? { project: kept.body.project } : {}),
          ...(kept.body.version !== undefined ? { version: kept.body.version } : {}),
          harnessHash: a.tree!.hash,
          definition: kept.body.doc,
          preflighted: true,
          held: true,
          ...(continues ? { continues } : {}),
        });
      } catch (e) {
        return stop('start', (e as Error).message, undefined, (e as RunError).output);
      }
      set('start', { state: 'done', text: old ? `Run ${rid.slice(7)} continues ${old.runId}` : `Run ${rid.slice(7)} started` });
      plans.delete(token);
      if (kept.body.project) runs.recents?.addRecent(kept.body.project, dir);
      return { ok: true, rid };
    } finally {
      release();
    }
  }

  /**
   * The fixes the Run dialog offers, so a blocked repo is one press from usable:
   * `switch` checks out the repo's default branch when the checkout sits on an old run's branch
   * (the run branch stays as it is); `undress` removes the other harness and commits that, so the
   * next Run dresses with this one; `commit` commits uncommitted files and `stash` sets them aside
   * (`git stash`), each for the `paths` sent (all uncommitted files when none). None runs while a
   * run is working in the checkout.
   */
  function fixFolder(b: Record<string, unknown>): { ok: true; text: string } {
    runs.init();
    const dir = runs.known(typeof b.folder === 'string' ? b.folder : '');
    if (!dir) throw new RunError(400, 'That folder is not open to FlowBench.');
    const action = b.action;
    if (action !== 'switch' && action !== 'undress' && action !== 'commit' && action !== 'stash') throw new RunError(400, 'Send action switch, undress, commit or stash.');
    const g = gitInfo(dir);
    if (!g.repo) throw new RunError(409, 'Not a git repository.');
    if (runs.isBusy(dir)) throw new RunError(409, `A run is working in ${basename(dir)}'s checkout. Wait for it or stop it first.`);
    if (action === 'commit' || action === 'stash') return saveChanges(dir, g, action, b.paths);
    const lock = action === 'undress' ? readTarget(dir).lock : undefined;
    // switching takes the checkout's changes along, so it needs a clean one; removing the harness
    // commits only its own files, so only those must be clean
    const blocking = action === 'switch' ? g.dirty : g.dirty.filter(ownedBy(lock));
    if (blocking.length) throw new RunError(409, `${listed(blocking)} ${blocking.length === 1 ? 'has changes' : 'have changes'} not committed yet. Commit them or set them aside first.`);
    const release = runs.hold(dir);
    try {
      if (action === 'switch') {
        if (!isRunBranch(g.branch)) throw new RunError(409, `${basename(dir)} is on ${g.branch ?? 'no branch'}, not on a run branch.`);
        const base = defaultBranch(dir);
        if (!base) throw new RunError(409, 'This repo has no main or master branch. Check out your branch by hand.');
        const r = git(dir, ['checkout', '-q', base]);
        if (r.code !== 0) throw Object.assign(new RunError(409, `git checkout ${base} failed.`), { output: (r.stderr || r.stdout).trim() });
        return { ok: true, text: `${basename(dir)} is on ${base}. ${g.branch} is kept.` };
      }
      if (isRunBranch(g.branch)) throw new RunError(409, `${basename(dir)} is on the run branch ${g.branch}. Switch to your branch first.`);
      const snap = readTarget(dir);
      if (!lock) throw new RunError(409, `${basename(dir)} is not dressed.`);
      const full = planUndress(snap);
      if (full.blockers.length) throw new RunError(409, full.blockers[0]!);
      // .gitignore keeps its lines: they hide the old runs' .work/, which would otherwise show up
      // as uncommitted and block the next Run; the next dress wants the same lines anyway.
      const p = { ...full, steps: full.steps.filter((s) => s.path !== '.gitignore') };
      applyPlan(dir, p, snap, undefined);
      const mine = ownedBy(lock);
      const paths = gitInfo(dir).dirty.filter(mine);
      if (paths.length) {
        const r = commitPaths(dir, paths, `Remove harness ${lock.harness.name} ${lock.harness.version}`);
        if (r.code !== 0) throw Object.assign(new RunError(409, 'The harness is removed, but git commit failed. Commit it by hand.'), { output: (r.stderr || r.stdout).trim() });
      }
      const kept = p.steps.filter((s) => s.action === 'keep').length;
      return { ok: true, text: `Removed ${lock.harness.name} from ${basename(dir)}${kept ? `; ${plural(kept, 'file')} you edited stayed` : ''}.` };
    } finally {
      release();
    }
  }

  /** Commit or stash the uncommitted `paths` (strings git reports as uncommitted; all of them when none are sent). */
  function saveChanges(dir: string, g: GitInfo, action: 'commit' | 'stash', want: unknown): { ok: true; text: string } {
    if (want !== undefined && (!Array.isArray(want) || want.some((p) => typeof p !== 'string'))) throw new RunError(400, 'Send the paths as a list.');
    const asked = (want as string[] | undefined) ?? g.dirty;
    const paths = g.dirty.filter((p) => asked.includes(p));
    if (!paths.length) return { ok: true, text: 'Nothing left to commit.' };
    const release = runs.hold(dir);
    try {
      const names = listed(paths);
      if (action === 'commit') {
        const r = commitPaths(dir, paths, paths.length === 1 ? `Add ${paths[0]}` : `Commit ${paths.length} files before a run`);
        if (r.code !== 0) {
          const who = /user\.(name|email)|tell me who you are|identity/i.test(r.stderr + r.stdout);
          throw Object.assign(new RunError(409, who ? 'git does not know who you are. Set `git config user.name` and `user.email`, then try again.' : 'git commit failed.'), { output: (r.stderr || r.stdout).trim() });
        }
        return { ok: true, text: `Committed ${names} on ${g.branch ?? 'the branch'}.` };
      }
      const r = git(dir, ['stash', 'push', '--include-untracked', '-m', 'Set aside by FlowBench before a run', '--', ...paths]);
      if (r.code !== 0) throw Object.assign(new RunError(409, 'git stash failed.'), { output: (r.stderr || r.stdout).trim() });
      return { ok: true, text: `Set aside ${names}. \`git stash pop\` brings ${paths.length === 1 ? 'it' : 'them'} back.` };
    } finally {
      release();
    }
  }

  return { plan, launch, fixFolder };
}

export type Launcher = ReturnType<typeof createLauncher>;
