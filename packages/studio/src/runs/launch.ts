/**
 * "Run this workflow" (design-2 §1.3, ADR-0048): the browser sends the project's saved version;
 * the server compiles it itself (core + KIT, the call the CLI and the Compile page make), checks
 * the repository and asks the Gateway's preflight, which plans the harness on the run's own branch
 * and asks the engine whether it would admit the start. Nothing here writes the person's
 * repository: the engine starts the run from the branch's commit in its own clone and lays the
 * harness over the run's checkout only.
 *
 * `plan` answers the four stages (compile, agents ready, check, start). `launch` plans again, compares the token
 * (so what you confirmed is what starts), then starts, sending `launch` events. Every stage that
 * asks the person to do something names the one action that does it (`fix.act`, QA P5-4).
 */
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { Author, Republish, TRIALS, harnessName, republishReason, type EngineEvent, type InstallAnswer, type MachineReadiness, type PreflightAnswer, type ReadinessAsk } from '@flowbench/contracts';
import { fold, inFlight } from '@flowbench/engine';
import { planContinue, whyNotContinue } from '@flowbench/run-view';
import { COMPILER_VERSION, CONFIG_PATH, addMissingKeys, applySet, providersOf, runBindings, envValue, compile, runPlan, resolveTargets, runHarnesses, validate, pluginEnv } from '@flowbench/core';
import { KIT } from '@flowbench/kit';
import type { FileTree, Manifest, WorkflowFile } from '@flowbench/schema';
import { git, gitInfo } from './git.js';
import { NO_ENGINE, paramsFor, RunError } from './common.js';
import type { RunManager } from './manager.js';
import type { LaunchAct, LaunchPlan, LaunchStage, LaunchStep } from './types.js';
import type { UpdatePlan } from '@flowbench/schema';

export { COMPILER_VERSION };
export const PLAN_TTL_MS = 10 * 60_000;
export const STAGES: readonly LaunchStage[] = ['compile', 'agents', 'check', 'start'];
const SHOWN = 3;
const PROJECT = /^[A-Za-z0-9_.-]{1,64}$/;
const SLUG = /^[A-Za-z0-9_.-]{1,80}$/;
/** A repository setting the dress writes into a new config.env (the Compiler's `set` keys). */
const SET_KEY = /^[a-z][a-z0-9_-]{0,47}$/;

/** `POST /runs/launch/plan` body. A launch from a workflow file (the MCP `start_run`) has no
 *  project and no saved version: it plans, but only a published version starts. */
export interface LaunchBody {
  project?: string;
  workflow: string;
  version?: number;
  doc: WorkflowFile;
  folder: string;
  /** Continue this run (its id) on the version sent (docs/runs-update.md); folder and workflow are the run's. */
  continues?: string;
  /** Step keys the person chose to run again although they would carry (ADR-0059, CARRY3). */
  rerun?: string[];
  /**
   * Where a new run starts (ADR-0059 item 6): another local branch's head, or a past run's last
   * commit (its run branch's head as the repository's mirror holds it). The folder's checked-out
   * branch when absent. Not with `continues`, which always starts from the continued run's work.
   */
  from?: StartFrom;
  /** Run on the harness's version of the person's files that conflict with it; theirs stay as they are on their branch. */
  replace?: boolean;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const listed = (ps: string[]) => ps.slice(0, SHOWN).join(', ') + (ps.length > SHOWN ? `, and ${ps.length - SHOWN} more` : '');

/** Where a new run starts, when not the folder's checked-out branch (ADR-0059 item 6). */
export type StartFrom = { branch: string } | { run: string };

/** A branch name git takes, with no way out of refs/heads (`..`, a leading `-`, a space or control character). */
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!\/)(?!.*\/$)(?!.*\.lock$)[^~^:?*[\\]{1,250}$/;
const isBranch = (v: string): boolean => BRANCH.test(v) && [...v].every((ch) => ch.charCodeAt(0) > 0x20 && ch.charCodeAt(0) !== 0x7f);

/** Throws 400 unless `v` is nothing or one start point. */
function startFrom(v: unknown): StartFrom | undefined {
  if (v === undefined) return undefined;
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new RunError(400, 'Send where the run starts as {branch} or {run}.');
  const { branch, run, ...rest } = v as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || (branch === undefined) === (run === undefined)) throw new RunError(400, 'Send where the run starts as {branch} or {run}, one of them.');
  if (branch !== undefined) {
    if (typeof branch !== 'string' || !isBranch(branch)) throw new RunError(400, 'Send the branch the run starts from by its name.');
    return { branch };
  }
  if (typeof run !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(run)) throw new RunError(400, 'Send the run whose work the new run starts from by its id.');
  return { run };
}

/** Throws 400 unless `b` is a plan body. */
export function launchBody(b: Record<string, unknown>): LaunchBody {
  const { project, workflow, version, doc, folder } = b;
  if (project !== undefined && (typeof project !== 'string' || !PROJECT.test(project))) throw new RunError(400, 'Send the project id.');
  if (typeof workflow !== 'string' || !SLUG.test(workflow)) throw new RunError(400, 'Send the workflow id.');
  if (version !== undefined && (typeof version !== 'number' || !Number.isInteger(version) || version < 1)) throw new RunError(400, 'Send the saved version number.');
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new RunError(400, 'Send the saved version (doc).');
  if (typeof folder !== 'string' || !folder) throw new RunError(400, 'Pick a repository.');
  const { continues, rerun, replace, from } = b;
  if (continues !== undefined && (typeof continues !== 'string' || !continues)) throw new RunError(400, 'Send the run to continue.');
  if (rerun !== undefined && (!Array.isArray(rerun) || rerun.some((k) => typeof k !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(k)))) throw new RunError(400, 'Send the steps to run again as step keys.');
  const start = startFrom(from);
  // ADR-0059 amendment 1: a run from before the engine recorded its checkout's place continues from
  // a branch the person picks; it never starts from a third run's work
  if (start !== undefined && continues && !('branch' in start)) throw new RunError(400, 'A run that continues another starts from its work: send no other run to start from.');
  if (replace !== undefined && typeof replace !== 'boolean') throw new RunError(400, 'Send replace as true or false.');
  return {
    ...(project !== undefined ? { project } : {}),
    workflow,
    ...(version !== undefined ? { version } : {}),
    doc: doc as WorkflowFile,
    folder,
    ...(continues ? { continues } : {}),
    ...(rerun?.length ? { rerun: [...new Set(rerun as string[])].sort() } : {}),
    ...(start !== undefined ? { from: start } : {}),
    ...(replace === true ? { replace: true } : {}),
  };
}

interface Analysis {
  plan: LaunchPlan;
  body: LaunchBody;
  dir?: string;
  tree?: FileTree;
  manifest?: Manifest;
  /** The commit the run starts from: the branch's head, or the continued run's work. */
  base?: string;
  /** The branch `base` is the head of (run.env `base_branch`, fb.sh `base --branch`); none when the run starts from a commit. */
  baseRef?: string;
  /** config.env as the run's branch will hold it (the base's, or the one the dress makes). */
  cfg: string;
  /** Repo settings the person must give (config.env leaves them empty). */
  settings: string[];
  /** A launch that continues a run: what its start carries. */
  cont?: Continuing;
}

/** A repo setting's value as typed: one line, at most 1000 characters. */
const SETTING_VALUE = /^[^\r\n]{1,1000}$/;

/** The settings in `want` that `text` (a config.env) leaves empty. */
export function emptySettings(text: string | undefined, want: string[]): string[] {
  return want.filter((k) => !(envValue(text ?? '', k) ?? ''));
}

/** What a stage that failed asks the person to do, with the action that does it (QA P5-4). */
const fixOf = (text: string, act: LaunchAct): NonNullable<LaunchStep['fix']> => ({ text, act });

/**
 * The new engine's start (docs/cutover-spec.md §1): the run is started by the engine through the
 * Gateway, pinned to the published version, from `base` (the commit the plan checked). Answers
 * the run id. Without it no run can start, and the plan says so.
 */
export type EngineStart = (o: {
  dir: string;
  project: string;
  version: number;
  inputs: Record<string, string>;
  params: Record<string, string>;
  /** The capabilities the run's steps need, bound to the servers of the plugins the repo picked (engine/1 `Binding`). */
  bindings: Array<{ capability: string; servers: string[]; plugin?: string }>;
  /** The workflow the person ran (a root one). */
  workflow?: string;
  /** The commit the run starts from (the plan's); the folder's HEAD when absent. */
  base?: string;
  /** The branch `base` is the head of (run.env `base_branch`); none when the run starts from a commit (ADR-0059). */
  baseRef?: string;
  /** How the harness is laid on the run's branch (gateway/1.8 `StartRequest.dress`). */
  dress?: { set?: Record<string, string>; replace?: boolean };
  /** A run that continues another, carrying `carry` (done in `run`, its work at `commit`, merged by the engine). */
  continues?: { run: string; commit: string; carry: string[] };
  /** ADR-0048 amendment 5: the machine secret the person granted for pushes to the run's origin, by name. */
  push?: { secret: string };
  /** ADR-0069: run the version this many times from one start, as a set of trials (2..10); the answer is the first run's id. */
  trials?: number;
}) => Promise<string>;

/**
 * The Gateway's preflight (gateway/1.8 `POST /v1/runs/preflight`): what a start of the version
 * at `at` of the folder's repository would meet, with nothing written anywhere.
 */
export type EnginePreflight = (o: {
  dir: string;
  project: string;
  version: number;
  workflow?: string;
  at: string;
  bindings: Array<{ capability: string; servers: string[]; plugin?: string }>;
  dress?: { set?: Record<string, string>; replace?: boolean };
  /** ADR-0059 amendment 1: the run a continued start carries from, and what it carries. */
  continues?: { run: string; carry: string[] };
}) => Promise<PreflightAnswer>;

/**
 * Part 2b, Install harness (`POST /v1/installs`): a published version's installable
 * harness as one commit of the person's on its own branch, from `at` of the folder's repository,
 * made in the engine's clone and mirrored. Their working tree and other branches stay as they are.
 */
export type EngineInstall = (o: { dir: string; project: string; version: number; at: string; author?: { name: string; email: string }; wayOfWorking?: 'skill' }) => Promise<InstallAnswer>;

/**
 * What continuing a run reads through the Gateway (@flowbench/stack `engineRuns`): the run's whole
 * log and the folder of its repository here, a newer run that continues it already, and a
 * published version's document.
 */
export interface EngineReader {
  run(runId: string): Promise<{ events: EngineEvent[]; dir?: string; continuedAs?: string }>;
  version(project: string, version: number): Promise<unknown>;
  /** ADR-0046: the machine's readiness, the version's harnesses checked now. */
  readiness(ask: ReadinessAsk): Promise<MachineReadiness>;
}

/** The machine as the engine answered, why it could not, or nothing when there is no engine. */
type Machine = MachineReadiness | { error: string } | undefined;

/** What a version asks the machine about besides its harnesses: every plugin's secrets and local programs. */
function askFor(doc: WorkflowFile): ReadinessAsk {
  const plugins = doc.library.plugins ?? [];
  const programs = plugins.flatMap((p) => p.servers.flatMap((x) => (x.transport === 'stdio' && x.command !== undefined ? [x.command] : [])));
  let harnesses: string[] = [];
  try {
    harnesses = runHarnesses(doc, resolveTargets(doc).map((t) => t.id));
  } catch {
    // a version that does not compile names no harness; its errors come first
  }
  return { secrets: [...new Set(plugins.flatMap(pluginEnv))], programs: [...new Set(programs)], harnesses, fresh: false };
}

/** The machine's findings (M1–M6) in a list the plan shows. */
const said = (ds: ReadonlyArray<{ message: string }>): string => ds.map((d) => d.message).join('\n');

/** What a continue launch carries into the engine's start. */
interface Continuing {
  run: string;
  commit: string;
  carry: string[];
  inputs: Record<string, string>;
  params: Record<string, string>;
}

/** config.env at `commit` of the folder's repository, read without touching the checkout. */
function configAt(dir: string, commit: string): string | undefined {
  const r = git(dir, ['show', `${commit}:${CONFIG_PATH}`]);
  return r.code === 0 ? r.stdout : undefined;
}

/** Whether two paths name one folder (a link or another spelling of it too). */
function samePath(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

/** A local branch's head; a branch that is not there is a refusal that says so. */
function branchHead(dir: string, branch: string): { commit: string } | { why: string } {
  const r = git(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
  return r.code === 0 ? { commit: r.stdout.trim() } : { why: `${basename(dir)} has no branch ${branch}.` };
}

/**
 * ADR-0059 amendment 1: the branches a run from before the engine recorded its checkout's place may
 * continue from: its own branch, then every branch of the repository that holds its first commit
 * (the branches its commits reach), each once. [] when neither is there.
 */
function reachOf(dir: string, base: string | undefined, branch: string | undefined): string[] {
  if (branch === undefined || 'why' in branchHead(dir, branch)) return [];
  const out = [branch];
  const first = base === undefined ? undefined : git(dir, ['rev-list', '--reverse', `${base}..refs/heads/${branch}`]).stdout.split('\n')[0]?.trim();
  if (first) {
    const r = git(dir, ['for-each-ref', '--contains', first, '--format=%(refname:short)', 'refs/heads']);
    if (r.code === 0) for (const b of r.stdout.split('\n').map((x) => x.trim()).filter(Boolean)) if (!out.includes(b)) out.push(b);
  }
  return out;
}

/** The folder's own local branches a run may start from: every one but the platform's (flowbench/), which past runs stand for. */
function localBranches(dir: string): string[] {
  const r = git(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
  return r.code === 0 ? r.stdout.split('\n').map((b) => b.trim()).filter((b) => b !== '' && !b.startsWith('flowbench/')).sort() : [];
}

export function createLauncher(runs: RunManager, o: { now?: () => number; start?: EngineStart; preflight?: EnginePreflight; engine?: EngineReader; install?: EngineInstall } = {}) {
  const now = o.now ?? Date.now;
  const plans = new Map<string, { body: LaunchBody; at: number }>();
  const prune = () => {
    for (const [k, v] of plans) if (now() - v.at > PLAN_TTL_MS) plans.delete(k);
  };

  /**
   * A past run's last commit (ADR-0059 amendment 1): where its checkout stood when it last recorded
   * it (a step's end, its end), never its run branch's head, which a workflow that moved to a branch
   * of its own left behind. The run must be of this repository; one from before the engine recorded
   * it is a refusal saying to pick its branch instead, never a guess.
   */
  async function runHead(runId: string, dir: string): Promise<{ commit: string; branch?: string } | { why: string }> {
    if (!o.engine) return { why: NO_ENGINE };
    let facts: Awaited<ReturnType<EngineReader['run']>>;
    try {
      facts = await o.engine.run(runId);
    } catch (e) {
      return { why: `Run ${runId} could not be read: ${(e as Error).message}` };
    }
    const state = fold(facts.events);
    if (facts.dir === undefined || !samePath(facts.dir, dir)) return { why: `Run ${runId} is of another repository, so ${basename(dir)} cannot start from its work.` };
    const head = state.head;
    if (head === undefined) return { why: `Run ${runId} is from before FlowBench recorded where a run's work stands, so its last commit is not known. Start from its branch${state.place?.branch !== undefined ? ` (${state.place.branch})` : ''} or another branch instead.` };
    return { commit: head.commit, ...(head.branch !== undefined ? { branch: head.branch } : {}) };
  }

  /**
   * The plan of `body`, the run starting from `start` (a continued run's last commit, with what it
   * carries: the engine checks the carried steps' files) or where the person picked.
   */
  async function analyse(body: LaunchBody, machine: Machine, start?: { commit: string; branch?: string; continues?: { run: string; carry: string[] } }): Promise<Analysis> {
    const base = start?.commit;
    const doc = body.doc;
    const steps: LaunchStep[] = STAGES.map((stage) => ({ stage, state: 'todo', text: '' }));
    const at = (s: LaunchStage) => steps[STAGES.indexOf(s)]!;
    const fail = (s: LaunchStage, text: string, fix?: LaunchStep['fix'], extra: Partial<LaunchStep> = {}) => Object.assign(at(s), { state: 'failed', text, ...(fix ? { fix } : {}), ...extra });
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
      files: [],
      steps,
      ok: false,
    };
    const out: Analysis = { plan, body, cfg: '', settings: [] };
    let pre: PreflightAnswer | undefined;
    const finish = (): Analysis => {
      plan.ok = !steps.some((s) => s.state === 'failed');
      plan.token = createHash('sha256')
        .update(JSON.stringify([plan.harness.hash, out.dir ?? body.folder, out.base ?? '', out.baseRef ?? '', body.from ?? null, body.replace ?? false, out.settings, pre ?? null, plan.ok]))
        .digest('hex');
      return out;
    };

    /* 1 · Compile */
    const errors = validate(doc).filter((d) => d.level === 'error');
    const fixVersion = fixOf('Fix them in the editor and save a version.', 'workflow');
    if (errors.length) {
      fail('compile', `${v} has errors`, fixVersion, { output: errors.map((e) => e.message).join('\n') });
      return finish();
    }
    const targets: string[] = resolveTargets(doc).map((t) => t.id);
    const res = compile(doc, { kit: KIT, compilerVersion: COMPILER_VERSION, targets, servers: 'engine' });
    if (!res.ok || !res.tree || !res.manifest) {
      fail('compile', `${v} has errors`, fixVersion, { output: res.diagnostics.filter((d) => d.level === 'error').map((e) => e.message).join('\n') });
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
      fail('compile', wf ? 'The workflow has no Trigger with a command.' : `${v} has no workflow "${body.workflow}".`, fixOf('Add a Trigger with a command in the editor and save a version.', 'workflow'));
      return finish();
    }
    plan.workflowName = wf.name;
    plan.command = entry.command;
    const trig = wf.steps.find((s) => s.id === entry.trigger);
    plan.inputs = (trig?.outputs ?? []).map((p) => ({ port: p.port, ...(p.artifact ? { artifact: p.artifact } : {}), path: p.path ?? '', label: p.artifact ?? p.port }));
    Object.assign(at('compile'), { state: 'done', text: `${v} compiles (#${tree.hash.slice(0, 8)})` });

    /* 2 · Agents ready (ADR-0046): the version against the machine, by the compiler's own rules
       (M1–M3: each harness has its agent and is signed in); the engine refuses a start for exactly these */
    if (machine === undefined) Object.assign(at('agents'), { state: 'skip', text: 'No engine to ask' });
    else if ('error' in machine) {
      fail('agents', `FlowBench could not check the machine it runs on: ${machine.error}`, fixOf('Check that FlowBench is running.', 'look'));
      return finish();
    } else {
      const onMachine = validate(doc, { targets, machine: { readiness: machine } }).filter((d) => d.rule.startsWith('M'));
      const stops = onMachine.filter((d) => d.level === 'error');
      if (stops.length > 0) {
        fail('agents', `${v}'s agents cannot run on this machine yet`, fixOf('Set it up in Settings › Runs.', 'settings'), { output: said(stops) });
        return finish();
      }
      const used = runHarnesses(doc, targets);
      const who = used.map(harnessName);
      // a key the agent was signed in with is only known to be set: proving it costs a model call, which
      // the platform never spends, so it is checked when a step first runs (AC21; install row 1)
      const keyed = used.flatMap((h) => {
        const vars = machine.harnesses.find((x) => x.harness === h)?.signedInWith ?? [];
        return vars.length > 0 ? [`${harnessName(h)} has a key set (${vars.join(' and ')}); it's checked when a step first runs.`] : [];
      });
      const notes = [...keyed, ...onMachine.map((d) => d.message)];
      Object.assign(at('agents'), {
        state: 'done',
        text: who.length === 0 ? 'No agent steps' : `${listed(who)} ${who.length === 1 ? 'is' : 'are'} set up${notes.length > 0 ? '' : ' and signed in'}`,
        ...(notes.length > 0 ? { note: notes.join('\n') } : {}),
      });
    }

    /* 3 · Check: read only; the run starts from a commit, so the checkout's own state never stops it */
    const dir = runs.known(body.folder);
    if (!dir) {
      fail('check', 'That folder is not open to FlowBench.', fixOf('Pick a repository from the list.', 'look'));
      return finish();
    }
    out.dir = dir;
    plan.folder = dir;
    plan.folderName = basename(dir);
    const g = gitInfo(dir);
    if (g.branch) plan.branch = g.branch;
    if (!g.repo) {
      // ADR-0048 item 4: the app does not make it one; the run needs a repository with a commit
      fail('check', `${plan.folderName} is not a git repository`, fixOf('Make it a git repository yourself (git init in that folder), or add it from Repositories, then look again.', 'look'));
      return finish();
    }
    // ADR-0059 item 6: where the run starts, as the person picked it; the checked-out branch when they did not
    if (base === undefined) plan.branches = localBranches(dir);
    let commit = base;
    let from = base === undefined ? (body.from === undefined ? 'here' : 'branch' in body.from ? `${body.from.branch} at ` : '') : '';
    if (base === undefined && body.from !== undefined) {
      const at: { commit: string; branch?: string } | { why: string } = 'branch' in body.from ? branchHead(dir, body.from.branch) : await runHead(body.from.run, dir);
      if ('why' in at) {
        // never another start point in its place: the person picked this one
        fail('check', at.why, fixOf('Pick another place to start from.', 'look'));
        return finish();
      }
      commit = at.commit;
      if ('branch' in body.from) out.baseRef = body.from.branch;
      else from = `run ${body.from.run}'s work at `;
      plan.from = body.from;
      const named = 'branch' in body.from ? body.from.branch : at.branch;
      plan.startsFrom = { commit: at.commit, ...(named !== undefined ? { branch: named } : {}) };
    } else if (base === undefined) {
      commit = g.head;
      if (g.branch !== undefined) out.baseRef = g.branch;
      if (g.head !== undefined) plan.startsFrom = { commit: g.head, ...(g.branch !== undefined ? { branch: g.branch } : {}) };
    } else if (start !== undefined) plan.startsFrom = { commit: start.commit, ...(start.branch !== undefined ? { branch: start.branch } : {}) };
    if (commit === undefined) {
      fail('check', `${plan.folderName} has no commit yet, and a run starts from one`, fixOf('Commit something there.', 'look'));
      return finish();
    }
    out.base = commit;
    plan.base = commit;
    // repository settings, as the run's branch will hold them: the base's config.env, or the
    // one the dress makes from the harness (with the version's own values); the empty ones are asked
    const set = Object.fromEntries((doc.params ?? []).filter((p) => p.scope === 'target' && p.value !== undefined && p.value !== '').map((p) => [p.name, String(p.value)]));
    const made = tree.files.find((f) => f.path === 'payload/config.env')?.content;
    const atBase = configAt(dir, commit);
    // the dress adds the keys a config.env lacks, with the version's values (core `addMissingKeys`)
    out.cfg = atBase === undefined ? applySet(made ?? '', set) : (addMissingKeys(atBase, made ?? '', set)?.content ?? atBase);
    out.settings = emptySettings(out.cfg, paramsFor(m.params, body.workflow).filter((p) => !p.optional).map((p) => p.name));
    if (out.settings.length) {
      plan.settings = out.settings.map((k) => {
        const need = m.params.find((p) => p.name === k && p.need);
        if (need?.need) {
          // a step's need: pick the plugin; only the person's own earlier pick is preselected (P17-1, below)
          const choices = providersOf(doc, need.need).filter((p) => !need.choices || need.choices.includes(p.name));
          return { name: k, need: need.need, choices: choices.map((p) => ({ name: p.name, description: p.description })) };
        }
        const d = doc.params?.find((p) => p.name === k)?.description;
        return { name: k, ...(d ? { description: d } : {}) };
      });
    }
    const notes: string[] = [];
    if (g.dirty.length && from === 'here') notes.push(`${listed(g.dirty)} ${g.dirty.length === 1 ? "isn't" : "aren't"} committed, so this run won't see ${g.dirty.length === 1 ? 'it' : 'them'}.`);

    // the Gateway's preflight: the version, the engine's admission on this repository with the
    // repository's picks, and the harness planned on the run's branch (ADR-0048)
    if (!o.start || !o.preflight) {
      fail('start', NO_ENGINE);
      return finish();
    }
    if (!body.project || body.version === undefined) {
      fail('start', 'Only a published version of a project can run.', fixOf('Save a version in the editor.', 'workflow'));
      return finish();
    }
    const project = body.project;
    const version = body.version;
    const preflight = o.preflight;
    const ask = (bindings: ReturnType<typeof runBindings>['bindings']) => preflight({ dir, project, version, workflow: body.workflow, at: commit, bindings, ...dressOf(set, body.replace), ...(start?.continues !== undefined ? { continues: start.continues } : {}) });
    try {
      pre = await ask(runBindings(doc, (k) => envValue(out.cfg, k)).bindings);
      // P17-1: the plugin the person picked for each need, and the value they gave each setting, at
      // this project's last start here are offered again (the asked setting's hint), and the check
      // runs with them, so what the run's agents will hold is listed for the run about to start.
      // Nothing else is preselected: a guess from the repository is never a pick
      const kept = keptPicks(pre.picks, pre.values, plan.settings);
      if (kept.size > 0) {
        plan.settings = (plan.settings ?? []).map((x) => (kept.has(x.name) ? { ...x, hint: kept.get(x.name) ?? '' } : x));
        pre = await ask(runBindings(doc, (k) => envValue(out.cfg, k) || kept.get(k)).bindings);
      }
    } catch (e) {
      // ADR-0058, P7-2: a version the Registry says cannot run as it is kept stops here, with the way on its reason names
      const stop = republishStop(e, body.version);
      if (stop !== undefined) fail('check', stop.text, stop.fix, stop.output !== undefined ? { output: stop.output } : {});
      else fail('check', `FlowBench could not check ${plan.folderName}: ${(e as Error).message}`, fixOf('Check that FlowBench is running.', 'look'));
      return finish();
    }
    const d = pre.dress;
    // ADR-0047 amendment 1: what the run's agents will act as, listed before the person starts it
    if (pre.credentials !== undefined && pre.credentials.length > 0) plan.credentials = pre.credentials;
    if (pre.repository !== undefined) plan.repository = pre.repository;
    // ADR-0048 amendment 5: where the run can push, and what the person can grant for it
    if (pre.push !== undefined) plan.push = pre.push;
    if (d !== undefined) {
      plan.files = d.files;
      if (d.replaced !== undefined) plan.replaced = d.replaced;
    }
    if (body.replace) plan.replace = true;
    // a gap with the run's agents shows where it belongs, not where it was read: the preflight named
    // one Agents ready did not (the machine changed between the reads), so Agents ready turns failed
    // with it, the newer read winning, and Check stops there; the rest stay on Check
    let problems = pre.problems;
    if (problems.length > 0 && at('agents').state === 'done') {
      const now = await machineOf(doc, true);
      const gaps = now === undefined || 'error' in now ? [] : validate(doc, { targets, machine: { readiness: now } }).filter((x) => x.rule.startsWith('M') && x.level === 'error').map((x) => x.message);
      const moved = problems.filter((p) => gaps.includes(p));
      if (moved.length > 0) {
        Object.assign(at('agents'), { state: 'failed', text: `${v}'s agents cannot run on this machine yet`, fix: fixOf('Set it up in Settings › Runs.', 'settings'), output: moved.join('\n') });
        delete at('agents').note;
        problems = problems.filter((p) => !moved.includes(p));
        if (problems.length === 0) Object.assign(at('check'), { state: 'skip', text: 'Stopped at Agents ready' });
      }
    }
    if (at('check').state === 'skip') {
      // stopped at Agents ready: nothing more to say here
    } else if (problems.length > 0) fail('check', problems.length === 1 ? problems[0]! : `${plural(problems.length, 'thing')} stop this run here`, fixOf('Set it up in Settings › Runs.', 'settings'), { output: problems.join('\n') });
    else if (d !== undefined && d.conflicts.length > 0) {
      const ps = d.conflicts.map((c) => c.path);
      // the harness's version can stand in for the person's files on the run's branch; theirs stay as they are
      fail('check', `${plural(ps.length, 'file')} of ${plan.folderName} ${ps.length === 1 ? 'conflicts' : 'conflict'} with the workflow's`, body.replace ? fixOf('Fix them in the repository.', 'look') : fixOf(`The run can use the workflow's ${listed(ps)} instead; yours ${ps.length === 1 ? 'stays' : 'stay'} as ${ps.length === 1 ? 'it is' : 'they are'} on ${g.branch ?? 'your branch'}.`, 'replace'), {
        output: d.conflicts.map((c) => `${c.path}: ${c.reason}`).join('\n'),
      });
    } else if (d !== undefined && d.blockers.length > 0) fail('check', d.blockers[0]!, fixOf('Fix it in the repository.', 'look'), { output: d.blockers.join('\n') });
    else if (!pre.ok) fail('check', `${plan.folderName} cannot run this version now`, fixOf('Check that FlowBench is running.', 'look'));
    else {
      if (d?.replaced !== undefined) notes.push(`The run's branch uses ${name} instead of ${d.replaced.name} ${d.replaced.version}.`);
      if (body.replace && d !== undefined) notes.push("The run uses the workflow's version of the files that conflicted; yours stay on your branch.");
      Object.assign(at('check'), {
        state: 'done',
        text: base !== undefined ? `${plan.folderName} · the run's work at ${commit.slice(0, 8)}` : `${plan.folderName} · ${from === 'here' ? (g.branch ? `${g.branch} at ` : '') : from}${commit.slice(0, 8)}`,
      });
    }
    if (notes.length) at('check').note = notes.join(' ');
    if (at('check').state === 'failed') return finish();

    /* 4 · Start */
    const lays = plan.files.length ? ` · the harness laid on its branch (${plural(plan.files.length, 'file')})` : '';
    Object.assign(at('start'), { text: `Starts ${plan.command} on a new branch${lays}`, ...(plan.files.length ? { output: plan.files.map((f) => `${f.action} ${f.path}`).join('\n') } : {}) });
    return finish();
  }

  /**
   * The machine's readiness (ADR-0046), asked of the engine through the Gateway each time, the
   * version's harnesses checked now. No engine: no check here, the start stage refuses.
   */
  async function machineOf(doc: WorkflowFile, fresh = false): Promise<Machine> {
    if (!o.engine) return undefined;
    try {
      return await o.engine.readiness({ ...askFor(doc), fresh });
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** The plan as asked: the token also names the project and version, so two asks of one repo never share it. */
  async function analyseAll(body: LaunchBody): Promise<Analysis> {
    const machine = await machineOf(body.doc);
    const a = body.continues !== undefined ? await analyseContinue(body, body.continues, machine) : await analyse(body, machine);
    a.plan.token = createHash('sha256').update(JSON.stringify([a.plan.token, body.project ?? '', body.version ?? 0])).digest('hex');
    return a;
  }

  /**
   * A launch that continues a run on the version sent (docs/runs-update.md): the run's repository
   * and workflow, the launch stages as for Run, and what carries over (@flowbench/run-view
   * `planContinue`: the old version's harness compiled here from the Registry's document, the
   * old run's instances folded from its log). The token also covers the carry and the old
   * branch's head, so what was confirmed is what is carried.
   */
  async function analyseContinue(body: LaunchBody, runId: string, machine: Machine): Promise<Analysis> {
    const u: UpdatePlan = { from: { rid: runId, runId }, rows: [], carried: 0, dirty: 0 };
    const refuse = (a: Analysis, why: string): Analysis => {
      if (u.blocked === undefined) {
        u.blocked = why;
        const act = continueAct(why);
        if (act !== undefined) u.act = act;
      }
      a.plan.update = u;
      a.plan.ok = false;
      const start = a.plan.steps[STAGES.indexOf('start')]!;
      if (start.state !== 'failed') Object.assign(start, { state: 'failed', text: u.blocked });
      a.plan.token = createHash('sha256').update(JSON.stringify([a.plan.token, u, body.rerun ?? []])).digest('hex');
      return a;
    };
    if (!o.engine) return refuse(await analyse(body, machine), NO_ENGINE);
    let facts: Awaited<ReturnType<EngineReader['run']>>;
    try {
      facts = await o.engine.run(runId);
    } catch (e) {
      return refuse(await analyse(body, machine), `The run could not be read: ${(e as Error).message}`);
    }
    const state = fold(facts.events);
    if (state.version !== undefined) u.from.version = state.version;
    if (!facts.dir) return refuse(await analyse(body, machine), `This server does not know the run's repository ${state.place?.repo ?? ''}. Add it to FLOWBENCH_ENGINE_REPOS, then look again.`);
    const b: LaunchBody = { ...body, folder: facts.dir, workflow: state.workflow };
    const dir = facts.dir;
    // ADR-0059: any run that is not running continues, whether it stopped or ended
    const why = whyNotContinue({ working: !state.stopped && inFlight(state).length > 0, continuedAs: facts.continuedAs, version: state.version, branch: state.place?.branch }, body.version ?? 0);
    // ADR-0059 amendment 1: both versions compiled here, by one compiler, so a step compares by what
    // its version defines; the old run's own plan came from the compiler of its day, and a change of
    // the compiler alone (a brief's loop text, QA P17-5) is no change of the step
    const sideOf = (doc: WorkflowFile): { tree: FileTree; plan: typeof state.plan } | undefined => {
      const targets = resolveTargets(doc).map((t) => t.id);
      const r = compile(doc, { kit: KIT, compilerVersion: COMPILER_VERSION, targets, servers: 'engine' });
      const p = runPlan(doc, { targets });
      return r.ok && r.tree !== undefined && p.ok ? { tree: r.tree, plan: p.plan as unknown as typeof state.plan } : undefined;
    };
    let oldSide: ReturnType<typeof sideOf>;
    try {
      const doc = state.version === undefined ? undefined : ((await o.engine.version(state.project, state.version)) as WorkflowFile);
      oldSide = doc === undefined ? undefined : sideOf(doc);
    } catch {
      oldSide = undefined;
    }
    let nextSide: ReturnType<typeof sideOf>;
    try {
      nextSide = sideOf(b.doc);
    } catch {
      nextSide = undefined;
    }
    const carry = oldSide !== undefined && nextSide !== undefined ? planContinue({ old: { plan: oldSide.plan, harness: oldSide.tree.files }, next: { plan: nextSide.plan, harness: nextSide.tree.files }, root: state.workflow, insts: state.insts.values(), ...(body.rerun ? { rerun: body.rerun } : {}) }) : undefined;
    // ADR-0059 amendment 1: the new run starts where the old run's checkout last stood, as the engine
    // recorded it; a run from before that record has no default: the person picks among its own
    // branch and the branches its commits reach
    let pick: string[] | undefined;
    const startAt = ((): { commit: string; branch?: string } | string => {
      const head = state.head;
      if (head !== undefined) return b.from !== undefined ? `This run recorded where its work stands (${head.branch ?? 'no branch'} @ ${head.commit.slice(0, 7)}), so it continues from there; send no other place to start from.` : head;
      pick = reachOf(dir, state.place?.base, state.place?.branch);
      if (!pick.length) return `This run is from before FlowBench recorded where a run's work stands, and neither its branch nor a branch with its commits is in ${basename(dir)}, so there is nothing of it to start from. Restart it from scratch instead.`;
      if (b.from === undefined || !('branch' in b.from)) return `This run is from before FlowBench recorded where a run's work stands. Pick where the new run starts under Start from: ${pick.join(', ')}.`;
      const picked = b.from.branch;
      if (!pick.includes(picked)) return `${picked} holds none of this run's work. Pick one of ${pick.join(', ')}.`;
      const at = branchHead(dir, picked);
      return 'why' in at ? at.why : { commit: at.commit, branch: picked };
    })();
    const carrying = carry !== undefined && carry.carry.length > 0 ? { run: runId, carry: carry.carry } : undefined;
    const { from: _from, ...plain } = b;
    const a = typeof startAt === 'string' ? await analyse(plain, machine) : await analyse(b, machine, { ...startAt, ...(carrying !== undefined ? { continues: carrying } : {}) });
    a.body = b;
    // nothing starts from the checkout the plan looked at in place of a start the run cannot name
    if (typeof startAt === 'string') delete a.plan.startsFrom;
    if (why) return refuse(a, why);
    if (!a.tree || !a.dir) return refuse(a, a.plan.steps.find((s) => s.state === 'failed')?.text ?? 'The new version cannot be compared.');
    if (!oldSide) return refuse(a, `v${String(state.version ?? '?')} of the run cannot be compiled here, so the versions cannot be compared. Restart it from scratch instead.`);
    if (carry === undefined) return refuse(a, 'The new version has no run plan.');
    u.rows = carry.rows;
    u.carried = carry.carried;
    if (carry.startsAt !== undefined) u.startsAt = carry.startsAt;
    if (carry.blocked !== undefined) return refuse(a, carry.blocked);
    const branch = state.place?.branch;
    if (branch !== undefined) u.branch = branch;
    if (!carrying) return refuse(a, 'Nothing of the run has finished, so nothing carries over. Restart it from scratch instead.');
    // the person picks where a run from before the recorded place starts, and may change the pick
    if (pick?.length) u.pick = pick;
    if (typeof startAt === 'string') return refuse(a, startAt);
    a.cont = { run: runId, commit: startAt.commit, carry: carrying.carry, inputs: { ...state.inputs }, params: { ...state.params } };
    a.plan.update = u;
    const start = a.plan.steps[STAGES.indexOf('start')]!;
    if (start.state !== 'failed') start.text = `Continues ${runId} on a new branch, with its work`;
    a.plan.token = createHash('sha256').update(JSON.stringify([a.plan.token, u, body.rerun ?? [], startAt, carrying.carry])).digest('hex');
    return a;
  }

  /** Dry run: writes nothing; the plan is kept for PLAN_TTL_MS under its token. */
  async function plan(b: Record<string, unknown>): Promise<LaunchPlan> {
    prune();
    const body = launchBody(b);
    const a = await analyseAll(body);
    plans.set(a.plan.token, { body: a.body, at: now() });
    return a.plan;
  }

  async function launch(b: Record<string, unknown>): Promise<{ ok: true; rid: string } | { ok: false; error: string; steps: LaunchStep[] }> {
    prune();
    const token = typeof b.token === 'string' ? b.token : '';
    const kept = plans.get(token);
    if (!kept) throw new RunError(409, 'The plan is too old.');
    const a = await analyseAll(kept.body);
    if (a.plan.token !== token) {
      plans.set(a.plan.token, { body: kept.body, at: now() });
      throw Object.assign(new RunError(409, 'The repository changed since you looked. This is the plan now.'), { plan: a.plan });
    }
    const steps = a.plan.steps.map((s) => ({ ...s }));
    const failed = (text: string) => ({ ok: false as const, error: text, steps });
    if (!a.plan.ok) return failed(steps.find((s) => s.state === 'failed')!.text);
    const command = !a.cont && typeof b.command === 'string' && b.command ? b.command : a.plan.command;
    const entry = a.manifest!.entries.find((e) => e.workflow === kept.body.workflow && (e.command === command || e.command === `/${command.replace(/^\//, '')}`));
    if (!entry) throw new RunError(400, `This workflow has no command ${command}.`);
    // a continued run keeps the old run's input
    const inputs: Record<string, unknown> = a.cont ? a.cont.inputs : b.inputs && typeof b.inputs === 'object' && !Array.isArray(b.inputs) ? (b.inputs as Record<string, unknown>) : {};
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
    const stop = (stage: LaunchStage, text: string, fix?: LaunchStep['fix']) => {
      set(stage, { state: 'failed', text, ...(fix ? { fix } : {}) });
      return failed(text);
    };
    set('compile', {});
    set('agents', {});
    set('check', {});
    set('start', { state: 'running' });
    // the plan proved these: an engine, a project and its published version
    const start = o.start;
    const project = kept.body.project;
    const version = kept.body.version;
    if (!start || project === undefined || version === undefined) return stop('start', NO_ENGINE);
    // a continue carries the old run's work: the engine merges it onto the new run's branch (ADR-0048)
    const continues = a.cont ? { run: a.cont.run, commit: a.cont.commit, carry: a.cont.carry } : undefined;
    // every need the version's steps have, bound to the plugin the repo picks (use_<need> in config.env, or asked now)
    const cfg = applySet(a.cfg, settings);
    const picks = runBindings(kept.body.doc, (k) => envValue(cfg, k));
    // every repository setting the workflow uses: a step's brief names them as {param:<name>} for the engine to fill
    const fromCfg: Record<string, string> = {};
    for (const p of paramsFor(a.manifest!.params, kept.body.workflow)) {
      const v = envValue(cfg, p.name);
      if (v) fromCfg[p.name] = v;
    }
    const missed = picks.missing[0];
    if (missed) return stop('start', `A step needs a ${missed.capability}, and ${a.plan.folderName} picks none.`, fixOf(`Pick ${missed.choices.length ? missed.choices.join(' or ') : 'a Library plugin that provides it'} as its ${missed.key}.`, 'look'));
    const wrongPick = picks.wrong[0];
    if (wrongPick) return stop('start', `${wrongPick.key}=${wrongPick.value} names no Library plugin with a server that provides a ${wrongPick.need}.`, fixOf(`Pick ${wrongPick.choices.length ? wrongPick.choices.join(' or ') : 'a Library plugin that provides it'} instead.`, 'look'));
    // ADR-0048 amendment 5: a push credential only as the person picked it, from what the check offered
    const grant = b.push === undefined || b.push === null || b.push === '' ? undefined : b.push;
    if (grant !== undefined && (typeof grant !== 'string' || a.plan.push?.host === undefined || !a.plan.push.secrets.some((x) => x.name === grant))) throw new RunError(400, a.plan.push?.host === undefined ? 'This repository takes no push credential. Start without one.' : `Pick the push credential from ${a.plan.push.secrets.map((x) => x.name).join(', ') || 'the secrets in Settings › Runs'}.`);
    // ADR-0069: a set of trials, as the person asked for it; never a continued run
    const trials = b.trials === undefined || b.trials === null || b.trials === 1 ? undefined : b.trials;
    if (trials !== undefined && (typeof trials !== 'number' || !Number.isInteger(trials) || trials < TRIALS.min || trials > TRIALS.max)) throw new RunError(400, `Run it once, or ${String(TRIALS.min)} to ${String(TRIALS.max)} times as a set of trials.`);
    if (trials !== undefined && a.cont) throw new RunError(400, 'A run that continues another runs once. Start it without trials.');
    const versionSet = Object.fromEntries((kept.body.doc.params ?? []).filter((p) => p.scope === 'target' && p.value !== undefined && p.value !== '').map((p) => [p.name, String(p.value)]));
    let rid: string;
    try {
      rid = await start({
        dir,
        project,
        version,
        inputs: Object.fromEntries(Object.entries(inputs).filter((e): e is [string, string] => typeof e[1] === 'string')),
        params: { ...(a.cont?.params ?? {}), ...fromCfg, ...settings },
        bindings: picks.bindings,
        workflow: kept.body.workflow,
        base: a.base!,
        ...(a.baseRef !== undefined ? { baseRef: a.baseRef } : {}),
        ...dressOf({ ...versionSet, ...settings }, kept.body.replace),
        ...(continues ? { continues } : {}),
        ...(grant !== undefined ? { push: { secret: grant } } : {}),
        ...(trials !== undefined ? { trials } : {}),
      });
    } catch (e) {
      return stop('start', (e as Error).message);
    }
    set('start', { state: 'done', text: a.cont ? `Run ${rid.slice(4, 10)} continues ${a.cont.run}` : trials !== undefined ? `${String(trials)} trials started, the first is run ${rid.slice(4, 10)}` : `Run ${rid.slice(4, 10)} started` });
    plans.delete(token);
    runs.recents?.addRecent(project, dir);
    return { ok: true, rid };
  }

  /**
   * Part 2b: install a published version's harness on its own branch of a folder's repository,
   * starting from the commit the folder is on. Nothing in the folder changes.
   */
  async function install(b: Record<string, unknown>): Promise<InstallAnswer> {
    const { project, version, folder, author, wayOfWorking } = b;
    if (typeof project !== 'string' || !PROJECT.test(project)) throw new RunError(400, 'Send the project id.');
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw new RunError(400, 'Send the saved version number.');
    if (typeof folder !== 'string') throw new RunError(400, 'Send the folder.');
    if (wayOfWorking !== undefined && wayOfWorking !== 'skill') throw new RunError(400, 'The way of working is "skill" or left out.');
    const who = author === undefined ? undefined : Author.safeParse(author);
    if (who !== undefined && !who.success) throw new RunError(400, 'Give a name and an email address for the commit.');
    if (!o.install) throw new RunError(503, NO_ENGINE);
    const dir = runs.known(folder);
    if (!dir) throw new RunError(404, 'That folder is not open to FlowBench. Pick a repository from the list.');
    const g = gitInfo(dir);
    if (!g.repo) throw new RunError(409, `${basename(dir)} is not a git repository. Make it one yourself (git init there), then install again.`);
    if (g.head === undefined) throw new RunError(409, `${basename(dir)} has no commit yet, and the harness is installed on top of one. Commit something there.`);
    return o.install({ dir, project, version, at: g.head, ...(who?.success === true ? { author: who.data } : {}), ...(wayOfWorking === 'skill' ? { wayOfWorking } : {}) });
  }

  return { plan, launch, install };
}

/** The action a refusal to continue asks for, as its words say it (QA P5-4: the dialog draws it as a button). */
function continueAct(why: string): UpdatePlan['act'] {
  if (/Restart it from scratch/.test(why)) return 'restart';
  if (/Stop it first/.test(why)) return 'stop';
  if (/look again/i.test(why)) return 'look';
  return undefined;
}

/**
 * (P17-1) What was kept that answers an asked setting, by setting name: for a need (`use_<need>`)
 * the kept pick, only when it is still one of that need's choices (a plugin since taken out of the
 * Library is not offered); for any other setting its kept value. A need's setting never takes a
 * kept value: only a pick answers it.
 */
export function keptPicks(picks: readonly { capability: string; plugin: string }[] | undefined, values: readonly { name: string; value: string }[] | undefined, settings: LaunchPlan['settings']): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of picks ?? []) {
    const asked = settings?.find((x) => x.need === p.capability);
    if (asked?.choices?.some((c) => c.name === p.plugin)) out.set(asked.name, p.plugin);
  }
  for (const v of values ?? []) {
    const asked = settings?.find((x) => x.name === v.name);
    if (asked !== undefined && asked.need === undefined) out.set(asked.name, v.value);
  }
  return out;
}

/** A start's `dress`: the settings the dress may write into a config.env it makes (the Compiler's `set` keys) and the replace choice; nothing when neither. */
function dressOf(values: Record<string, string>, replace: boolean | undefined): { dress?: { set?: Record<string, string>; replace?: boolean } } {
  const set = Object.fromEntries(Object.entries(values).filter(([k]) => SET_KEY.test(k)));
  const dress = { ...(Object.keys(set).length ? { set } : {}), ...(replace ? { replace: true } : {}) };
  return Object.keys(dress).length ? { dress } : {};
}

export type Launcher = ReturnType<typeof createLauncher>;

/**
 * ADR-0058, P7-2: the Check stop for a version the Registry refuses to plan because it cannot run
 * as it is kept, read from the refusal's details (`{republish, problems}`), never from its words.
 * `plan-unreadable`: its workflow compiles today, so it is published again as the next version;
 * `does-not-compile`: it is opened as a draft and fixed. Any other failure: undefined.
 */
export function republishStop(e: unknown, version: number): { text: string; fix: NonNullable<LaunchStep['fix']>; output?: string } | undefined {
  const details = (e as { service?: { details?: Record<string, unknown> } } | null)?.service?.details;
  if (details?.['republish'] === undefined) return undefined;
  const r = Republish.safeParse(details['republish']);
  // a reason this FlowBench does not know (must-understand): said so, never read as one it does
  if (!r.success) return { text: r.error.issues[0]?.message ?? 'A version cannot run for a reason this FlowBench does not know: update FlowBench.', fix: fixOf('Update FlowBench, then look again.', 'look') };
  const problems = Array.isArray(details?.['problems']) ? (details['problems'] as unknown[]).flatMap((p) => (typeof p === 'object' && p !== null && typeof (p as { message?: unknown }).message === 'string' ? [(p as { message: string }).message] : [])) : [];
  const output = problems.length > 0 ? problems.join('\n') : undefined;
  const v = `v${String(version)}`;
  if (republishReason(r.data) === 'plan-unreadable')
    return { text: `${v} keeps a run plan in a format this FlowBench cannot read`, fix: fixOf(`Its workflow compiles today: publishing it again as the next version keeps the workflow and builds it with today's compiler.`, 'republish'), ...(output !== undefined ? { output } : {}) };
  return { text: `${v} cannot run as it is kept, and today's compiler cannot build it${problems[0] !== undefined ? `: ${problems[0]}` : ''}`, fix: fixOf('Open it as a draft, change what the problem names, and save a version.', 'draft'), ...(output !== undefined ? { output } : {}) };
}
