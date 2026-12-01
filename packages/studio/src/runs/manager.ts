/**
 * Runs from the app (design §3.5): the studio server runs a dressed folder's orchestrator as a
 * series of ACP turns on one session. No process lives between turns: a run that waits is a wait
 * file on disk, and answering starts the next turn. Everything fb.sh knows is read from the run
 * folder on each refresh; the record keeps only the session, the items and their answers.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readSync, closeSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { ContentBlock } from '@agentclientprotocol/sdk';
import type { Manifest } from '@flowbench/schema';
import { runPlan, resolveTargets } from '@flowbench/core';
import { runAcpTurn, type AcpTurn, type PermissionEvent, type Steer } from '../acp.js';
import { agentOf, type AgentSpec } from '../agents.js';
import type { StudioEvent } from '../events.js';
import { inside, realPath } from '../paths.js';
import { allLanes, diskLanes, endLanes, foldCall, oneLine, readOutputs } from './activity.js';
import { copiesOf, listItems, listOf } from './copies.js';
import { deriveRun, isOpen, itemId, ORCHESTRATOR, sortItems, untakenAnswers } from './derive.js';
import { parseState, readDisk, runDirOf, shellFb, type Fb, type FbOptions, type LogInfo } from './fb.js';
import { adoptLegacyCopy } from './engine.js';
import { dressedDefinition, pinDefinition, pinnedDefinition, renderProtocol } from './protocol.js';
import { drive, parseReport, type AgentCall, type AgentEnd, type DriveIO } from './drive.js';
import { runStore, type RunStore } from './store.js';
import { createTalks } from './talks.js';
import { defaultBranch, git, gitInfo, isRunBranch } from './git.js';
import { deleteOnDisk, deletePlan, isEmptyQuery, keepInputs, matchRun, number, parseQuery, readInputs, runTitle, type DeleteResult } from './history.js';
import type { DeletePlan, EngineAgent, EngineRecord, Lane, Talk, FileListing, FolderInfo, NeedsItem, RunEvent, RunRecord, RunState, RunSummary, RunView, StepRow, TranscriptLine } from './types.js';

export type { FolderInfo };

declare global {
  /** Turns in flight; above 0 the dev server does not reload the studio module (vite.config.ts). */
  var __flowbenchBusy: number | undefined;
  /** SSE listeners, kept across a reload of this module so open streams keep getting events. */
  var __flowbenchRunStreams: Set<(e: RunEvent) => void> | undefined;
}
globalThis.__flowbenchBusy ??= 0;

export const INSTRUCTIONS = 'You are the orchestrator of a FlowBench run started from the FlowBench app. The person answers in their next message; when the workflow says to ask the user, ask in one short message and end your turn.';
export const MAX_FILE = 256 * 1024;
export const INTERRUPTED = 'Interrupted when the server stopped';
export const NEEDS_CLAUDE = 'Running workflows needs Claude Code. Choose it on Settings · Agent.';

/** Line 1 of every turn's prompt. */
export const promptLine1 = (runId: string, skill: string): string =>
  `Run ${runId}. If you are not already following the skill ${skill} for this run, use the Skill tool on ${skill} with the arguments ${runId} (it resumes from fb.sh state) and follow it until the run ends, halts or needs an answer.`;

/** Line 2 per turn (design §3.5). */
export const LINE2 = {
  first: 'Its input is written.',
  gate: (key: string, decision: string, comment?: string) => `The person answered the gate ${key}: ${decision}.${comment ? ` Their comment: "${comment}".` : ''}`,
  retry: (key: string, comment?: string) => `The person chose Retry for the halt at ${key}.${comment ? ` Their note: "${comment}".` : ''}`,
  /** A message the person sends the run at any time (not an answer to a gate unless it says so). */
  message: (text: string) => `The person sends the run a message: "${text}". If it is about the work of an agent you started, find that agent and pass it on (SendMessage while it runs, or redo its task); otherwise act on it yourself (it may tell you how to get past a halt). Then go on with the run from fb.sh state. It does not answer an open gate unless it says so.`,
  /** The person's answer to an agent's own question (REPORT … ASK), answered on the agent's card. */
  agentReply: (who: string, question: string, text: string) =>
    `The person answers the question ${who} asked ("${question}"): "${text}". Pass this answer to ${who} word for word, as your REPORT … ASK row says (SendMessage it, or run its fb.sh dispatch line again with --answer), add nothing, and act on its next REPORT line.`,
  /** A message about one agent the orchestrator started (its subagents are reached through it). */
  messageAbout: (text: string, who: string, task?: string) =>
    `The person sends a message about the agent ${who}${task ? ` (its task: "${task}")` : ''}: "${text}". Pass it on to that agent if it is still working, or act on it yourself (redo or fix that task), then go on with the run from fb.sh state. It does not answer an open gate unless it says so.`,
  reply: (text: string) => `The person replies: ${text}`,
  /** A message that reaches the orchestrator while it works (ACP steering): answer, then carry on. */
  steer: (text: string, who?: string, task?: string) =>
    `The person writes to you while you work${who ? `, about the agent ${who}${task ? ` (its task: "${task}")` : ''}` : ''}: "${text}". Answer them now in a few sentences, then carry on with what you were doing. ${who ? `If it is meant for ${who} and that agent is still working, pass it on word for word (SendMessage) and say you did. ` : 'If it is about the work of an agent you started, pass it on word for word (SendMessage) and say you did. '}It does not answer an open gate or question, and it does not change the plan unless it clearly asks for that.`,
  /** The first turn of a run that continues another on a newer version (docs/runs-update.md). */
  continued: (oldRunId: string, carried: number) =>
    `Its input is written. This run continues run ${oldRunId} on a newer version of the workflow: its branch holds that run's committed work, and fb.sh state already holds the ${carried} finished step${carried === 1 ? '' : 's'} that still hold under this version. Do not redo those; go on from fb.sh state.`,
  resume: 'Resume it.',
};

/**
 * The agents that asked the person something and wait (a lane in state waiting with "ASK <q>"),
 * minus questions already carded for that lane: the card shows the agent's own words (pure, tested).
 */
export function agentAsks(lanes: Lane[], items: NeedsItem[]): Array<{ lane: string; who: string; question: string; step?: string }> {
  const out: Array<{ lane: string; who: string; question: string; step?: string }> = [];
  for (const l of lanes) {
    if (l.state !== 'waiting' || l.kind !== 'agent') continue;
    const question = l.result?.match(/^ASK\s+([\s\S]+)$/)?.[1]?.trim();
    if (!question) continue;
    if (items.some((i) => i.lane === l.id && i.question === question)) continue;
    const n = l.key.match(/\.(\d+)$/)?.[1];
    out.push({ lane: l.id, who: n ? `${l.who} · ${n}` : l.who, question, ...(l.title ? { step: l.title } : {}) });
  }
  return out;
}

export class RunError extends Error {
  constructor(
    public status: number,
    message: string,
    public output?: string,
  ) {
    super(message);
  }
}

export const hash6 = (folder: string): string => createHash('sha256').update(folder).digest('hex').slice(0, 6);
export const ridOf = (folder: string, runId: string): string => `${hash6(folder)}-${runId}`;

/** What a launch stores on the record (design-2 §1.3 step 6). */
export interface LaunchMeta {
  project?: string;
  version?: number;
  harnessHash?: string;
  /** The caller ran preflight already: it is not run twice. */
  preflighted?: true;
  /** The caller holds the folder (`hold`); start takes the hold over. */
  held?: true;
  /** Restart: the run this one starts over from scratch. */
  restartOf?: string;
  /** Continue on a new version (docs/runs-update.md): the run this one continues, and what it
   *  does after `run-start` and before the inputs are written and the first turn starts (merge the
   *  old run's branch, carry its state). A throw there removes the new run again. */
  continues?: { rid: string; prepare: (runId: string, runDir: string) => Promise<void>; line2: string };
  /** The workflow definition the run starts with: every turn is orchestrated from it (protocol.ts). */
  definition?: unknown;
}

/** Repos added in the Run dialog (config.json `runs.repos`), on top of FLOWBENCH_READ_DIRS. */
export interface RepoStore {
  repos(): string[];
  addRepo(path: string): void;
  removeRepo(path: string): void;
}

/** Recent repos per project (config.json `runs.recent`). */
export interface RecentStore {
  recent(project: string): string[];
  addRecent(project: string, path: string): void;
}

/** `fb.sh preflight` for one workflow: `--workflow <id>` when the manifest says which workflows use
 *  each setting (a harness dressed before that has an fb.sh that does not take the flag). */
export function preflightArgs(m: { params?: Array<{ workflows?: string[] }> } | undefined, workflow: string): string[] {
  return m?.params?.some((p) => Array.isArray(p.workflows)) ? ['preflight', '--workflow', workflow] : ['preflight'];
}

/** The settings (target params) a workflow uses: those whose `workflows` name it, and any
 *  without that list (an older manifest, or a setting no workflow was seen to use). */
export function paramsFor<T extends { workflows?: string[] }>(params: T[], workflow: string): T[] {
  return params.filter((p) => !p.workflows?.length || p.workflows.includes(workflow));
}

/** The lock's harness, read from `.flowbench/lock.json`. */
export function lockHarness(folder: string): { name: string; version: string; hash?: string } | undefined {
  try {
    const l = JSON.parse(readFileSync(join(folder, '.flowbench', 'lock.json'), 'utf8')) as { harness?: { name?: unknown; version?: unknown; hash?: unknown } };
    if (typeof l?.harness?.name !== 'string') return undefined;
    return { name: l.harness.name, version: String(l.harness.version ?? ''), ...(typeof l.harness.hash === 'string' ? { hash: l.harness.hash } : {}) };
  } catch {
    return undefined;
  }
}

export interface RunManagerOptions {
  /** Where records live: `<root>/.flowbench/runs/`. */
  root: string;
  /** The folders a run may start in (FLOWBENCH_READ_DIRS). */
  readDirs: string[];
  /** The chosen agent and model (Settings · Agent). */
  agent: () => { agent: AgentSpec; model?: string };
  fb?: Fb;
  /** For tests: an in-process ACP agent. */
  connect?: AcpTurn['connect'];
  /** Refresh while a turn runs, in ms (default 3000). */
  refreshMs?: number;
  /** SSE listeners; default one set shared across module reloads. */
  streams?: Set<(e: RunEvent) => void>;
  /** Recent repos per project; absent = none kept. */
  recents?: RecentStore;
  /** Repos added in the app; absent = only readDirs. */
  repos?: RepoStore;
  /** Who walks the workflow: the platform's engine (default) or the old orchestrator agent. Default from FLOWBENCH_DRIVER. */
  driver?: 'engine' | 'orchestrator';
}

interface Live {
  abort: AbortController;
  finished: Promise<void>;
  text: string;
  /** Something else happened since the last words (an agent worked): the next words start a new paragraph. */
  brk?: boolean;
  lastMessage: string;
  /** What each agent the orchestrator started is saying, by its Agent call id. */
  sub: Map<string, string>;
  /** The `done` event of the turn. */
  done?: Extract<StudioEvent, { type: 'done' }>;
  /** ACP permission id → item id. */
  acp: Map<string, string>;
  resolvers: Map<string, (optionId: string | undefined) => void>;
  /** An answer given while the turn was still running: the next turn's line 2. */
  pending?: string;
  /** Puts a message into the running turn, when the agent can take one mid-turn. */
  steer?: Steer;
  debounce?: ReturnType<typeof setTimeout>;
  /** A refresh asked for by a subagent's tool call (at most one waiting). */
  activity?: ReturnType<typeof setTimeout>;
  /** An engine drive (drive.ts): what waits on the person, and each running agent's way in. */
  engine?: EngineLive;
}

interface EngineLive {
  /** Answers the drive waits for, by `ask:<key>` / `gate:<key>`. */
  waits: Map<string, (v: unknown) => void>;
  /** A running agent instance's steering, by its lane. */
  steers: Map<string, Steer>;
  /** Instances whose session is in a turn now, by key. */
  running: Set<string>;
  /** Something changed that the walk must see again (an answer it was not waiting for): walk once more. */
  again?: boolean;
}

/** What an agent step's session is told about how it runs (the app's engine starts it). */
export const AGENT_INSTRUCTIONS = [
  'You run one step of a FlowBench workflow run; the FlowBench app started this session for you. Your prompt names your job file: read it first and do only that job.',
  'The person can follow your work and may write to you directly, also while you work: answer them in a sentence or two, then carry on.',
  'When you need the person to decide or confirm something, ask as your job file says (its REPORT … ASK line) and end your turn: their answer comes as your next message, word for word.',
  'End every turn that finishes, asks or gives up with your REPORT line, as your job file says.',
].join('\n');

/** Where the run's files are, for an agent that works in a worktree: its job file names them relative to the main checkout. */
export const RUN_FILES = (runId: string, dir: string): string =>
  `Run files: a path \`.work/runs/${runId}/…\` in your job file is in the repo's main checkout, at ${dir}. Use that folder wherever your job file names a run file (reading it, or writing it when the job file gives no other way); your working folder has no copy.`;

/** What a working agent is given when the person writes to it mid-turn. */
export const STEER_WORDS = (text: string): string => `The person writes to you: "${text}"\nAnswer them now in a few sentences, then carry on with what you were doing. It does not answer a question you asked with your REPORT line unless it says so.`;

/** Runs the app walks itself (drive.ts) unless FLOWBENCH_DRIVER=orchestrator. */
export const useEngine = (env: NodeJS.ProcessEnv = process.env): boolean => env.FLOWBENCH_DRIVER !== 'orchestrator';

const lastLine = (t: string): string => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) ?? '';
const fbMessage = (t: string): string => lastLine(t).replace(/^fb\.sh:\s*/, '');

/** The last branch the log records for a key (`STEP <key> done: branch=<b>`, or a REPORT line's `branch=`). */
export function branchInLog(log: LogInfo, key: string): string | undefined {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^STEP ${esc} done: branch=(\\S+)`);
  for (let i = log.events.length - 1; i >= 0; i--) {
    const m = log.events[i]!.text.match(re);
    if (m) return m[1];
  }
  return undefined;
}

function readManifest(folder: string): Manifest | undefined {
  try {
    const m = JSON.parse(readFileSync(join(folder, '.flowbench', 'manifest.json'), 'utf8')) as Manifest;
    return Array.isArray(m?.workflows) && Array.isArray(m.entries) ? m : undefined;
  } catch {
    return undefined;
  }
}

const FINISHED = new Set(['done', 'failed', 'abandoned']);

/** The run's checkout: its own worktree (`dir`, set by launches since run worktrees), else the repo (older records). */
export const dirOf = (r: Pick<RunRecord, 'folder' | 'dir'>): string => r.dir ?? r.folder;

/** Where fb.sh runs for a run: its worktree while it exists, else the repo (fb.sh finds the run there too). */
const fbAt = (r: RunRecord): string => (r.dir && existsSync(r.dir) ? r.dir : r.folder);

/** A run that works in the repo's own checkout (started before run worktrees): one turn per repo at a time. */
/**
 * Which of a step's outputs the run has written: a file in the run folder that exists, or a file
 * elsewhere changed since the run began (one that was there before is not this run's yet).
 */
/** The items of a dispatched block's list as the run has it now (its own checkout first, then the repo). */
export function listNow(r: Pick<RunRecord, 'folder' | 'dir' | 'runId'>, m: Manifest, blockKey: string): string[] | undefined {
  const l = listOf(m, blockKey);
  if (!l) return undefined;
  const rel = l.path.replaceAll('{run}', r.runId);
  for (const base of [r.folder, r.dir]) {
    if (!base) continue;
    try {
      return listItems(readFileSync(join(base, rel), 'utf8'), l.re);
    } catch {
      /* not there */
    }
  }
  return undefined;
}

export function withMade(r: Pick<RunRecord, 'folder' | 'dir' | 'startedAt'>, steps: StepRow[]): StepRow[] {
  const since = Date.parse(r.startedAt) - 1000;
  const written = (p: string): boolean => {
    for (const base of new Set([dirOf(r), r.folder])) {
      try {
        const st = statSync(join(base, p));
        if (st.isFile() && (/^\.work[\\/]/.test(p) || st.mtimeMs >= since)) return true;
      } catch {
        /* not there */
      }
    }
    return false;
  };
  return steps.map((s) => {
    if (!s.outputs?.length) return s;
    const outputs = s.outputs.map((p) => attemptOf([dirOf(r), r.folder], p));
    return { ...s, outputs, made: outputs.filter(written) };
  });
}

/**
 * A path numbered per attempt (`recut-{attempt}.md`, which `fb.sh next-path` numbers) names its
 * latest attempt on disk, or attempt 1 before any was written, never the bare `{attempt}`.
 */
export function attemptOf(bases: string[], p: string): string {
  const tag = /\{attempt\}|<attempt>/;
  if (!tag.test(p)) return p;
  const slash = p.lastIndexOf('/');
  const dir = slash < 0 ? '' : p.slice(0, slash);
  const name = p.slice(slash + 1);
  const [pre = '', post = ''] = name.split(tag);
  let n = 0;
  for (const base of new Set(bases)) {
    let files: string[] = [];
    try {
      files = readdirSync(join(base, dir));
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.startsWith(pre) || !f.endsWith(post)) continue;
      const mid = f.slice(pre.length, f.length - post.length);
      if (/^\d+$/.test(mid)) n = Math.max(n, Number(mid));
    }
  }
  return p.replace(new RegExp(tag.source, 'g'), String(n || 1));
}

const inRepo = (r: RunRecord): boolean => !r.dir || r.dir === r.folder;

/** The orchestrator skill of the run's workflow (manifest.workflows[].skill, which takes the run id), not the entry skill. */
/** The manifest the run works with: its own checkout's (a run keeps the harness it started with, or
 *  the one it continued on), else the repo's (older runs without a worktree). */
export const runManifest = (r: Pick<RunRecord, 'folder' | 'dir'>): Manifest | undefined => (r.dir && r.dir !== r.folder && existsSync(r.dir) ? readManifest(r.dir) : undefined) ?? readManifest(r.folder);

const skillOf = (r: RunRecord): string => runManifest(r)?.workflows.find((w) => w.id === r.workflowId)?.skill || r.skill;

const EMPTY: Manifest = { workflows: [], entries: [] } as unknown as Manifest;

export const MAX_LIST = 500;

/** The run worktree fb.sh named on its `DIR` line, when it is inside the repo; else where fb.sh makes it. */
export function runWorktree(folder: string, runId: string, said?: string): string {
  const want = join(folder, '.work', 'run-wt', runId);
  if (!said) return existsSync(want) ? want : folder;
  const real = realPath(said);
  return existsSync(real) && inside(realPath(folder), real) ? real : existsSync(want) ? want : folder;
}

/** The files under `abs` (recursive, sorted), repo-relative to `root`; .git and links that leave the folder left out. */
export function listFolder(root: string, abs: string): FileListing['files'] {
  const out: FileListing['files'] = [];
  const walk = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const n of names) {
      if (out.length >= MAX_LIST) return;
      if (n.toLowerCase() === '.git') continue;
      const p = join(dir, n);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (!inside(root, realPath(p))) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) out.push({ path: relative(root, p).split(sep).join('/'), size: st.size, mtime: st.mtime.toISOString() });
    }
  };
  walk(abs);
  return out;
}

/** Undo a `run-start` whose run never began: its worktree, its branch, its run folder. */
function discardNew(folder: string, runId: string, runDir: string): void {
  if (runDir !== folder) git(folder, ['worktree', 'remove', '--force', runDir]);
  git(folder, ['branch', '-D', `flowbench/${runId}`]);
  rmSync(runDirOf(folder, runId), { recursive: true, force: true });
}

export function createRunManager(o: RunManagerOptions) {
  const fb = o.fb ?? shellFb;
  const store: RunStore = runStore(o.root);
  const streams = o.streams ?? (globalThis.__flowbenchRunStreams ??= new Set());
  const records = new Map<string, RunRecord>();
  const lives = new Map<string, Live>();
  /** folder → rid of the run whose turn holds the repo's own checkout (a run without its own
   *  worktree), or '' while a launch dresses and commits there or a run starts. Runs with their own
   *  worktree never take it: their turns are one per run (`lives`). */
  const busy = new Map<string, string>();
  const views = new Map<string, RunView>();
  const lastSent = new Map<string, string>();
  const lastActivity = new Map<string, string>();
  const lastEvent = new Map<string, string>();
  const chains = new Map<string, Promise<unknown>>();
  let ready = false;

  const now = () => new Date().toISOString();
  const send = (e: RunEvent) => {
    for (const s of streams) {
      try {
        s(e);
      } catch {
        /* a closed stream */
      }
    }
  };

  /** On the first request after loading: a turn that was in flight is gone (design §3.5 Restart). */
  function init(): void {
    if (ready) return;
    ready = true;
    for (const r of store.list()) {
      if (r.turn) {
        delete r.turn;
        if (r.lanes) endLanes(r.lanes, now());
        r.note = INTERRUPTED;
        for (const i of r.items) if (i.kind === 'permission' && isOpen(i)) i.expired = true;
        store.save(r);
      }
      records.set(r.rid, r);
    }
    for (const r of number([...records.values()])) store.save(r);
  }

  /** Records from before inputs were kept: read them back once, for the title, search and Restart. */
  function backfill(r: RunRecord, m: Manifest | undefined): void {
    if (r.inputs || !m) return;
    r.inputs = readInputs(m, r);
    const t = runTitle(r.inputs);
    if (t) r.title = t;
    save(r);
  }

  const rec = (rid: string): RunRecord => {
    init();
    const r = records.get(rid) ?? store.get(rid);
    if (!r) throw new RunError(404, 'There is no such run.');
    records.set(rid, r);
    return r;
  };
  const save = (r: RunRecord) => store.save(r);
  const line = (rid: string, l: Omit<TranscriptLine, 'at'>) => {
    const full: TranscriptLine = { at: now(), ...l };
    store.append(rid, full);
    lastEvent.set(rid, full.at);
    send({ type: 'line', rid, line: full });
  };

  /** The repos added in the app that still exist, real paths. */
  const added = (): string[] => (o.repos?.repos() ?? []).filter((p) => isAbsolute(p) && existsSync(p)).map((p) => realPath(p));
  /** FLOWBENCH_READ_DIRS, then the repos added in the app, each once. */
  const readDirs = (): string[] => {
    const out: string[] = [];
    for (const d of [...o.readDirs.map((x) => realPath(x)), ...added()]) if (!out.some((x) => inside(x, d) && inside(d, x))) out.push(d);
    return out;
  };
  const known = (folder: string): string | undefined => {
    if (typeof folder !== 'string' || !folder || !isAbsolute(folder)) return undefined;
    const real = realPath(folder);
    return readDirs().find((d) => inside(d, real) && inside(real, d));
  };

  /** The unfinished runs in a folder (running, needing you or stopped): the newest and how many; finished runs and launches in flight don't count. */
  function openIn(folder: string): { rid: string; runId: string; state: RunState; count: number } | undefined {
    init();
    for (const r of store.list()) if (!records.has(r.rid)) records.set(r.rid, r);
    const mine = [...records.values()].filter((r) => r.folder === folder).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    let first: { rid: string; runId: string; state: RunState } | undefined;
    let count = 0;
    for (const r of mine) {
      const state: RunState = views.get(r.rid)?.state ?? (r.endedAt ? 'done' : 'running');
      if (FINISHED.has(state)) continue;
      first ??= { rid: r.rid, runId: r.runId, state };
      count++;
    }
    return first ? { ...first, count } : undefined;
  }

  /** Derive every run that has no view yet (after a restart), so openIn says what fb.sh says, not
   *  "running" for a finished run whose record has no endedAt. */
  async function settle(): Promise<void> {
    init();
    for (const r of store.list()) if (!records.has(r.rid)) records.set(r.rid, r);
    await Promise.all([...records.keys()].filter((rid) => !views.has(rid)).map((rid) => refresh(rid).catch(() => undefined)));
  }

  /** The folders a run may use; with `project`, its recent repos first (marked `recent`). */

  function folders(project?: string): FolderInfo[] {
    const dirs = readDirs();
    const recent = project && o.recents ? o.recents.recent(project).map((p) => known(p)).filter((p): p is string => !!p) : [];
    const ordered = [...recent.filter((p, i) => recent.indexOf(p) === i), ...dirs.filter((d) => !recent.includes(d))];
    const fromApp = new Set(added());
    const fromEnv = o.readDirs.map((x) => realPath(x));
    return ordered.map((path) => {
      const m = readManifest(path);
      const g = gitInfo(path);
      const info: FolderInfo = {
        path,
        name: basename(path),
        dressed: !!m,
        ...(recent.includes(path) ? { recent: true as const } : {}),
        ...(fromApp.has(path) && !fromEnv.some((d) => inside(d, path) && inside(path, d)) ? { added: true as const } : {}),
        git: { repo: g.repo, ...(g.branch ? { branch: g.branch } : {}), dirty: g.dirty.length, ...(isRunBranch(g.branch) ? { base: defaultBranch(path) ?? 'main' } : {}) },
        commands: [],
      };
      const open = openIn(path);
      if (open) info.open = open;
      const lock = lockHarness(path);
      if (!m) {
        if (lock) info.harness = lock;
        return info;
      }
      info.harness = { name: m.harness?.name, version: m.harness?.version, ...(lock?.hash && lock.name === m.harness?.name ? { hash: lock.hash } : {}) };
      for (const e of m.entries) {
        const wf = m.workflows.find((w) => w.id === e.workflow);
        const trig = wf?.steps.find((s) => s.id === e.trigger);
        info.commands.push({
          command: e.command,
          skill: e.skill,
          workflow: e.workflow,
          workflowName: wf?.name ?? e.workflow,
          inputs: (trig?.outputs ?? []).map((p) => ({ port: p.port, ...(p.artifact ? { artifact: p.artifact } : {}), path: p.path ?? '', label: p.artifact ?? p.port })),
        });
      }
      return info;
    });
  }

  /** Re-read fb.sh state, log.md, the waits and the files; send `summary` when it changed. */
  function refresh(rid: string): Promise<RunView> {
    const prev = chains.get(rid) ?? Promise.resolve();
    const next = prev.then(() => doRefresh(rid));
    chains.set(rid, next.catch(() => undefined));
    return next;
  }

  async function doRefresh(rid: string): Promise<RunView> {
    const first = rec(rid);
    const st = await fb(fbAt(first), ['state', first.runId]);
    const r = rec(rid); // after the await: answers given meanwhile are in it
    const m = runManifest(r) ?? EMPTY;
    const fbState = parseState(st.code === 0 ? st.stdout : '');
    const disk = readDisk(r.folder, r.runId);
    const d = deriveRun(r, fbState, disk.log, disk.waits, { manifest: m, ...(disk.abandoned ? { abandoned: disk.abandoned } : {}), targets: disk.targets, now: now() });
    if (JSON.stringify(d.items) !== JSON.stringify(r.items)) {
      r.items = d.items;
      save(r);
    }
    backfill(r, runManifest(r));
    const wf = m.workflows.find((w) => w.id === r.workflowId);
    const summary: RunSummary = {
      rid,
      runId: r.runId,
      folder: r.folder,
      folderName: basename(r.folder),
      ...(r.dir && r.dir !== r.folder ? { dir: r.dir } : {}),
      command: r.command,
      workflow: wf?.name ?? r.workflowId,
      ...(d.branch ? { branch: d.branch } : {}),
      state: d.state,
      ...(d.current ? { current: d.current } : {}),
      ...(d.note ? { note: d.note } : {}),
      startedAt: r.startedAt,
      ...(d.endedAt ? { endedAt: d.endedAt } : {}),
      open: d.open,
      ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}),
      ...(r.project ? { project: r.project } : {}),
      workflowId: r.workflowId,
      ...(r.version !== undefined ? { version: r.version } : {}),
      ...(r.harnessHash ? { harnessHash: r.harnessHash } : {}),
      ...(r.title ? { title: r.title } : {}),
      ...(r.n ? { n: r.n } : {}),
      ...(r.restartOf ? { restartOf: r.restartOf } : {}),
      ...(r.restartedAs ? { restartedAs: r.restartedAs } : {}),
      ...(r.continues ? { continues: r.continues } : {}),
      ...(r.continuedAs ? { continuedAs: r.continuedAs } : {}),
      ...(r.driver ? { driver: r.driver } : {}),
    };
    const working = lives.has(rid) && !['done', 'failed', 'abandoned'].includes(d.state);
    const lanes = allLanes(diskLanes(disk.log, readOutputs(runDirOf(r.folder, r.runId), disk.log), working), r.lanes);
    const le = lastEvent.get(rid);
    const steps = withMade(r, d.steps);
    const copies = copiesOf(m, r.workflowId, disk.log, { runId: r.runId, items: (k) => listNow(r, m, k) });
    const view: RunView = { ...summary, steps, lanes, items: d.items, files: disk.files, ...(le ? { lastEventAt: le } : {}), ...(copies.length ? { copies } : {}), ...(lives.get(rid)?.steer || lives.get(rid)?.engine?.steers.size ? { answersNow: true } : {}) };
    views.set(rid, view);
    // What runs inside the steps changes without the summary changing: its own event.
    const act = JSON.stringify([steps, lanes, copies]);
    if (lastActivity.get(rid) !== act) {
      lastActivity.set(rid, act);
      send({ type: 'activity', rid, steps, lanes, copies });
    }
    const key = JSON.stringify(summary);
    if (lastSent.get(rid) !== key) {
      lastSent.set(rid, key);
      send({ type: 'summary', run: summary });
    }
    return view;
  }

  /** Start a turn of `rid` (one per run; one per repo for a run without its own worktree). `before` runs once it may start. */
  function startTurn(rid: string, line2: string, before?: (r: RunRecord) => void): Live {
    const r = rec(rid);
    const holds = inRepo(r);
    if (lives.has(rid) || (holds && busy.get(r.folder) === rid)) throw new RunError(409, 'This run is working already.');
    // has(), not the holder's truth: a launch or a run that is starting holds the folder with ''.
    if (holds && busy.has(r.folder)) throw new RunError(409, `Another run is working in ${basename(r.folder)}. Wait for it or stop it.`);
    const agent = agentOf(r.agent);
    if (!agent?.runMeta) throw new RunError(400, NEEDS_CLAUDE);
    if (holds) busy.set(r.folder, rid);
    globalThis.__flowbenchBusy = (globalThis.__flowbenchBusy ?? 0) + 1;
    before?.(r);
    r.turn = { startedAt: now() };
    delete r.note;
    delete r.pending; // line2 carries it now
    save(r);
    const live: Live = { abort: new AbortController(), finished: Promise.resolve(), text: '', lastMessage: '', sub: new Map(), acp: new Map(), resolvers: new Map() };
    lives.set(rid, live);
    live.finished = runTurnBody(rid, agent, live, line2).finally(() => {
      if (holds && busy.get(r.folder) === rid) busy.delete(r.folder);
      lives.delete(rid);
      globalThis.__flowbenchBusy = Math.max(0, (globalThis.__flowbenchBusy ?? 1) - 1);
      if (live.pending) {
        const p = live.pending;
        try {
          startTurn(rid, p);
        } catch (e) {
          const x = rec(rid);
          x.pending = p; // kept: Resume sends it
          x.note = `${(e as Error).message} Your answer is kept: Resume sends it.`;
          save(x);
          void refresh(rid).catch(() => undefined);
        }
      }
    });
    void refresh(rid).catch(() => undefined);
    return live;
  }

  async function runTurnBody(rid: string, agent: AgentSpec, live: Live, line2: string): Promise<void> {
    const r = rec(rid);
    const timer = setInterval(() => void refresh(rid).catch(() => undefined), o.refreshMs ?? 3000);
    /** Whose line it is: the lane of the Agent call `parent`, or the orchestrator's (nothing). */
    const whose = (parent?: string): Pick<TranscriptLine, 'lane' | 'by'> => {
      const lane = parent ? rec(rid).lanes?.find((l) => l.id === `a-${parent}`) : undefined;
      if (!lane) return {};
      const n = lane.key.match(/\.(\d+)$/)?.[1];
      return { lane: lane.id, by: n ? `${lane.who} · ${n}` : lane.who };
    };
    const flushSub = (parent: string) => {
      const text = (live.sub.get(parent) ?? '').trim();
      live.sub.delete(parent);
      if (text) line(rid, { kind: 'text', text, ...whose(parent) });
    };
    const flush = () => {
      const text = live.text.trim();
      live.text = '';
      if (!text) return;
      live.lastMessage = text;
      line(rid, { kind: 'text', text });
    };
    const flushAll = () => {
      flush();
      for (const p of [...live.sub.keys()]) flushSub(p);
    };
    try {
      // from the repo: fb.sh makes a removed run worktree again there
      const rs = await fb(r.folder, ['run-start', r.command, '--resume', r.runId]);
      if (rs.code !== 0 || !/^RESUME \S+/m.test(rs.stdout)) {
        const x = rec(rid);
        x.note = fbMessage(rs.stderr) || fbMessage(rs.stdout) || 'The run could not be resumed.';
        save(x);
        line(rid, { kind: 'notice', text: x.note });
        return;
      }
      // The run works with this app's engine, whatever kit its branch was dressed with (engine.ts).
      const co = rec(rid).dir;
      if (co && co !== r.folder && existsSync(co)) {
        try {
          adoptLegacyCopy(co);
        } catch {
          /* the dressed copy runs as it is */
        }
        // and with this app's orchestration text for the definition it is pinned to (protocol.ts)
        try {
          if (renderProtocol(r.folder, co, r.runId).state === 'failed')
            line(rid, { kind: 'notice', text: 'This app could not compile the workflow this run started with; the run goes on with the text its repo was dressed with.' });
        } catch {
          /* the dressed text stays */
        }
      }
      // A copy's runner names the skill it follows: its workflow, read once per turn.
      let skills: Map<string, string> | undefined;
      const wfOfSkill = (sk: string) => (skills ??= new Map((runManifest(r)?.workflows ?? []).map((w) => [w.skill, w.id]))).get(sk);
      const emit = (e: StudioEvent) => {
        lastEvent.set(rid, now());
        if (e.type === 'text') {
          // A subagent's words are its own lines, never merged into the orchestrator's message.
          if (e.parent) live.sub.set(e.parent, (live.sub.get(e.parent) ?? '') + e.text);
          else {
            // Two messages with other work between them never run together ("…question.The spec…").
            if (live.brk && live.text && !/\s$/.test(live.text)) live.text += '\n\n';
            live.brk = false;
            live.text += e.text;
          }
          return;
        }
        if (e.type === 'call') {
          // Not a line of the transcript (the `tool` event is): who works inside a step.
          live.brk = true;
          const x = rec(rid);
          x.lanes ??= [];
          if (e.status !== 'running') flushSub(e.id); // an agent that ends: its last words before its end
          if (foldCall(x.lanes, e, now(), { wfOfSkill }) && !live.activity) {
            live.activity = setTimeout(() => {
              live.activity = undefined;
              save(rec(rid));
              void refresh(rid).catch(() => undefined);
            }, 800);
          }
          return;
        }
        if (e.type === 'tool' && e.parent) {
          flushSub(e.parent);
          live.brk = true;
        }
        else if (e.type !== 'usage') flush();
        const x = rec(rid);
        switch (e.type) {
          case 'session':
            x.sessionId = e.id;
            x.sessionKey = { agent: e.agent, ...(e.model ? { model: e.model } : {}), cwd: e.cwd, instructions: e.instructions };
            save(x);
            break;
          case 'tool': {
            // A subagent's tool: say whose (its lane), so parallel agents read apart in the transcript.
            // The orchestrator's Agent call is the line that opens that agent's own transcript.
            line(rid, { kind: 'tool', text: e.name, ok: e.ok, ...(e.tool ? { tool: e.tool } : {}), ...(e.ok === false && e.error && e.error !== 'failed' ? { error: e.error } : {}), ...whose(e.parent), ...(x.lanes?.some((l) => l.id === e.id) ? { opens: e.id } : {}) });
            clearTimeout(live.debounce);
            live.debounce = setTimeout(() => void refresh(rid).catch(() => undefined), 300);
            break;
          }
          case 'notice':
            line(rid, { kind: 'notice', text: e.text });
            break;
          case 'permission': {
            const p = e as PermissionEvent;
            const since = now();
            const n = x.items.filter((i) => i.kind === 'permission').length + 1;
            const item: NeedsItem = {
              id: itemId(rid, 'permission', n, since),
              rid,
              kind: 'permission',
              asks: ORCHESTRATOR,
              question: `Allow ${p.title}?`,
              answers: p.options.map((op) => ({ id: op.optionId, label: op.name, kind: op.kind })),
              show: [],
              tool: { title: p.title, ...(p.kind ? { kind: p.kind } : {}), ...(p.detail ? { detail: p.detail } : {}) },
              since,
            };
            live.acp.set(p.id, item.id);
            x.items = sortItems([...x.items, item]);
            save(x);
            void refresh(rid).catch(() => undefined);
            break;
          }
          case 'permission-done': {
            const id = live.acp.get(e.id);
            const it = x.items.find((i) => i.id === id);
            if (it && isOpen(it) && !e.optionId) {
              it.expired = true;
              save(x);
            }
            break;
          }
          case 'done':
            live.done = e;
            if (e.costUsd !== undefined) x.costUsd = (x.costUsd ?? 0) + e.costUsd;
            if (!e.ok && e.error && e.error !== 'Stopped.') x.note = e.error;
            save(x);
            if (e.error) line(rid, { kind: 'notice', text: e.error });
            break;
          default:
            break;
        }
      };
      const prompt: ContentBlock[] = [{ type: 'text', text: `${promptLine1(r.runId, skillOf(r))}\n${line2}` }];
      await runAcpTurn({
        agent,
        ...(r.model ? { model: r.model } : {}),
        cwd: dirOf(r),
        // the repo too: the run folder (.work/runs/<id>/, fb.sh path) lives in its main checkout
        readDirs: [...new Set([dirOf(r), r.folder])],
        instructions: INSTRUCTIONS,
        prompt,
        ...(r.sessionId && r.sessionKey ? { resume: { sessionId: r.sessionId, key: r.sessionKey } } : {}),
        sessionMeta: agent.runMeta!(),
        permissions: 'ask',
        emit,
        turnId: randomBytes(4).toString('hex'),
        askPermission: (acpId) =>
          new Promise((resolve) => {
            const id = live.acp.get(acpId);
            if (!id) return resolve(undefined);
            live.resolvers.set(id, (v) => {
              live.resolvers.delete(id);
              resolve(v);
            });
          }),
        signal: live.abort.signal,
        onSteer: (st) => {
          if (st) live.steer = st;
          else delete live.steer;
        },
        ...(o.connect ? { connect: o.connect } : {}),
      });
    } catch (e) {
      const x = rec(rid);
      x.note = (e as Error).message;
      save(x);
    } finally {
      clearInterval(timer);
      clearTimeout(live.debounce);
      clearTimeout(live.activity);
      flushAll();
      for (const res of live.resolvers.values()) res(undefined);
      const x = rec(rid);
      for (const i of x.items) if (i.kind === 'permission' && isOpen(i) && [...live.acp.values()].includes(i.id)) i.expired = true;
      delete x.turn;
      if (x.lanes) endLanes(x.lanes, now());
      save(x);
    }
    // After the turn: re-read, and when it simply stopped talking, its last message is a question.
    const view = await refresh(rid).catch(() => undefined);
    const d = live.done;
    if (!view || !d || !d.ok || d.stopReason !== 'end_turn' || live.abort.signal.aborted || live.pending) return;
    if (view.state === 'done' || view.state === 'failed' || view.state === 'abandoned') return;
    if (view.items.some((i) => isOpen(i))) return;
    const x = rec(rid);
    const disk = readDisk(x.folder, x.runId);
    const untaken = untakenAnswers(x, disk.waits, disk.log);
    if (untaken.length) {
      // It asked again what the person already answered here: not a new question.
      x.note = `The run asked again at ${untaken[0]!.item.step ?? untaken[0]!.wait.key}. Your answer is kept: Resume sends it.`;
      save(x);
      await refresh(rid).catch(() => undefined);
      return;
    }
    const since = now();
    const n = x.items.filter((i) => i.kind === 'question').length + 1;
    // An agent it started asked (REPORT … ASK): the card is that agent's own question, and the answer goes back to it.
    const asked = agentAsks(view.lanes ?? [], x.items);
    if (asked.length) {
      x.items = sortItems([...x.items, ...asked.map((a, i) => ({ id: itemId(rid, 'question', n + i, since), rid, kind: 'question' as const, asks: a.who, lane: a.lane, ...(a.step ? { step: a.step } : {}), question: a.question, answers: [{ id: 'reply', label: 'Send', needsComment: true }], show: [], since }))]);
      save(x);
      await refresh(rid).catch(() => undefined);
      return;
    }
    x.items = sortItems([
      ...x.items,
      { id: itemId(rid, 'question', n, since), rid, kind: 'question', asks: ORCHESTRATOR, question: live.lastMessage || 'The orchestrator stopped without saying why.', answers: [{ id: 'reply', label: 'Send', needsComment: true }], show: [], since },
    ]);
    save(x);
    await refresh(rid).catch(() => undefined);
  }

  /* ─────────── the engine: the app walks the run itself (drive.ts) ─────────── */

  const engineOf = (r: RunRecord): EngineRecord => (r.engine ??= { agents: {}, halts: {} });
  const laneOfKey = (key: string) => `e-${key}`;
  const keyOfLane = (r: RunRecord, lane: string): string | undefined => Object.entries(r.engine?.agents ?? {}).find(([, a]) => a.lane === lane)?.[0];
  /** "owner · 2" for an item, else the agent's name. */
  const voiceOf = (key: string, a: EngineAgent) => (a.item !== undefined && /\.\d+$/.test(key) ? `${a.agent} · ${key.split('.').pop()}` : a.agent);

  /** Start the engine's walk of `rid` (one per run). `before` runs once it may start. */
  function startDrive(rid: string, before?: (r: RunRecord) => void): Live {
    const r = rec(rid);
    if (lives.has(rid)) throw new RunError(409, 'This run is working already.');
    const agent = agentOf(r.agent);
    if (!agent?.stepMeta) throw new RunError(400, NEEDS_CLAUDE);
    globalThis.__flowbenchBusy = (globalThis.__flowbenchBusy ?? 0) + 1;
    before?.(r);
    r.turn = { startedAt: now() };
    delete r.note;
    delete r.pending;
    save(r);
    const live: Live = { abort: new AbortController(), finished: Promise.resolve(), text: '', lastMessage: '', sub: new Map(), acp: new Map(), resolvers: new Map(), engine: { waits: new Map(), steers: new Map(), running: new Set() } };
    lives.set(rid, live);
    live.finished = runDrive(rid, agent, live).finally(() => {
      lives.delete(rid);
      globalThis.__flowbenchBusy = Math.max(0, (globalThis.__flowbenchBusy ?? 1) - 1);
      // an answer came that the walk was not waiting for: walk again
      if (live.engine!.again && !live.abort.signal.aborted) {
        try {
          startDrive(rid);
        } catch {
          /* the run went on another way */
        }
      }
    });
    void refresh(rid).catch(() => undefined);
    return live;
  }

  /** Walk again: a drive that runs takes it on its next pass, else a new drive starts. */
  function kick(rid: string): void {
    const live = lives.get(rid);
    if (live?.engine) live.engine.again = true;
    else if (!live) startDrive(rid);
  }

  async function runDrive(rid: string, agent: AgentSpec, live: Live): Promise<void> {
    const r = rec(rid);
    const timer = setInterval(() => void refresh(rid).catch(() => undefined), o.refreshMs ?? 3000);
    const el = live.engine!;
    try {
      // from the repo: fb.sh makes a removed run worktree again there
      const rs = await fb(r.folder, ['run-start', r.command, '--resume', r.runId]);
      if (rs.code !== 0 || !/^RESUME \S+/m.test(rs.stdout)) {
        const x = rec(rid);
        x.note = fbMessage(rs.stderr) || fbMessage(rs.stdout) || 'The run could not be resumed.';
        save(x);
        line(rid, { kind: 'notice', text: x.note });
        return;
      }
      const co = dirOf(rec(rid));
      if (co !== r.folder && existsSync(co)) {
        try {
          adoptLegacyCopy(co);
        } catch {
          /* the dressed copy runs as it is */
        }
        try {
          renderProtocol(r.folder, co, r.runId);
        } catch {
          /* the dressed text stays */
        }
      }
      const def = pinnedDefinition(r.folder, r.runId);
      const planned = def === undefined ? undefined : runPlan(def, { jobRoot: co, targets: resolveTargets(def as Parameters<typeof resolveTargets>[0]).map((t) => t.id) });
      if (!planned?.ok) {
        const x = rec(rid);
        x.note = 'This app cannot walk this run: its workflow definition is missing or does not compile.';
        save(x);
        line(rid, { kind: 'notice', text: x.note });
        return;
      }
      const at = fbAt(rec(rid));
      const runDir = runDirOf(r.folder, r.runId);
      /** The run's own voice: each fb.sh move as a line, the way the run page tells a run's story. */
      const call = async (args: string[], stdin?: string, opts?: FbOptions) => {
        const res = await fb(at, args, stdin, opts);
        if (!['state', 'log', 'next-path', 'feedback'].includes(args[0]!)) {
          const shown = args.map((a) => (/^[\w./:=,-]+$/.test(a) ? a : `"${a.replace(/"/g, "'")}"`)).join(' ');
          line(rid, { kind: 'tool', text: `Ran bash .flowbench/bin/fb.sh ${shown}`, ok: res.code === 0, tool: 'Bash', ...(res.code !== 0 ? { error: lastLine(res.stderr) || `exit ${res.code}` } : {}) });
        }
        return res;
      };
      const io: DriveIO = {
        runId: r.runId,
        plan: planned.plan,
        workflow: r.workflowId,
        signal: live.abort.signal,
        fb: call,
        state: async () => {
          const st = await fb(at, ['state', r.runId]);
          return parseState(st.code === 0 ? st.stdout : '');
        },
        loopTarget: (loop) => {
          try {
            return readFileSync(join(runDir, 'loops', `${loop}.target`), 'utf8').trim() || undefined;
          } catch {
            return undefined;
          }
        },
        read: (path) => {
          const bases = /^\.work[\\/]runs[\\/]/.test(path) ? [r.folder, co] : [co, r.folder];
          for (const b of bases) {
            try {
              return readFileSync(join(b, path), 'utf8');
            } catch {
              /* not there */
            }
          }
          return undefined;
        },
        copy: (from, to) => {
          const text = io.read(from);
          if (text === undefined) return;
          const base = /^\.work[\\/]runs[\\/]/.test(to) ? r.folder : co;
          mkdirSync(dirname(join(base, to)), { recursive: true });
          writeFileSync(join(base, to), text);
        },
        worktree: (key) => instanceWorktree(rid, key),
        agent: (c) => runAgent(rid, agent, live, c),
        hasSession: (key) => !!rec(rid).engine?.agents[key]?.sessionId,
        forget: (key) => {
          const x = rec(rid);
          const e = x.engine;
          if (!e) return;
          let changed = false;
          for (const k of Object.keys(e.agents)) {
            if (k !== key && !k.startsWith(`${key}.`)) continue;
            const a = e.agents[k]!;
            delete a.sessionId;
            delete a.sessionKey;
            delete a.asked;
            delete a.answer;
            delete a.branch;
            delete a.cwd;
            changed = true;
          }
          if (changed) save(x);
        },
        takeAnswer: (key) => {
          const x = rec(rid);
          const a = x.engine?.agents[key];
          if (a?.answer === undefined) return undefined;
          const v = a.answer;
          delete a.answer;
          save(x);
          return v;
        },
        takeRetryNote: (key) => {
          const x = rec(rid);
          const v = x.engine?.notes?.[key];
          if (v === undefined) return undefined;
          delete x.engine!.notes![key];
          save(x);
          return v;
        },
        asked: (key) => rec(rid).engine?.agents[key]?.asked?.question,
        ask: (key, who, step, question) => {
          const x = rec(rid);
          const a = (engineOf(x).agents[key] ??= { lane: laneOfKey(key), agent: who, step });
          const open = a.asked && x.items.find((i) => i.id === a.asked!.item && isOpen(i));
          if (!open) {
            const since = now();
            const n = x.items.filter((i) => i.kind === 'question').length + 1;
            const item: NeedsItem = { id: itemId(rid, 'question', n, since), rid, kind: 'question', asks: who, lane: a.lane, step, question, answers: [{ id: 'reply', label: 'Send', needsComment: true }], show: [], since };
            x.items = sortItems([...x.items, item]);
            a.asked = { question, item: item.id };
            const lane = x.lanes?.find((l) => l.id === a.lane);
            if (lane) {
              lane.state = 'waiting';
              delete lane.now;
              lane.result = oneLine(`ASK ${question}`);
            }
            save(x);
            void refresh(rid).catch(() => undefined);
          }
          return new Promise<string>((resolve) => el.waits.set(`ask:${key}`, resolve as (v: unknown) => void));
        },
        gate: (key) => new Promise<true>((resolve) => el.waits.set(`gate:${key}`, resolve as (v: unknown) => void)),
        unwait: (key) => {
          el.waits.delete(`ask:${key}`);
          el.waits.delete(`gate:${key}`);
        },
        halted: (key, why) => {
          const x = rec(rid);
          engineOf(x).halts[key] = { ...(why.loop ? { loop: { key: why.loop.key, max: why.loop.max, resets: why.loop.resets } } : {}), ...(why.inst ? { inst: why.inst } : {}) };
          save(x);
        },
        notice: (text) => line(rid, { kind: 'notice', text }),
        branchOf: (key) => rec(rid).engine?.agents[key]?.branch ?? branchInLog(readDisk(r.folder, r.runId).log, key),
        setBranch: (key, branch) => {
          const x = rec(rid);
          const a = engineOf(x).agents[key];
          if (a) {
            a.branch = branch;
            save(x);
          }
        },
      };
      const out = await drive(io);
      if (out.k === 'stopped' && !live.abort.signal.aborted) line(rid, { kind: 'notice', text: 'The run stopped.' });
    } catch (e) {
      const x = rec(rid);
      x.note = (e as Error).message;
      save(x);
      line(rid, { kind: 'notice', text: x.note });
    } finally {
      clearInterval(timer);
      for (const res of live.resolvers.values()) res(undefined);
      const x = rec(rid);
      for (const i of x.items) if (i.kind === 'permission' && isOpen(i) && [...live.acp.values()].includes(i.id)) i.expired = true;
      delete x.turn;
      if (x.lanes) {
        // a lane that waits on its question keeps waiting; the rest that still ran were stopped
        for (const l of x.lanes) if (l.state === 'running' && l.id.startsWith('e-')) {
          l.state = 'failed';
          l.endedAt = now();
          l.result = 'Stopped before it ended';
          delete l.now;
        }
      }
      save(x);
    }
    await refresh(rid).catch(() => undefined);
  }

  /** The git worktree an agent instance works in: `.work/wt/<run>/<key>-<seq>` on its own branch, from the run branch. */
  function instanceWorktree(rid: string, key: string): { dir: string; branch: string } {
    const r = rec(rid);
    const co = dirOf(r);
    const base = join(r.folder, '.work', 'wt', r.runId);
    mkdirSync(base, { recursive: true });
    let seq = 1;
    while (existsSync(join(base, `${key}-${seq}`))) seq++;
    const dir = join(base, `${key}-${seq}`);
    const branch = `flowbench/${r.runId}-${key}-${seq}`;
    const res = git(co, ['worktree', 'add', '-b', branch, dir, 'HEAD']);
    if (res.code !== 0) throw new RunError(409, `Could not make a worktree for ${key}: ${lastLine(res.stderr) || lastLine(res.stdout)}`.trim());
    const x = rec(rid);
    const a = (engineOf(x).agents[key] ??= { lane: laneOfKey(key), agent: '', step: '' });
    a.cwd = dir;
    a.branch = branch;
    save(x);
    return { dir, branch };
  }

  /**
   * One turn of an agent instance's own session: a new session with its prompt, or the session
   * continued with what it is told (an answer, a nudge, a retry note). Its words and tools are its
   * lane's lines; it can be steered while it works; it asks permission on its own card.
   */
  async function runAgent(rid: string, agent: AgentSpec, live: Live, c: AgentCall & { aside?: true }): Promise<AgentEnd> {
    const el = live.engine!;
    const x = rec(rid);
    const e = engineOf(x);
    const prev = e.agents[c.key];
    const a: EngineAgent = (e.agents[c.key] = { ...(prev ?? {}), lane: laneOfKey(c.key), agent: c.agent, step: c.step, ...(c.item !== undefined ? { item: c.item } : {}) });
    if (c.fresh) {
      delete a.sessionId;
      delete a.sessionKey;
      delete a.asked;
    }
    if (c.cwd) a.cwd = c.cwd;
    if (c.prompt) a.prompt = c.prompt;
    delete a.asked;
    const by = voiceOf(c.key, a);
    x.lanes ??= [];
    let lane = x.lanes.find((l) => l.id === a.lane);
    /** A turn the person asked for outside the walk: the lane goes back to what it was. */
    const before = c.aside && lane ? { state: lane.state, ...(lane.result ? { result: lane.result } : {}), ...(lane.endedAt ? { endedAt: lane.endedAt } : {}) } : undefined;
    const at = now();
    if (!lane || c.fresh) {
      if (lane) x.lanes.splice(x.lanes.indexOf(lane), 1);
      lane = { id: a.lane, key: c.key, kind: 'agent', who: c.agent, ...(c.item !== undefined ? { title: oneLine(c.item) } : { title: c.step }), state: 'running', startedAt: at, seenAt: at, tools: 0 };
      x.lanes.push(lane);
      line(rid, { kind: 'tool', text: `${c.agent}: ${c.step}${c.item !== undefined && /\.\d+$/.test(c.key) ? ` · ${c.key.split('.').pop()}` : ''}`, ok: true, tool: 'Agent', opens: a.lane });
    } else {
      lane.state = 'running';
      delete lane.endedAt;
      delete lane.result;
      lane.seenAt = at;
    }
    save(x);
    void refresh(rid).catch(() => undefined);
    const cwd = a.cwd && existsSync(a.cwd) ? a.cwd : dirOf(x);
    // the run folder lives in the repo's main checkout, not under a run's or a step's own worktree
    const runFiles = join(x.folder, '.work', 'runs', x.runId);
    const where = cwd !== x.folder ? `\n${RUN_FILES(x.runId, runFiles)}` : '';
    const text = c.fresh || !a.sessionId ? `${c.prompt}${where}` : (c.say ?? 'Carry on.');
    if (!c.fresh && c.say !== undefined && a.sessionId) line(rid, { kind: 'you', text: c.say, lane: a.lane, by });
    let turnText = '';
    let buf = '';
    let brk = false;
    let done: Extract<StudioEvent, { type: 'done' }> | undefined;
    const flush = () => {
      const t = buf.trim();
      buf = '';
      if (t) line(rid, { kind: 'text', text: t, lane: a.lane, by });
    };
    const touch = (now2?: string) => {
      const y = rec(rid);
      const l = y.lanes?.find((q) => q.id === a.lane);
      if (!l) return;
      l.seenAt = now();
      if (now2) l.now = oneLine(now2);
      if (!live.activity) {
        live.activity = setTimeout(() => {
          live.activity = undefined;
          save(rec(rid));
          void refresh(rid).catch(() => undefined);
        }, 800);
      }
    };
    const emit = (ev: StudioEvent) => {
      lastEvent.set(rid, now());
      switch (ev.type) {
        case 'text':
          if (brk && buf && !/\s$/.test(buf)) buf += '\n\n';
          brk = false;
          buf += ev.text;
          if (!ev.parent) turnText += ev.text;
          touch();
          return;
        case 'call':
          brk = true;
          if (ev.status === 'running') touch(ev.title);
          return;
        case 'tool': {
          flush();
          brk = true;
          turnText += '\n';
          line(rid, { kind: 'tool', text: ev.name, ok: ev.ok, ...(ev.tool ? { tool: ev.tool } : {}), ...(ev.ok === false && ev.error && ev.error !== 'failed' ? { error: ev.error } : {}), lane: a.lane, by });
          const y = rec(rid);
          const l = y.lanes?.find((q) => q.id === a.lane);
          if (l && !ev.parent) l.tools = (l.tools ?? 0) + 1;
          touch(ev.name);
          return;
        }
        case 'session': {
          const y = rec(rid);
          const b = engineOf(y).agents[c.key];
          if (b) {
            b.sessionId = ev.id;
            b.sessionKey = { agent: ev.agent, ...(ev.model ? { model: ev.model } : {}), cwd: ev.cwd, instructions: ev.instructions };
            save(y);
          }
          return;
        }
        case 'notice':
          flush();
          line(rid, { kind: 'notice', text: ev.text, lane: a.lane, by });
          return;
        case 'permission': {
          flush();
          const p = ev as PermissionEvent;
          const y = rec(rid);
          const since = now();
          const n = y.items.filter((i) => i.kind === 'permission').length + 1;
          const item: NeedsItem = {
            id: itemId(rid, 'permission', n, since),
            rid,
            kind: 'permission',
            asks: by,
            lane: a.lane,
            step: c.step,
            question: `Allow ${p.title}?`,
            answers: p.options.map((op) => ({ id: op.optionId, label: op.name, kind: op.kind })),
            show: [],
            tool: { title: p.title, ...(p.kind ? { kind: p.kind } : {}), ...(p.detail ? { detail: p.detail } : {}) },
            since,
          };
          live.acp.set(p.id, item.id);
          y.items = sortItems([...y.items, item]);
          save(y);
          void refresh(rid).catch(() => undefined);
          return;
        }
        case 'permission-done': {
          const y = rec(rid);
          const id = live.acp.get(ev.id);
          const it = y.items.find((i) => i.id === id);
          if (it && isOpen(it) && !ev.optionId) {
            it.expired = true;
            save(y);
          }
          return;
        }
        case 'done': {
          flush();
          done = ev;
          const y = rec(rid);
          if (ev.costUsd !== undefined) y.costUsd = (y.costUsd ?? 0) + ev.costUsd;
          save(y);
          if (ev.error && ev.error !== 'Stopped.') line(rid, { kind: 'notice', text: ev.error, lane: a.lane, by });
          return;
        }
        default:
          return;
      }
    };
    el.running.add(c.key);
    try {
      await runAcpTurn({
        agent,
        cwd,
        readDirs: [...new Set([cwd, dirOf(x), x.folder])],
        instructions: AGENT_INSTRUCTIONS,
        prompt: [{ type: 'text', text }],
        ...(!c.fresh && a.sessionId && a.sessionKey ? { resume: { sessionId: a.sessionId, key: a.sessionKey }, ...(a.prompt ? { freshPrompt: [{ type: 'text' as const, text: `${a.prompt}${where}\n\n${text}` }] } : {}) } : {}),
        sessionMeta: agent.stepMeta!(c.agent),
        permissions: 'ask',
        emit,
        turnId: randomBytes(4).toString('hex'),
        askPermission: (acpId) =>
          new Promise((resolve) => {
            const id = live.acp.get(acpId);
            if (!id) return resolve(undefined);
            live.resolvers.set(id, (v) => {
              live.resolvers.delete(id);
              resolve(v);
            });
          }),
        signal: live.abort.signal,
        onSteer: (st) => {
          if (st) el.steers.set(a.lane, st);
          else el.steers.delete(a.lane);
        },
        ...(o.connect ? { connect: o.connect } : {}),
      });
    } finally {
      el.running.delete(c.key);
      el.steers.delete(a.lane);
      flush();
    }
    const stopped = live.abort.signal.aborted || done?.error === 'Stopped.';
    const rep = parseReport(turnText);
    const y = rec(rid);
    const l = y.lanes?.find((q) => q.id === a.lane);
    if (l && before) {
      l.seenAt = now();
      delete l.now;
      l.state = before.state;
      if (before.result) l.result = before.result;
      if (before.endedAt) l.endedAt = before.endedAt;
    } else if (l) {
      l.seenAt = now();
      delete l.now;
      if (stopped) {
        l.state = 'failed';
        l.endedAt = now();
        l.result = 'Stopped before it ended';
      } else if (rep) {
        l.result = oneLine(`${rep.word}${rep.rest ? ` ${rep.rest}` : ''}`);
        l.state = rep.word === 'DONE' ? 'done' : rep.word === 'ASK' ? 'waiting' : 'failed';
        if (rep.word !== 'ASK') l.endedAt = now();
      }
    }
    save(y);
    void refresh(rid).catch(() => undefined);
    return { text: turnText, ...(rep ? { report: rep } : {}), ...(stopped ? { stopped: true } : {}), ...(done && !done.ok && done.error ? { error: done.error } : {}) };
  }

  /** An answer to an engine agent's own question: straight into its session (the drive waits for it, or the next one sends it). */
  function answerAgent(rid: string, key: string, text: string): void {
    const x = rec(rid);
    const a = x.engine?.agents[key];
    if (a) delete a.asked;
    const live = lives.get(rid);
    const w = live?.engine?.waits.get(`ask:${key}`);
    if (w) {
      save(x);
      live!.engine!.waits.delete(`ask:${key}`);
      w(text);
      return;
    }
    if (a) a.answer = text;
    save(x);
    kick(rid);
  }

  /** A gate answered on an engine run: recorded now (fb.sh gate), then the walk takes its route. */
  async function answerGate(rid: string, key: string, decision: string, comment: string | undefined): Promise<void> {
    const r = rec(rid);
    const res = await fb(fbAt(r), ['gate', r.runId, key, decision, ...(comment ? [comment] : [])]);
    if (res.code !== 0) throw new RunError(409, fbMessage(res.stderr) || 'The answer could not be recorded.', res.stderr);
    line(rid, { kind: 'tool', text: `Ran bash .flowbench/bin/fb.sh gate ${r.runId} ${key} ${decision}${comment ? ` "${comment.replace(/"/g, "'")}"` : ''}`, ok: true, tool: 'Bash' });
    const live = lives.get(rid);
    const w = live?.engine?.waits.get(`gate:${key}`);
    if (w) {
      live!.engine!.waits.delete(`gate:${key}`);
      w(true);
      return;
    }
    kick(rid);
  }

  /** Retry on a halt of an engine run: an exhausted loop gets a fresh budget, anything else runs its step again. */
  async function retryHalt(rid: string, key: string, note: string | undefined): Promise<void> {
    const r = rec(rid);
    const e = engineOf(r);
    const h = e.halts[key];
    const at = fbAt(r);
    if (h?.loop) {
      await fb(at, ['reset-loop', r.runId, h.loop.key]);
      const res = await fb(at, ['attempt', r.runId, h.loop.key, String(h.loop.max), ...h.loop.resets]);
      line(rid, { kind: 'tool', text: `Ran bash .flowbench/bin/fb.sh attempt ${r.runId} ${h.loop.key} ${h.loop.max} ${h.loop.resets.join(' ')}`, ok: res.code === 0, tool: 'Bash' });
    } else {
      const res = await fb(at, ['step', r.runId, key, 'start']);
      if (res.code !== 0) throw new RunError(409, fbMessage(res.stderr) || 'The run could not be retried.', res.stderr);
    }
    const x = rec(rid);
    const ex = engineOf(x);
    delete ex.halts[key];
    if (note) (ex.notes ??= {})[h?.inst ?? key] = note;
    save(x);
    kick(rid);
  }

  /**
   * A message to one agent of an engine run, at any time, in the person's own words. Working: it
   * goes into its running turn. Waiting on its question: it is the answer. Otherwise its session
   * takes it as a turn of its own (the run's state does not move; a halt's Retry moves it on).
   */
  async function messageAgent(rid: string, text: string, laneArg: string | undefined, nowArg: unknown): Promise<'sent' | 'delivered' | 'queued' | 'interrupted'> {
    const r = rec(rid);
    const live = lives.get(rid);
    let key = laneArg ? keyOfLane(r, laneArg) : undefined;
    if (laneArg && !key) throw new RunError(404, 'That agent is not in this run.');
    if (!key) {
      // to "the run": the one agent that works or waits now, when there is exactly one
      const busy = Object.entries(r.engine?.agents ?? {}).filter(([k, a]) => live?.engine?.running.has(k) || a.asked);
      if (busy.length !== 1) throw new RunError(400, busy.length ? 'Several agents work now: choose who to write to.' : 'No agent works right now: choose who to write to.');
      key = busy[0]![0];
    }
    const a = r.engine!.agents[key]!;
    const by = voiceOf(key, a);
    const steer = live?.engine?.steers.get(a.lane);
    if (steer && nowArg !== true) {
      let took: 'injected' | 'idle' | 'unknown';
      try {
        took = await steer(STEER_WORDS(text));
      } catch {
        // it may have reached the agent before the error: never send it twice, say so instead
        took = 'unknown';
      }
      if (took !== 'idle') {
        line(rid, { kind: 'you', text, lane: a.lane, by });
        if (took === 'unknown') line(rid, { kind: 'notice', text: `Delivery to ${by} not confirmed. If it does not answer, send it again.`, lane: a.lane });
        return 'delivered';
      }
    }
    if (a.asked) {
      const it = r.items.find((i) => i.id === a.asked!.item);
      if (it && isOpen(it)) it.answered = { answer: 'reply', label: 'Send', comment: text, at: now(), by: 'you' };
      save(r);
      line(rid, { kind: 'you', text, lane: a.lane, by });
      answerAgent(rid, key, text);
      return 'sent';
    }
    if (live?.engine?.running.has(key)) throw new RunError(409, `${by} is in the middle of a turn and cannot take a message now. Try again in a moment.`);
    if (!a.sessionId || !a.sessionKey) throw new RunError(409, `${by} has no session yet.`);
    const agent = agentOf(r.agent);
    if (!agent?.stepMeta) throw new RunError(400, NEEDS_CLAUDE);
    const k = `${rid}:${key}`;
    if (asides.has(k)) throw new RunError(409, `${by} is answering your last message.`);
    const side: Live = live ?? { abort: new AbortController(), finished: Promise.resolve(), text: '', lastMessage: '', sub: new Map(), acp: new Map(), resolvers: new Map(), engine: { waits: new Map(), steers: new Map(), running: new Set() } };
    const p = runAgent(rid, agent, side, { key, step: a.step, agent: a.agent, prompt: a.prompt ?? '', ...(a.item !== undefined ? { item: a.item } : {}), fresh: false, say: text, aside: true })
      .catch(() => undefined)
      .finally(() => asides.delete(k));
    asides.set(k, p);
    return 'sent';
  }

  /** Turns an idle agent session takes outside a drive (the person wrote to it), by `<rid>:<key>`. */
  const asides = new Map<string, Promise<unknown>>();

  /**
   * Every run, or with `project` that project's runs plus the runs that belong to none, newest first.
   * With `q` (docs/runs-history.md §Search): only the runs it finds, each with where a word matched.
   */
  async function list(project?: string, q?: string): Promise<RunSummary[]> {
    init();
    let added = false;
    for (const r of store.list())
      if (!records.has(r.rid)) {
        records.set(r.rid, r);
        added = true;
      }
    if (added) for (const r of number([...records.values()])) save(r);
    // A finished run does not change: its cached view stands, with no fb.sh call.
    const out = await Promise.all(
      [...records.keys()].map((rid) => {
        const v = views.get(rid);
        if (v && FINISHED.has(v.state) && !lives.has(rid)) return v;
        return refresh(rid).catch(() => views.get(rid));
      }),
    );
    const query = parseQuery(q ?? '');
    const rows: RunSummary[] = [];
    for (const v of out) {
      if (!v || (project && v.project && v.project !== project) || !records.has(v.rid)) continue;
      const { steps: _s, items: _i, files: _f, lastEventAt: _l, lanes: _n, ...s } = v;
      if (isEmptyQuery(query)) {
        rows.push(s);
        continue;
      }
      const r = records.get(v.rid)!;
      const hit = matchRun(s, query, {
        ...(r.inputs ? { inputs: r.inputs } : {}),
        asked: r.items.map((i) => i.question),
        answers: r.items.flatMap((i) => (i.answered?.comment ? [i.answered.comment] : [])),
        transcript: () => store.lines(v.rid, 5000).map((l) => l.text),
      });
      if (hit) rows.push({ ...s, ...(hit.match ? { match: hit.match } : {}) });
    }
    return rows.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.rid.localeCompare(a.rid));
  }

  /** Hold a folder while a launch dresses and commits it, so no run starts or works in its checkout meanwhile. */
  function hold(folder: string): () => void {
    if (busy.has(folder)) throw new RunError(409, `Another run is working in ${basename(folder)}. Wait for it or stop it.`);
    busy.set(folder, '');
    return () => {
      if (busy.get(folder) === '') busy.delete(folder);
    };
  }

  async function start(folder: string, command: string, inputs: Record<string, unknown>, launch: LaunchMeta = {}): Promise<string> {
    init();
    const dir = known(folder);
    if (!dir) throw new RunError(400, 'That folder is not open to FlowBench. Add it in the Run dialog (Add a repo).');
    const m = readManifest(dir);
    if (!m) throw new RunError(400, `${basename(dir)} is not dressed with a FlowBench harness yet.`);
    const entry = m.entries.find((e) => e.command === command || e.command === `/${String(command).replace(/^\//, '')}`);
    if (!entry) throw new RunError(400, `${basename(dir)} has no command ${command}. It has ${m.entries.map((e) => e.command).join(', ') || 'none'}.`);
    const { agent, model } = o.agent();
    if (!agent.runMeta) throw new RunError(400, NEEDS_CLAUDE);
    const trig = m.workflows.find((w) => w.id === entry.workflow)?.steps.find((s) => s.id === entry.trigger);
    const ports = trig?.outputs ?? [];
    for (const p of ports) {
      const v = inputs?.[p.port];
      if (typeof v !== 'string' || !v.trim()) throw new RunError(400, `Write the ${p.artifact ?? p.port} first.`);
    }
    if (!launch.held) {
      if (busy.has(dir)) throw new RunError(409, `Another run is working in ${basename(dir)}. Wait for it or stop it.`);
      busy.set(dir, '');
    }
    // the workflow the engine walks: the launch's, else the one dressed into the repo, so a run started
    // without the app's dialog (MCP, POST /runs, a restart) is walked by the app too
    const definition = launch.definition ?? dressedDefinition(dir);
    let runId: string;
    let runDir = dir;
    try {
      const pre = launch.preflighted ? undefined : await fb(dir, preflightArgs(m, entry.workflow));
      if (pre && /^PREFLIGHT FAILED/.test(lastLine(pre.stdout))) throw new RunError(409, 'The harness check failed. Fix what it names, then start again.', pre.stdout + pre.stderr);
      // each run gets its own worktree (.work/run-wt/<id>) on its own branch, so runs go side by side
      const rs = await fb(dir, ['run-start', entry.command, '--new', '--worktree']);
      const id = rs.stdout.match(/^RUN (\S+)$/m)?.[1];
      if (!id) {
        const msg = fbMessage(rs.stderr) || fbMessage(rs.stdout);
        throw new RunError(409, /uncommitted change/.test(rs.stderr) ? 'Commit or stash your changes first: a run starts on its own branch.' : msg || 'The run could not start.', rs.stderr || rs.stdout);
      }
      runId = id;
      runDir = runWorktree(dir, id, rs.stdout.match(/^DIR (.+)$/m)?.[1]?.trim());
      if (launch.continues) {
        try {
          await launch.continues.prepare(id, runDir);
        } catch (e) {
          discardNew(dir, id, runDir);
          throw e;
        }
      }
      if (definition !== undefined) pinDefinition(dir, id, definition);
      for (const p of ports) {
        const rel = (p.path ?? `${p.port}.md`).replaceAll('{run}', id);
        const put = await fb(runDir, ['put', id, rel], String(inputs[p.port]));
        if (put.code !== 0) throw new RunError(409, fbMessage(put.stderr) || `Could not write ${rel}.`, put.stderr);
      }
    } finally {
      busy.delete(dir);
    }
    const rid = ridOf(dir, runId);
    const skill = m.workflows.find((w) => w.id === entry.workflow)?.skill || entry.skill;
    const r: RunRecord = {
      v: 1,
      rid,
      runId,
      folder: dir,
      dir: runDir,
      command: entry.command,
      skill,
      workflowId: entry.workflow,
      agent: agent.id,
      ...(model ? { model } : {}),
      startedAt: now(),
      items: [],
      ...(launch.project ? { project: launch.project } : {}),
      ...(launch.version !== undefined ? { version: launch.version } : {}),
      ...(launch.harnessHash ? { harnessHash: launch.harnessHash } : {}),
      inputs: keepInputs(inputs),
      ...(launch.restartOf ? { restartOf: launch.restartOf } : {}),
      ...(launch.continues ? { continues: launch.continues.rid } : {}),
    };
    const title = runTitle(r.inputs);
    if (title) r.title = title;
    // the app walks the run itself when it has the definition and the agent can run a step as a session
    if ((o.driver ? o.driver === 'engine' : useEngine()) && definition !== undefined && agent.stepMeta) r.driver = 'engine';
    records.set(rid, r);
    number([...records.values()]);
    save(r);
    if (launch.continues) {
      const x = rec(launch.continues.rid);
      x.continuedAs = rid;
      save(x);
      void refresh(x.rid).catch(() => undefined);
    }
    if (r.driver === 'engine') startDrive(rid);
    else startTurn(rid, launch.continues?.line2 ?? LINE2.first);
    return rid;
  }

  async function view(rid: string): Promise<{ run: RunView; lines: TranscriptLine[]; earlier?: Record<string, number>; talks: Talk[] }> {
    rec(rid);
    const { lines, earlier } = store.voices(rid);
    return { run: await refresh(rid), lines, ...(Object.keys(earlier).length ? { earlier } : {}), talks: talks.list(rid) };
  }

  async function answer(rid: string, itemIdArg: string, ans: string, comment?: string): Promise<void> {
    const r = rec(rid);
    const it = r.items.find((i) => i.id === itemIdArg);
    if (!it || !isOpen(it)) throw new RunError(409, 'That question is no longer open.');
    const opt = it.answers.find((a) => a.id === ans);
    if (!opt) throw new RunError(400, `Answer with one of: ${it.answers.map((a) => a.label).join(', ')}.`);
    const text = typeof comment === 'string' ? comment.trim() : '';
    if (opt.needsComment && !text) throw new RunError(400, 'Say what must change.');
    const mark = (x: RunRecord) => {
      const i = x.items.find((y) => y.id === it.id)!;
      i.answered = { answer: opt.id, label: opt.label, ...(text ? { comment: text } : {}), at: now(), by: 'you' };
      save(x);
    };
    const you = it.kind === 'question' ? text : `${opt.id}${text ? `, '${text}'` : ''}`;

    if (it.kind === 'permission') {
      const live = lives.get(rid);
      const resolve = live?.resolvers.get(it.id);
      if (!resolve) {
        it.expired = true;
        save(r);
        void refresh(rid).catch(() => undefined);
        throw new RunError(409, 'That question is no longer open.');
      }
      mark(r);
      line(rid, { kind: 'you', text: opt.label });
      resolve(opt.id);
      await refresh(rid);
      return;
    }
    if (it.kind === 'halt' && opt.id === 'abandon') {
      await abandon(rid, text, (x) => mark(x));
      line(rid, { kind: 'you', text: you });
      return;
    }
    if (r.driver === 'engine') {
      // no orchestrator: a gate is recorded and walked on, a halt retried, an agent's question answered in its own session
      if (it.kind === 'gate') {
        await answerGate(rid, it.key ?? '', opt.id, text || undefined);
        mark(rec(rid));
        line(rid, { kind: 'you', text: you });
      } else if (it.kind === 'halt') {
        await retryHalt(rid, it.key ?? '', text || undefined);
        mark(rec(rid));
        line(rid, { kind: 'you', text: you });
      } else {
        const key = it.lane ? keyOfLane(r, it.lane) : undefined;
        if (!key) throw new RunError(409, 'That question is no longer open.');
        mark(r);
        const a = r.engine!.agents[key]!;
        line(rid, { kind: 'you', text, lane: a.lane, by: voiceOf(key, a) });
        answerAgent(rid, key, text);
      }
      await refresh(rid);
      return;
    }
    const line2 =
      it.kind === 'gate' ? LINE2.gate(it.key ?? '', opt.id, text || undefined) : it.kind === 'halt' ? LINE2.retry(it.key ?? '', text || undefined) : it.lane && it.asks ? LINE2.agentReply(it.asks, it.question, text) : LINE2.reply(text);
    const live = lives.get(rid);
    if (live) {
      // The turn that asked is still ending: the answer goes with the next turn, and stays in the
      // record until a turn carries it (so a failed start does not lose it).
      live.pending = line2;
      r.pending = line2;
      mark(r);
    } else startTurn(rid, line2, mark);
    line(rid, { kind: 'you', text: you });
    await refresh(rid);
  }

  /**
   * A message from the person to the run's orchestrator session, at any time. Idle (needs you,
   * stopped): it starts a turn now. Working: it goes into the running turn when the agent takes a
   * message mid-turn (the orchestrator answers, then carries on: `delivered`); otherwise it goes
   * with the next turn (kept in the record, so Stop or a restart does not lose it), or with `now`
   * the turn is cut short and the next one carries it (the session keeps its context either way).
   */
  async function message(rid: string, textArg: unknown, nowArg?: unknown, laneArg?: unknown): Promise<'sent' | 'delivered' | 'queued' | 'interrupted'> {
    const text = typeof textArg === 'string' ? textArg.trim() : '';
    if (!text) throw new RunError(400, 'Write a message.');
    const v = await refresh(rid);
    if (v.state === 'done' || v.state === 'failed' || v.state === 'abandoned') throw new RunError(409, 'The run is finished.');
    if (rec(rid).driver === 'engine') return messageAgent(rid, text, typeof laneArg === 'string' && laneArg ? laneArg : undefined, nowArg);
    const lane = typeof laneArg === 'string' && laneArg ? v.lanes?.find((l) => l.id === laneArg) : undefined;
    if (typeof laneArg === 'string' && laneArg && !lane) throw new RunError(404, 'That agent is not in this run.');
    const n = lane?.key.match(/\.(\d+)$/)?.[1];
    const who = lane ? (n ? `${lane.who} · ${n}` : lane.who) : undefined;
    const line2 = lane ? LINE2.messageAbout(text, who!, lane.title) : LINE2.message(text);
    const you = who ? `To ${who}: ${text}` : text;
    const live = lives.get(rid);
    if (live && nowArg !== true && live.steer) {
      try {
        if ((await live.steer(LINE2.steer(text, who, lane?.title))) === 'injected') {
          line(rid, { kind: 'you', text: you });
          return 'delivered';
        }
      } catch {
        /* not taken: it goes with the next turn */
      }
    }
    const now2 = lives.get(rid);
    if (now2) {
      now2.pending = now2.pending ? `${now2.pending}\n${line2}` : line2;
      const r = rec(rid);
      r.pending = now2.pending; // kept: if the turn is stopped, Resume sends it
      save(r);
      line(rid, { kind: 'you', text: you });
      if (nowArg === true) {
        now2.abort.abort();
        return 'interrupted';
      }
      return 'queued';
    }
    const r = rec(rid);
    startTurn(rid, r.pending ? `${r.pending}\n${line2}` : line2);
    line(rid, { kind: 'you', text: you });
    return 'sent';
  }

  async function stop(rid: string): Promise<void> {
    rec(rid);
    const live = lives.get(rid);
    if (!live) throw new RunError(409, 'The run is not working.');
    delete live.pending;
    live.abort.abort();
    await live.finished;
    const r = rec(rid);
    if (r.pending) {
      r.note = 'Your message is kept: Resume sends it.';
      save(r);
      await refresh(rid).catch(() => undefined);
    }
  }

  async function resume(rid: string): Promise<void> {
    const v = await refresh(rid);
    if (v.state === 'running' || lives.has(rid)) throw new RunError(409, 'The run is working already.');
    if (v.state === 'done' || v.state === 'failed' || v.state === 'abandoned') throw new RunError(409, 'The run is finished.');
    if (rec(rid).driver === 'engine') startDrive(rid);
    else startTurn(rid, resumeLine(rec(rid)));
  }

  /** Resume's line 2: an answer no turn carried yet, else "Resume it." */
  function resumeLine(r: RunRecord): string {
    if (r.pending) return r.pending;
    const disk = readDisk(r.folder, r.runId);
    const u = untakenAnswers(r, disk.waits, disk.log)[0];
    if (!u?.item.answered) return LINE2.resume;
    const a = u.item.answered;
    return u.item.kind === 'gate' ? LINE2.gate(u.wait.key, a.answer, a.comment) : LINE2.retry(u.wait.key);
  }

  async function abandon(rid: string, reason: unknown, before?: (r: RunRecord) => void): Promise<void> {
    const r = rec(rid);
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (!why) throw new RunError(400, 'Say why the run is abandoned.');
    const live = lives.get(rid);
    if (live) {
      delete live.pending;
      live.abort.abort();
      await live.finished;
    }
    const res = await fb(fbAt(r), ['abandon', r.runId, why]);
    if (res.code !== 0) throw new RunError(409, fbMessage(res.stderr) || 'The run could not be abandoned.', res.stderr);
    const x = rec(rid);
    before?.(x);
    for (const i of x.items) if ((i.kind === 'question' || i.kind === 'permission') && isOpen(i)) i.expired = true;
    x.endedAt = now();
    save(x);
    await refresh(rid);
  }

  /**
   * Restart from scratch (docs/runs-history.md §Restart): a new run of the same workflow in the same
   * folder with the same inputs, on a new branch from the base. The old run stays in history, linked
   * both ways; when it was not finished it is stopped and abandoned once the new one has started.
   */
  async function restart(rid: string): Promise<string> {
    const old = rec(rid);
    const v = await refresh(rid);
    const live = lives.get(rid);
    if (live) {
      delete live.pending;
      live.abort.abort();
      await live.finished;
    }
    if (busy.has(old.folder)) throw new RunError(409, `Another run is working in ${basename(old.folder)}. Wait for it or stop it.`);
    const m = readManifest(old.folder);
    backfill(old, m);
    const inputs = old.inputs && Object.keys(old.inputs).length ? old.inputs : readInputs(m, old);
    // the new run takes the repo's harness: the old run's version is its version only when that is the same harness
    // (a record without a hash cannot tell: it keeps its label, as before)
    const same = !old.harnessHash || lockHarness(old.folder)?.hash === old.harnessHash;
    const nrid = await start(old.folder, old.command, inputs, {
      ...(old.project ? { project: old.project } : {}),
      ...(same && old.version !== undefined ? { version: old.version } : {}),
      ...(same && old.harnessHash ? { harnessHash: old.harnessHash } : {}),
      ...(same && pinnedDefinition(old.folder, old.runId) !== undefined ? { definition: pinnedDefinition(old.folder, old.runId) } : {}),
      restartOf: rid,
    });
    const x = rec(rid);
    x.restartedAs = nrid;
    save(x);
    if (!FINISHED.has(v.state)) {
      const res = await fb(x.folder, ['abandon', x.runId, `Restarted from scratch as ${rec(nrid).runId}`]);
      if (res.code === 0) {
        for (const i of x.items) if (isOpen(i)) i.expired = true;
        x.endedAt = now();
        save(x);
      }
    }
    views.delete(rid);
    await refresh(rid).catch(() => undefined);
    return nrid;
  }

  /** What Delete would remove (nothing is changed). */
  function planDelete(rid: string): DeletePlan {
    const r = rec(rid);
    const working = lives.has(rid) || busy.get(r.folder) === rid || talks.list(rid).some((t) => t.working) || [...asides.keys()].some((k) => k.startsWith(`${rid}:`));
    return deletePlan(r, { working, folderName: basename(r.folder) });
  }

  /**
   * Delete a run (docs/runs-history.md §Delete): its record, transcript and talks, its run files and
   * worktrees; its branches only with `branches` (they may hold the result, so they stay by default).
   */
  async function remove(rid: string, o: { branches?: unknown } = {}): Promise<DeleteResult> {
    const plan = planDelete(rid);
    if (plan.blocked) throw new RunError(409, plan.blocked);
    const r = rec(rid);
    if (o.branches === true && plan.keepBranches) throw new RunError(409, plan.keepBranches);
    const res = deleteOnDisk(r, plan, { branches: o.branches === true });
    store.remove(rid);
    records.delete(rid);
    views.delete(rid);
    lastSent.delete(rid);
    lastEvent.delete(rid);
    chains.delete(rid);
    for (const x of records.values()) {
      let changed = false;
      if (x.restartOf === rid) {
        delete x.restartOf;
        changed = true;
      }
      if (x.restartedAs === rid) {
        delete x.restartedAs;
        changed = true;
      }
      if (changed) {
        save(x);
        views.delete(x.rid);
      }
    }
    send({ type: 'removed', rid });
    return res;
  }

  /** A file inside the run's checkout as text, or a folder inside it as a listing (design §3.4). The
   *  run folder (`.work/…`) lives in the repo's main checkout, so a `.work/` path the run's worktree
   *  does not have is read from there. */
  function file(rid: string, path: unknown): string | FileListing {
    const r = rec(rid);
    if (typeof path !== 'string' || !path || isAbsolute(path) || /^[A-Za-z]:/.test(path) || path.split(/[\\/]/).some((p) => p === '..' || p.toLowerCase() === '.git')) {
      throw new RunError(400, 'Give a path inside the folder (no "..", not absolute, not under .git).');
    }
    let base = dirOf(r);
    if (base !== r.folder && (!existsSync(base) || (/^\.work[\\/]/.test(path) && !existsSync(join(base, path))))) base = r.folder;
    const root = realPath(base);
    const abs = realPath(join(base, path));
    if (!inside(root, abs)) throw new RunError(400, 'That file is outside the folder.');
    if (!existsSync(abs)) throw new RunError(404, 'There is no such file.');
    const st = statSync(abs);
    if (st.isDirectory()) return { ok: true, dir: true, files: listFolder(root, abs) };
    if (!st.isFile()) throw new RunError(404, 'There is no such file.');
    const buf = Buffer.alloc(Math.min(MAX_FILE, st.size));
    const fd = openSync(abs, 'r');
    try {
      readSync(fd, buf, 0, buf.length, 0);
    } finally {
      closeSync(fd);
    }
    return buf.toString('utf8');
  }

  const talks = createTalks({
    store,
    rec,
    save,
    refresh,
    send,
    lines: (rid) => store.lines(rid),
    answer,
    message: (rid, text) => message(rid, text),
    resume,
    ...(o.connect ? { connect: o.connect } : {}),
  });

  return {
    init,
    known,
    talks,
    hold,
    /** A launch or a run without its own worktree is working in the folder's checkout. */
    isBusy: (folder: string) => busy.has(folder),
    openIn,
    settle,
    /** Send an event to every stream (launch progress). */
    broadcast: send,
    recents: o.recents,
    repos: o.repos,
    agent: o.agent,
    fb,
    folders,
    list,
    start,
    view,
    /** One voice's earlier lines, before the `have` latest the reader holds. */
    earlier: (rid: string, lane: string, have: number) => {
      rec(rid);
      return store.earlier(rid, lane, have);
    },
    answer,
    stop,
    resume,
    message,
    abandon,
    restart,
    /** A run's record (throws 404). */
    record: rec,
    /** A turn of the run is in flight. */
    working: (rid: string) => lives.has(rid),
    planDelete,
    remove,
    file,
    refresh,
    subscribe(fn: (e: RunEvent) => void): () => void {
      streams.add(fn);
      return () => streams.delete(fn);
    },
    /** Resolves when no turn is in flight (tests). */
    async idle(): Promise<void> {
      while (lives.size || talks.busy() || asides.size) await Promise.all([...[...lives.values()].map((l) => l.finished), talks.idle(), ...asides.values()]);
      await Promise.all([...chains.values()]);
    },
    busyCount: () => lives.size,
  };
}

export type RunManager = ReturnType<typeof createRunManager>;
