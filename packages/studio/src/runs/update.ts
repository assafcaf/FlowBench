/**
 * Continue a run on a new workflow version (docs/runs-update.md): the disk side of carry.ts. Reads
 * the old run's state files and harness, and copies what carries over into the new run's folder.
 * The run folder layout is fb.sh's (docs/fb-sh-contract.md); nothing here writes the old run.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FileTree, Manifest } from '@flowbench/schema';
import { planCarry, stepKeyOf, type CarryPlan, type Side } from './carry.js';
import type { FbState } from './fb.js';
import { git } from './git.js';
import { isRendered } from './protocol.js';
import type { StepStatus } from './types.js';

const STATUSES = new Set(['start', 'done', 'failed', 'rejected', 'blocked', 'skip']);

const first = (p: string): string => {
  try {
    return readFileSync(p, 'utf8').split(/\r?\n/)[0]!.trim();
  } catch {
    return '';
  }
};
const names = (d: string, ext: string): string[] => {
  try {
    return readdirSync(d).filter((f) => f.endsWith(ext)).map((f) => f.slice(0, -ext.length));
  } catch {
    return [];
  }
};

/** A run's state as its files hold it (what `fb.sh state` prints, read without a shell). */
export function readStateFiles(runDir: string): { state: FbState; targets: Record<string, string> } {
  const state: FbState = { steps: {}, gates: {}, loops: {}, retries: [], waits: [] };
  for (const k of names(join(runDir, 'steps'), '.status')) {
    const v = first(join(runDir, 'steps', `${k}.status`));
    if (STATUSES.has(v)) state.steps[k] = v as StepStatus;
  }
  for (const k of names(join(runDir, 'gates'), '.decision')) state.gates[k] = { decision: first(join(runDir, 'gates', `${k}.decision`)) };
  const targets: Record<string, string> = {};
  for (const k of names(join(runDir, 'loops'), '.count')) {
    state.loops[k] = Number(first(join(runDir, 'loops', `${k}.count`))) || 0;
    const t = first(join(runDir, 'loops', `${k}.target`));
    if (t) targets[k] = t;
  }
  const env = (() => {
    try {
      return readFileSync(join(runDir, 'run.env'), 'utf8');
    } catch {
      return '';
    }
  })();
  const br = env.match(/^branch=(.+)$/m)?.[1]?.trim();
  if (br) state.branch = br;
  return { state, targets };
}

/** The harness a checkout holds, as carry.ts compares it. */
export function checkoutSide(dir: string): Side | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, '.flowbench', 'manifest.json'), 'utf8')) as Manifest;
    if (!Array.isArray(manifest?.workflows)) return undefined;
    return {
      manifest,
      file: (p) => {
        // the app renders its own text over the orchestration files at run time (skip-worktree):
        // the harness the run was dressed with is the committed one
        if (isRendered(p)) {
          const r = git(dir, ['show', `HEAD:${p}`]);
          if (r.code === 0) return r.stdout;
        }
        try {
          return readFileSync(join(dir, p), 'utf8');
        } catch {
          return undefined;
        }
      },
    };
  } catch {
    return undefined;
  }
}

/** The harness a compile made, as carry.ts compares it. */
export function treeSide(tree: FileTree, manifest: Manifest): Side {
  const by = new Map(tree.files.filter((f) => f.target).map((f) => [f.target!, f.content]));
  return { manifest, file: (p) => by.get(p) };
}

export function planFromDisk(o: { oldDir: string; oldRunDir: string; next: Side; root: string; force?: string[] }): CarryPlan | undefined {
  const old = checkoutSide(o.oldDir);
  if (!old) return undefined;
  const { state, targets } = readStateFiles(o.oldRunDir);
  return planCarry({ old, next: o.next, root: o.root, state, targets, ...(o.force ? { force: o.force } : {}) });
}

/** fb.sh's own files in a run folder: not the run's work, never copied as such. */
const INTERNAL = new Set(['run.env', 'log.md', 'steps', 'loops', 'gates', 'waits', 'checks', 'seq', 'halted', 'abandoned', 'integrated', 'output', 'sessions', 'channel.md']);

/**
 * Copy what carries over from `from` (the old run folder) into `to` (the new one): the kept steps'
 * statuses and gate answers, their checks, the loop counters whose target carries, every loop's
 * feedback, the attempt numbers (so no report is overwritten), the channel, and the run's own
 * files (artifacts, reports), never over a file the new run wrote already (its input).
 */
export function carryState(from: string, to: string, plan: Pick<CarryPlan, 'keys' | 'loops'>): number {
  const keys = new Set(plan.keys);
  const copy = (sub: string, file: string) => {
    const a = join(from, sub, file);
    if (!existsSync(a)) return;
    mkdirSync(join(to, sub), { recursive: true });
    copyFileSync(a, join(to, sub, file));
  };
  for (const k of keys) {
    copy('steps', `${k}.status`);
    copy('gates', `${k}.decision`);
    copy('gates', `${k}.comment`);
  }
  try {
    for (const f of readdirSync(join(from, 'checks'))) if (keys.has(stepKeyOf(f.replace(/\.status$/, '')))) copy('checks', f);
  } catch {
    /* no checks */
  }
  for (const l of plan.loops) for (const ext of ['count', 'max', 'target']) copy('loops', `${l}.${ext}`);
  if (existsSync(join(from, 'loops'))) for (const f of readdirSync(join(from, 'loops')).filter((n) => n.endsWith('.feedback'))) copy('loops', f);
  if (existsSync(join(from, 'seq'))) cpSync(join(from, 'seq'), join(to, 'seq'), { recursive: true, force: true });
  if (existsSync(join(from, 'channel.md'))) copyFileSync(join(from, 'channel.md'), join(to, 'channel.md'));
  for (const name of readdirSync(from)) {
    if (INTERNAL.has(name) || existsSync(join(to, name))) continue;
    const st = statSync(join(from, name));
    if (st.isDirectory()) cpSync(join(from, name), join(to, name), { recursive: true, force: false, errorOnExist: false });
    else copyFileSync(join(from, name), join(to, name));
  }
  return keys.size;
}

/**
 * Copy the records a harness keeps in git under the run's id (a script's `refs/<anything>/<run>[/…]`,
 * e.g. a saved spec or plan) to the same names under the new run's id: the run's files carry over
 * in its folder, and these are the run's files kept in the repo. A record that named the old
 * branch's last commit names the new branch's head (the old work plus the merge). Branches, tags
 * and remotes are not records; a name the new run has already is left alone. Returns the count.
 */
export function carryRefs(repo: string, oldId: string, newId: string, move?: { from: string; to: string }): number {
  const r = git(repo, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/']);
  if (r.code !== 0) return 0;
  const have = new Set(r.stdout.split('\n').map((l) => l.split(' ')[0]));
  let n = 0;
  for (const line of r.stdout.split('\n')) {
    const [name, id] = line.trim().split(' ');
    if (!name || !id || /^refs\/(heads|tags|remotes|stash)(\/|$)/.test(name)) continue;
    const parts = name.split('/');
    // whole segments only: a child run's id starts with its parent's
    if (!parts.includes(oldId)) continue;
    const to = parts.map((s) => (s === oldId ? newId : s)).join('/');
    if (have.has(to)) continue;
    const at = move && id === move.from ? move.to : id;
    if (git(repo, ['update-ref', to, at]).code === 0) n++;
  }
  return n;
}

/** Merge the old run's branch into the new run's checkout, so the work it committed comes along; a conflict aborts and throws. */
export function mergeOldWork(runDir: string, branch: string, message: string): { ok: true } | { ok: false; output: string } {
  const r = git(runDir, ['merge', '--no-ff', '--no-edit', '-m', message, branch]);
  if (r.code === 0) return { ok: true };
  git(runDir, ['merge', '--abort']);
  return { ok: false, output: (r.stdout + r.stderr).trim() };
}
