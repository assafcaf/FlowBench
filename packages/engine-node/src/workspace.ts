/**
 * The workspace worker: files and git for one run, one git move at a time (docs/engine-spec.md §5).
 *
 * A run works only in a folder the engine owns (ADR-0022, docs/engine-service-spec.md ES16): its
 * checkout on the run branch in `checkout`, its run files (what a plan names `.work/runs/<run>/…`)
 * in `files`, which is that very folder of the checkout (W1), and one worktree per instance attempt
 * under `worktrees`. Nothing is written into the
 * person's own working folder. A plan path that names the run's files means `files`, wherever the
 * agent works; in the checkout and in every worktree `.work/runs/<run>` is a link to them, so a
 * prompt and a script's arguments name them exactly as the workflow wrote them (ADR-0035, W16).
 *
 * Nothing here guesses: a git command that fails, a file that cannot be read for any reason but
 * its absence, or a folder that is not there, is an error naming what failed (standard R6).
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, promises as fsp, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Author, DRESS_LIMITS, RUN_LAYOUT, type EffectInput, type EffectResult, type Head, type OffBranch, type RunFilesTracked, type RunLayout, type WorktreeStand } from '@flowbench/contracts';
import { asError, settle, unlessAbsent } from './fail.js';
import { git as machineGit, gitOk, gitSaid, type Git } from './git.js';
import { holdBranch, holdRunFiles, named, offBranchOf, runFilesOn } from './runfiles.js';

export interface RunPlace {
  runId: string;
  /** The run's own files: what the plan names `.work/runs/<run>/…`. */
  files: string;
  /** The run checkout, on the run branch. */
  checkout: string;
  /** Where each instance attempt's worktree is made. */
  worktrees: string;
  /** The commit the run is pinned to (the person's commit it started from); what the run committed is counted from here. */
  base: string;
  /**
   * The run's harness (ADR-0048, ADR-0056): the dress effects laid over the checkout and every
   * worktree made from it, never committed. Absent for a run started before ADR-0048 (its base
   * held its harness).
   */
  overlay?: readonly DressEffect[];
  /**
   * The run branch the checkout must be on (ADR-0049 amendment 3), as the run is pinned to it.
   * Absent only for a place found to read its files (`runPlaceIn` with none); then nothing is held.
   */
  branch?: string;
}

/**
 * Where a run's own folder is in the engine's data folder (ADR-0049). Layout 3: `places/<id>`, an id
 * from the run's id that names neither `runs/` nor the run, so no absolute path an agent sees
 * shares a segment with a plan path (`.work/runs/<run>/…`): real agents spliced the two where they
 * met (QA 2026-12-06). Layouts 2 and before: `runs/<run>`, where those runs already are.
 */
export function runFolder(dataDir: string, runId: string, layout: RunLayout | undefined): string {
  return layout === RUN_LAYOUT ? join(dataDir, 'places', createHash('sha256').update(runId).digest('hex').slice(0, PLACE_ID_HEX)) : join(dataDir, 'runs', runId);
}
/** 48 bits: two runs of one engine meeting in one folder would be refused (the checkout is on another branch), never mixed. */
const PLACE_ID_HEX = 12;
/** How many uncommitted files a refused `rebranch` names in its words; the rest are counted. */
const SAID_FILES = 3;

/** The layout of a run's own folder (ADR-0022): `<dir>/checkout`, `<dir>/wt`, and before layout 2 `<dir>/files`. */
export function runPlaceIn(dir: string, runId: string, base: string, layout: RunLayout | undefined, overlay?: readonly DressEffect[], branch?: string): RunPlace {
  const checkout = join(dir, 'checkout');
  // ADR-0049: the run's files live in the run checkout, exactly where the plan names them (W1): an
  // agent there sees one folder, its own, and no second folder whose path it could join a plan path
  // onto. A run started before (its RunStarted names no layout) keeps its `files/` folder beside the checkout.
  return { runId, files: layout !== undefined ? join(checkout, '.work', 'runs', runId) : join(dir, 'files'), checkout, worktrees: join(dir, 'wt'), base, ...(overlay !== undefined ? { overlay } : {}), ...(branch !== undefined ? { branch } : {}) };
}

/** Whether the run's files are inside its checkout (every run made since 2026-12-06), so an agent needs no folder of its own for them. */
export const filesInCheckout = (place: RunPlace): boolean => {
  const rel = relative(place.checkout, place.files);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

/**
 * Make the run's own folder from the repository's clone (ADR-0022, ADR-0054): the checkout is a git
 * worktree of `clone` on `branch`, started at `base`. Asked again (a restart), it answers the
 * folder already made after proving it is on `branch`. A `branch` that already exists in the clone
 * is taken only when it points at `base` (a start cut off by a crash); any other is refused, so a
 * run never takes over someone's branch. A checkout made here gets the run's `overlay` laid over it.
 */
export async function makeRunPlace(clone: string, dir: string, runId: string, pin: { base: string; branch: string; layout: RunLayout | undefined; overlay?: readonly DressEffect[] | undefined }, git: Git = machineGit): Promise<RunPlace> {
  const place = runPlaceIn(dir, runId, pin.base, pin.layout, pin.overlay, pin.branch);
  if (existsSync(place.checkout)) {
    const on = (await gitOk(git, place.checkout, ['rev-parse', '--abbrev-ref', 'HEAD'], `Could not read the branch of ${place.checkout}`)).trim();
    if (on !== pin.branch) throw new Error(`${place.checkout} is there but is on ${on}, not the run branch ${pin.branch}.`);
    return place;
  }
  if (!existsSync(clone)) throw new Error(`The repository clone ${clone} is not there.`);
  const full = (await gitOk(git, clone, ['rev-parse', '--verify', '--quiet', `${pin.base}^{commit}`], `The clone ${clone} has no commit ${pin.base}`)).trim();
  if (full !== pin.base) throw new Error(`The clone ${clone} names ${pin.base} as ${full}; a run starts only from a full commit id.`);
  mkdirSync(dir, { recursive: true });
  const had = await git(clone, ['rev-parse', '--verify', '--quiet', `refs/heads/${pin.branch}`]);
  if (had.code === 0) {
    const at = had.stdout.trim();
    if (at !== pin.base) throw new Error(`The branch ${pin.branch} already exists in ${clone} and has moved from ${pin.base}. Pick another run branch.`);
    await gitOk(git, clone, ['worktree', 'add', place.checkout, pin.branch], `Could not check out ${pin.branch} for run ${runId}`);
  } else if (had.code === 1) {
    await gitOk(git, clone, ['worktree', 'add', '-b', pin.branch, place.checkout, pin.base], `Could not make the run branch ${pin.branch} for run ${runId}`);
  } else throw new Error(`Could not tell whether ${clone} has a branch ${pin.branch}: ${gitSaid(had)}`);
  mkdirSync(place.files, { recursive: true });
  if (pin.overlay !== undefined) {
    // the engine's own clone: the run's files (.work/, the platform's) are never the run's work, in any worktree of it
    await exclude(place.checkout, ['/.work/'], git);
    await layOverlay(place.checkout, pin.overlay, git);
  }
  return place;
}

/** A change the compiler's dress plan asks for (contracts `Effect`, ADR-0014): the applier decides nothing. */
export type DressEffect = { op: 'write'; path: string; content: string; mode: 'exec' | 'plain' | 'keep' } | { op: 'remove'; path: string } | { op: 'removeTree'; path: string };

/**
 * Where a dress effect's path is in `root`: never in `.git`, never outside `root` (also through a
 * link the repository holds), else an error naming it (SE4).
 */
function inside(root: string, path: string): string {
  const parts = path.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..') || isAbsolute(path) || path.includes('\\')) throw new Error(`The dress names ${JSON.stringify(path)}, which is not a path inside the repository.`);
  if (parts[0]?.toLowerCase() === '.git') throw new Error(`The dress names ${path}, inside git's own folder.`);
  const abs = join(root, ...parts);
  // the nearest folder that exists on the way must be inside the root as the disk resolves it
  let at = dirname(abs);
  while (!existsSync(at)) at = dirname(at);
  const real = realpathSync.native(at);
  const top = realpathSync.native(root);
  const rel = relative(top, real);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`The dress names ${path}, which leads outside the run's checkout through a link.`);
  return abs;
}

/** Remove the folders `from` up to `root` that are empty now (the contract's rule after a removal). */
function pruneEmpty(root: string, from: string): void {
  for (let at = from; at !== root && relative(root, at) !== '' && !relative(root, at).startsWith('..'); at = dirname(at)) {
    const entries = unlessAbsent(() => readdirSync(at));
    if (entries === undefined) continue;
    if (entries.length > 0) return;
    rmSync(at, { recursive: true });
  }
}

/** Apply a dress plan's effects in `root`, in order (contracts `Effect`): each write whole (a side file, then a rename), each mode as said. */
export function applyEffects(root: string, effects: readonly DressEffect[]): void {
  for (const e of effects) {
    const abs = inside(root, e.path);
    switch (e.op) {
      case 'write': {
        const had = unlessAbsent(() => statSync(abs));
        if (had?.isDirectory() === true) throw new Error(`The dress writes ${e.path}, and the repository has a folder there.`);
        const mode = e.mode === 'exec' ? 0o755 : e.mode === 'plain' ? 0o644 : had !== undefined ? had.mode & 0o777 : 0o644;
        writeIfChanged(abs, e.content, mode, true);
        break;
      }
      case 'remove':
        rmSync(abs, { force: true });
        pruneEmpty(root, dirname(abs));
        break;
      case 'removeTree':
        rmSync(abs, { recursive: true, force: true });
        pruneEmpty(root, dirname(abs));
        break;
    }
  }
}

/** A path as a line of a git exclude file that names exactly it, from the repository's top. */
function excludeLine(path: string): string {
  return `/${path.replace(/[\\*?[\]!# ]/g, (c) => `\\${c}`)}`;
}

/**
 * Lay the run's harness over `dir`, the run checkout or a worktree of it (ADR-0048 item 2, as
 * amended): apply the dress `effects`, then hide them from git, so no `git add -A` (the engine's or
 * a workflow's) ever stages them and the run's history never holds the harness. A tracked file the
 * dress writes or removes is marked skip-worktree in this worktree's index; a file it adds is named
 * in the clone's own exclude file (`info/exclude` of the common git folder: the engine's clone, so
 * every worktree of it). Asked again for the same `dir`, it does the same again.
 */
export async function layOverlay(dir: string, effects: readonly DressEffect[], git: Git = machineGit): Promise<void> {
  if (effects.length === 0) return;
  const paths = [...new Set(effects.map((e) => e.path))];
  // what the index holds under each path, before anything changes on disk
  const tracked = (await gitOk(git, dir, ['ls-files', '-z', '--', ...paths.map((p) => `:(literal)${p}`)], `Could not read what ${dir} tracks`)).split('\0').filter(Boolean);
  applyEffects(dir, effects);
  const known = new Set(tracked);
  const added = effects.flatMap((e) => (e.op === 'write' && !known.has(e.path) ? [e.path] : []));
  for (let i = 0; i < tracked.length; i += 200) await gitOk(git, dir, ['update-index', '--skip-worktree', '--', ...tracked.slice(i, i + 200)], `Could not hide the harness's changes from git in ${dir}`);
  if (added.length > 0) await exclude(dir, added.map(excludeLine), git);
}

/** Name `lines` in the exclude file of `dir`'s common git folder (the engine's clone), each once. */
async function exclude(dir: string, lines: readonly string[], git: Git): Promise<void> {
  const common = (await gitOk(git, dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'], `Could not find the git folder of ${dir}`)).trim();
  const file = join(common, 'info', 'exclude');
  const had = unlessAbsent(() => readFileSync(file, 'utf8')) ?? '';
  const have = new Set(had.split(/\r?\n/));
  const more = [...new Set(lines)].filter((l) => !have.has(l));
  if (more.length === 0) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${had}${had === '' || had.endsWith('\n') ? '' : '\n'}${more.join('\n')}\n`);
}

/**
 * Remove a run's own folder (ES26): its files, its checkout and its worktrees, then the clone's
 * record of those worktrees. `branches` are deleted from the clone only when named (the person
 * chose to); a branch git will not delete is an error naming it and what git said, and the run's
 * log is then kept, so the delete can be asked again. `clone` is undefined when this engine has no
 * clone of the run's repository: the folder still goes, and a branch asked for is refused.
 * Answers whether there was a folder and the branches deleted.
 */
export async function removeRunPlace(clone: string | undefined, dir: string, branches: readonly string[], git: Git = machineGit): Promise<{ files: boolean; branches: string[] }> {
  if (clone === undefined && branches.length > 0) throw new Error(`This engine has no clone of the run's repository, so it cannot delete its branches (${branches.join(', ')}). Delete the run keeping its branches.`);
  const files = existsSync(dir);
  // not blocking the engine while a large checkout goes
  await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  if (clone === undefined || !existsSync(clone)) return { files, branches: [] };
  await gitOk(git, clone, ['worktree', 'prune'], `Could not forget the run's worktrees in ${clone}`);
  const deleted: string[] = [];
  for (const b of branches) {
    const had = await git(clone, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]);
    if (had.code === 1) continue;
    if (had.code !== 0) throw new Error(`Could not tell whether ${clone} has a branch ${b}: ${gitSaid(had)}`);
    await gitOk(git, clone, ['branch', '-D', '--', b], `Could not delete the branch ${b}`);
    deleted.push(b);
  }
  return { files, branches: deleted };
}

/**
 * The items of a list file (assumption W6): a JSON array when the file is one, else the lines
 * that match `match`, else markdown list lines. A `match` that is not a valid regular expression
 * is an error, never ignored.
 */
export function itemsIn(text: string, match?: string, max = Number.POSITIVE_INFINITY): string[] {
  // one more than the most is enough for the engine to say the list is too long (B3); reading stops there
  const room = max + 1;
  const t = text.trim();
  if (match === undefined && t.startsWith('[')) {
    let a: unknown;
    try {
      a = JSON.parse(t);
    } catch {
      a = undefined; // a list that starts with "[" but is not JSON is read as lines
    }
    if (Array.isArray(a)) return a.slice(0, room).map((x) => (typeof x === 'string' ? x : JSON.stringify(x)));
  }
  let rx = /^\s*(?:[-*+]|\d+[.)])\s+\S/;
  if (match !== undefined) {
    try {
      rx = new RegExp(match);
    } catch (e) {
      throw new Error(`The item pattern ${match} is not a valid regular expression: ${asError(e).message}`, { cause: e });
    }
  }
  const items: string[] = [];
  for (const l of text.split(/\r?\n/)) {
    if (items.length >= room) break;
    if (rx.test(l)) items.push(l.trim());
  }
  return items;
}

/**
 * A file's content hash; null when no file is there (a folder is not a file). An empty file has a
 * hash like any other: it is written (assumption E4, ADR-0051). Whether empty is acceptable is the
 * artifact type's own structure check, never this one.
 */
export function hashOf(abs: string): string | null {
  return (
    unlessAbsent(() => {
      const st = statSync(abs);
      return st.isFile() ? createHash('sha256').update(readFileSync(abs)).digest('hex') : null;
    }) ?? null
  );
}

/**
 * Commit everything in a folder (the engine never asks an agent to commit) and say its branch.
 * Commits are the repository's own: its configured identity. With none, git's error is the answer (W3).
 */
/**
 * The paths `git status --porcelain -z` names: one entry per path, `XY path`, and a rename or copy
 * followed by the path it came from, which is not a change of its own.
 */
export function changedPaths(z: string): string[] {
  const parts = z.split('\0');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i] ?? '';
    if (e.length < 4) continue;
    out.push(e.slice(3));
    if (e[0] === 'R' || e[0] === 'C') i++;
  }
  return out;
}

export async function commitAll(dir: string, message: string, git: Git = machineGit): Promise<string | null> {
  await gitOk(git, dir, ['add', '-A'], `Could not stage the work in ${dir}`);
  // `.work/` is the platform's own folder in every checkout (the link to the run's files, the run
  // kit), never the work, also in a repository that does not ignore it: it goes back to what HEAD has
  await gitOk(git, dir, ['reset', '-q', '--', '.work'], `Could not keep .work/ out of the commit in ${dir}`);
  // `diff --quiet` answers by its exit code: 0 nothing staged, 1 something staged; anything else is a failure
  const staged = await git(dir, ['diff', '--cached', '--quiet']);
  if (staged.code === 1) await gitOk(git, dir, ['commit', '-q', '-m', message], `Could not commit in ${dir}`);
  else if (staged.code !== 0) throw new Error(`Could not read what is staged in ${dir}: ${gitSaid(staged)}`);
  const b = (await gitOk(git, dir, ['rev-parse', '--abbrev-ref', 'HEAD'], `Could not read the branch of ${dir}`)).trim();
  return b && b !== 'HEAD' ? b : null;
}

/** The run kit (ADR-0035): what a harness's `.flowbench/bin/fb.sh` hands its calls to in an engine run. */
export const RUN_KIT_SH = join(import.meta.dirname, 'run-kit.sh');
/** Where the run kit sits in the run checkout and in each worktree of the run: where the harness's entry point looks first. */
export const RUN_KIT_PATH = '.work/engine/fb.sh';

/**
 * The committer of a person's commit of a run's work: FlowBench, at an address that can never reach
 * anyone (`.invalid` is reserved, RFC 2606). An empty address is handled badly by git tools and hosts.
 */
export const COMMITTER = { name: 'FlowBench', email: 'noreply@flowbench.invalid' } as const;

/** What the run kit is told of its run, in the run's own files (`run.env`): `key=value` lines. */
export interface RunFacts {
  repo: string;
  branch: string;
  /** The full commit id the run starts from. */
  base: string;
  /** The branch the base was taken from, when there was one. */
  baseRef?: string | undefined;
}

/** Whether two paths are one folder (followed through links): by device and file id, so a short (8.3) or long Windows name, a link and its target all agree. */
function sameFolder(a: string, b: string): boolean {
  const x = unlessAbsent(() => statSync(a, { bigint: true }));
  const y = unlessAbsent(() => statSync(b, { bigint: true }));
  return x !== undefined && y !== undefined && x.dev === y.dev && x.ino === y.ino;
}

/** Write `text` to `file` unless it holds it already (a side file, then a rename: a reader never sees half); `always` sets `mode` on a file that holds it too. */
function writeIfChanged(file: string, text: string, mode?: number, always = false): void {
  const had = unlessAbsent(() => readFileSync(file, 'utf8'));
  if (had === text) {
    if (always && mode !== undefined) chmodSync(file, mode);
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${String(process.pid)}.tmp`;
  writeFileSync(tmp, text);
  if (mode !== undefined) chmodSync(tmp, mode);
  renameSync(tmp, file);
}

export class Workspace {
  private queue: Promise<unknown> = Promise.resolve();
  /** The signal of the git move under way (moves are one at a time, see `one`). */
  private current: AbortSignal | undefined;
  /** Git as the moves run it: ended when the move's effect is given up. */
  private readonly git: Git;
  /** The run kit's text, once `prepareKit` gave it: put in every folder of the run (`putKit`). */
  private kit: string | undefined;

  /** `git`: what runs git (this machine's, bounded by GIT_TIMEOUT_MS, unless a test stands in for it). */
  constructor(
    readonly place: RunPlace,
    git: Git = machineGit,
  ) {
    this.git = (cwd, args) => git(cwd, args, this.current);
    if (!existsSync(place.checkout)) throw new Error(`The run checkout ${place.checkout} is not there.`);
    mkdirSync(place.files, { recursive: true });
  }

  /** The run's own files, as a path prefix in plans and briefs. */
  get runRel(): string {
    return `.work/runs/${this.place.runId}/`;
  }

  /**
   * `.work/runs/<run>` in `dir` (the run checkout, or a worktree of it) as a link to the run's own
   * files (ADR-0035), so a path the workflow writes as `.work/runs/<run>/…` names the same file from
   * every folder a step works in, exactly as written. Asked again, it proves the link is that one;
   * anything else there is an error naming it. A junction on Windows (no rights needed), a symbolic
   * link elsewhere.
   */
  linkRunFiles(dir: string, o: { adopt?: boolean } = {}): void {
    this.putKit(dir);
    // ADR-0049: `.work/` is the platform's own folder: ignored in the folder itself, so no commit
    // takes it (git reads no exclude file of a linked worktree's own); a repository's own file stays
    const ignore = join(dir, '.work', '.gitignore');
    if (!existsSync(ignore)) {
      mkdirSync(dirname(ignore), { recursive: true });
      writeFileSync(ignore, '*\n');
    }
    const at = join(dir, '.work', 'runs', this.place.runId);
    const st = unlessAbsent(() => lstatSync(at));
    if (st !== undefined) {
      // the link made before, or the run's files themselves (a layout that keeps them in the checkout)
      if ((st.isSymbolicLink() || st.isDirectory()) && sameFolder(at, this.place.files)) return;
      if (!o.adopt || !st.isDirectory()) throw new Error(`${at} is there but is not the link to run ${this.place.runId}'s files (${this.place.files}). Move it away; a run's files are the engine's.`);
      this.adopt(at);
    }
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(resolve(this.place.files), at, 'junction');
  }

  /**
   * The run kit in a folder of the run (QA P15-5): `.work/engine/fb.sh` and `run.env` beside it
   * (`run=<id>`, `root=<run checkout>`), so the kit finds its run by where it sits. No engine
   * variable reaches a process the workflow defines; this is how the platform's own helper knows
   * its run instead.
   */
  private putKit(dir: string): void {
    if (this.kit === undefined) return;
    const at = join(dir, ...RUN_KIT_PATH.split('/'));
    writeIfChanged(at, this.kit, 0o755);
    writeIfChanged(join(dirname(at), 'run.env'), `run=${this.place.runId}\nroot=${resolve(this.place.checkout)}\n`);
  }

  /**
   * Run files an agent wrote under `.work/runs/<run>` in a worktree that had no link yet (one the
   * workflow made during the turn): each file the run's files do not have moves there, so it is
   * read where the plan names it. A file the run's files already have stays where it was written,
   * in the folder kept beside the link as `<run>.unlinked`; nothing is overwritten.
   */
  private adopt(at: string): void {
    const walk = (from: string, to: string): boolean => {
      let left = false;
      for (const d of readdirSync(from, { withFileTypes: true })) {
        const src = join(from, d.name);
        const dst = join(to, d.name);
        if (d.isDirectory()) {
          if (walk(src, dst)) left = true;
          else rmSync(src, { recursive: true });
        } else if (existsSync(dst)) left = true;
        else {
          mkdirSync(to, { recursive: true });
          renameSync(src, dst);
        }
      }
      return left;
    };
    if (walk(at, this.place.files)) renameSync(at, `${at}.unlinked-${String(Date.now())}`);
    else rmSync(at, { recursive: true });
  }

  /**
   * The link to the run's files in every git worktree of the run that lies in the run's folders
   * (ADR-0035, ADR-0042): the engine's own, and any the workflow makes itself (a script that checks
   * out a task in a worktree of its own), so `.work/runs/<run>/…` names the run's files from every
   * folder an agent works in. Run files written there before the link existed are taken in
   * (`adopt`). A worktree outside the run's folders (the person's clone, another run) is left alone.
   */
  linkWorktrees(signal?: AbortSignal): Promise<void> {
    return this.one(async () => {
      const list = await gitOk(this.git, this.place.checkout, ['worktree', 'list', '--porcelain'], `Could not list the worktrees of ${this.place.checkout}`);
      // git names a worktree by its long path (`C:/Users/runneradmin/…`), a temp folder may hold a short one
      // (`RUNNER~1`): the native realpath resolves both to one name; Windows paths compare without case
      const real = (p: string) => unlessAbsent(() => realpathSync.native(p));
      const key = (p: string) => (sep === '\\' ? p.toLowerCase() : p);
      const roots = [this.place.checkout, this.place.worktrees].map(real).filter((p): p is string => p !== undefined);
      for (const line of list.split(/\r?\n/)) {
        if (!line.startsWith('worktree ')) continue;
        const dir = real(line.slice('worktree '.length));
        if (dir === undefined || !roots.some((r) => key(dir) === key(r) || key(dir).startsWith(key(r) + sep))) continue;
        this.linkRunFiles(dir, { adopt: true });
      }
    }, signal);
  }

  /**
   * Put the run kit in the run checkout (ADR-0035): the kit at RUN_KIT_PATH, the run's facts in its
   * own files (`run.env`: run, repo, branch, base), and the link to those files. Done before the
   * run's first effect and again after a restart; each part is written only when it changed.
   */
  prepareKit(kit: string, facts: RunFacts): void {
    this.kit = kit;
    for (const [k, v] of [['repo', facts.repo], ['branch', facts.branch], ['base', facts.base], ['base ref', facts.baseRef ?? '']] as const) if (/[\r\n]/.test(v)) throw new Error(`The run's ${k} holds a line break: ${JSON.stringify(v)}.`);
    // the harness contract (docs/fb-sh-contract.md): base= is the branch the run started from (the
    // commit itself when it started on none), base_commit= the commit id the run is pinned to, and
    // base_branch= that branch or nothing (ADR-0059: fb.sh base, fb.sh base --branch)
    writeIfChanged(join(this.place.files, 'run.env'), `run=${this.place.runId}\nrepo=${facts.repo}\nbranch=${facts.branch}\nbase=${facts.baseRef ?? facts.base}\nbase_commit=${facts.base}\nbase_branch=${facts.baseRef ?? ''}\n`);
    this.linkRunFiles(this.place.checkout);
  }

  /**
   * Put a run's repository settings into the harness files an agent reads (ADR-0041), in `cwd`
   * (the run checkout or a worktree): each `{param:<name>}` the values name becomes its value,
   * exactly where the workflow wrote it, and nothing else changes. A file that is not there is
   * skipped. The filled files are marked skip-worktree, so no commit of the run takes them: the
   * run's branch keeps the harness as dressed. One git move at a time, like the others.
   */
  fill(cwd: string, files: readonly string[], params: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<void> {
    return this.one(async () => {
      for (const f of files) {
        const abs = this.where(f, cwd);
        const had = unlessAbsent(() => readFileSync(abs, 'utf8'));
        if (had === undefined) continue;
        const text = had.replace(/\{param:([A-Za-z0-9_-]+)\}/g, (whole, name: string) => (Object.hasOwn(params, name) ? (params[name] ?? '') : whole));
        if (text === had) continue;
        const rel = relative(cwd, abs).split(sep).join('/');
        const tracked = (await gitOk(this.git, cwd, ['ls-files', '--', rel], `Could not read whether ${rel} is in git in ${cwd}`)).trim() !== '';
        writeIfChanged(abs, text);
        if (tracked) await gitOk(this.git, cwd, ['update-index', '--skip-worktree', '--', rel], `Could not keep ${rel} out of the run's commits in ${cwd}`);
      }
    }, signal);
  }

  /**
   * Where a plan path is: the run's own files when it names them (`.work/runs/<run>/…`), anything
   * else where the work happens. Never outside them, and never another run's files (W1).
   */
  where(p: string, cwd?: string): string {
    if (cwd !== undefined && !existsSync(cwd)) throw new Error(`The folder ${cwd} is not there.`);
    const norm = p.replace(/\\/g, '/').replace(/^\.\//, '');
    const own = norm.startsWith(this.runRel);
    if (!own && /^\.work\/runs\//.test(norm)) throw new Error(`${p} names another run's files.`);
    const base = own ? this.place.files : (cwd ?? this.place.checkout);
    const abs = resolve(base, own ? norm.slice(this.runRel.length) : p);
    const rel = relative(base, abs);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`${p} is outside the run's folders.`);
    return abs;
  }

  /** A file's text, or undefined when it is not there. Any other failure to read it is an error. */
  read(p: string, cwd?: string): string | undefined {
    const abs = this.where(p, cwd);
    return unlessAbsent(() => readFileSync(abs, 'utf8'));
  }

  write(p: string, text: string, cwd?: string): void {
    const abs = this.where(p, cwd);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }

  /**
   * One git move at a time in this repo. The caller gets each move's error; the queue goes on. A
   * move whose effect was given up while it waited does not start; one under way has its git ended
   * (`signal`, read by `this.git` through `current`).
   */
  private one<T>(f: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const next = this.queue.then(async () => {
      if (signal?.aborted === true) throw new Error('Stopped.');
      this.current = signal;
      try {
        return await f();
      } finally {
        this.current = undefined;
      }
    });
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** The effects this worker does; a turn, a script, a check and a delivery belong to the other workers. */
  perform(e: Exclude<EffectInput, { kind: 'turn' | 'script' | 'check' | 'deliver' }>, signal?: AbortSignal): Promise<EffectResult> {
    switch (e.kind) {
      case 'commit':
        return this.one(async () => {
          await this.hold(this.place.checkout);
          await commitAll(this.place.checkout, e.message, this.git);
          return { kind: 'commit' } as const;
        }, signal);
      case 'worktree':
        return this.one(() => this.worktree(e.inst, e.attempt), signal);
      case 'snapshot':
        return settle(() => ({ kind: 'snapshot', hashes: this.hashes(e.paths, e.cwd) }));
      case 'files':
        return settle(() => this.files(e.copy, e.write));
      case 'save':
        return this.one(async () => {
          // a worktree whose agent switched it commits on its own branch, or not at all (ADR-0049 amendment 3)
          await this.hold(e.cwd);
          return { kind: 'save', branch: await commitAll(e.cwd, e.message, this.git) } as const;
        }, signal);
      case 'integrate':
        return this.one(() => this.integrate(e.branches), signal);
      case 'gather':
        return settle(() => this.gather(e.out, e.tpl, e.copies));
      case 'list':
        return settle(() => {
          const text = this.read(e.list);
          return { kind: 'list', lines: text === undefined ? null : itemsIn(text, e.match, e.max) };
        });
      case 'work':
        return this.one(async () => {
          // FlowBench's run files taken off a branch, as the person (ADR-0049 amendment 2)
          // the checkout put back on its branch, as the person asks (ADR-0049 amendment 3)
          if (e.rebranch !== undefined) {
            await this.rebranch(e.rebranch.branch);
            return this.work();
          }
          if (e.untrack !== undefined) {
            const made = await this.untrack(e.untrack.branch, e.untrack.author);
            const read = await this.work();
            return read.kind === 'work' ? { ...read, commit: made } : read;
          }
          // the person's own commit of what the run left (ADR-0048 item 6): what is staged is theirs, said in their words
          if (e.commit === undefined) return this.work();
          await this.hold(this.place.checkout);
          const made = await this.commitAs(e.commit.message, e.commit.author);
          const read = await this.work();
          return read.kind === 'work' && made !== undefined ? { ...read, commit: made } : read;
        }, signal);
    }
  }

  hashes(paths: readonly string[], cwd?: string): Record<string, string | null> {
    return Object.fromEntries(paths.map((p) => [p, hashOf(this.where(p, cwd))]));
  }

  /**
   * The git worktree of one attempt of an instance (W2): `<run folder>/wt/<instance>-a<attempt>` on
   * branch `flowbench/<run>-<instance>-a<attempt>`, from the run checkout's HEAD. Asked again for
   * the same attempt (after a crash or a Resume), it answers the worktree already made, never a
   * second one (review F4). A folder there that is not that worktree is an error naming it.
   */
  async worktree(inst: string, attempt: number): Promise<EffectResult> {
    const slug = `${inst.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')}-a${String(attempt)}`;
    const dir = join(this.place.worktrees, slug);
    const branch = `flowbench/${this.place.runId}-${slug}`;
    if (existsSync(dir)) {
      // this attempt's worktree, switched by its agent: named like any checkout of the run off its branch, so the halt offers to put it back (FLOW-133)
      await holdBranch(dir, branch, this.git, 'worktree');
      this.linkRunFiles(dir);
      return { kind: 'worktree', dir, branch };
    }
    mkdirSync(dirname(dir), { recursive: true });
    // a worktree starts from the run branch, never from a branch the checkout was moved to (ADR-0049 amendment 3)
    await this.hold(this.place.checkout);
    // a worktree of a branch that tracks the run's files would check them out as real files where the link goes (ADR-0049 amendment 2)
    await holdRunFiles(this.place.checkout, this.place.base, 'HEAD', await this.branchOf(this.place.checkout), this.git);
    await gitOk(this.git, this.place.checkout, ['worktree', 'add', '-b', branch, dir, 'HEAD'], `Could not make a worktree for ${inst}`);
    // the run's harness over this worktree too, hidden from git (ADR-0048 item 2)
    if (this.place.overlay !== undefined) await layOverlay(dir, this.place.overlay, this.git);
    // the run's files by the path the workflow writes, from this worktree too (ADR-0035)
    this.linkRunFiles(dir);
    return { kind: 'worktree', dir, branch };
  }

  /** The files a nested workflow or copy starts from. A file to copy that is not there is an error (assumption W5). */
  files(copy: ReadonlyArray<{ from: string; to: string }>, write: ReadonlyArray<{ to: string; text: string }>): EffectResult {
    for (const c of copy) {
      const text = this.read(c.from);
      if (text === undefined) throw new Error(`${c.from} is not there to copy to ${c.to}.`);
      this.write(c.to, text);
    }
    for (const w of write) this.write(w.to, w.text);
    // ADR-0059 amendment 1: what it wrote, as a turn's result says it, so a run that carries this step can prove it
    return { kind: 'files', hashes: this.hashes([...copy.map((c) => c.to), ...write.map((w) => w.to)]) };
  }

  /** ADR-0059 amendment 1: where the run checkout stands: the commit HEAD names, and its branch (absent: detached). */
  head(): Promise<Head> {
    // in the queue of git moves, so it never reads a checkout half way through one
    return this.one(() => this.headAt(this.place.checkout));
  }

  private async headAt(dir: string): Promise<Head> {
    const commit = (await gitOk(this.git, dir, ['rev-parse', '--verify', 'HEAD^{commit}'], `Could not read the commit ${dir} is at`)).trim();
    const b = (await gitOk(this.git, dir, ['rev-parse', '--abbrev-ref', 'HEAD'], `Could not read the branch of ${dir}`)).trim();
    return { commit, ...(b && b !== 'HEAD' ? { branch: b } : {}) };
  }

  /**
   * FLOW-133 (ADR-0049 amendment 3): where the worktree of the run at `dir` stands after a turn or
   * a check that ran there: its HEAD, and `offBranch` when it is not on its own branch. Undefined
   * for the run checkout (`head` and `offBranch` say that) or a folder that is no worktree of the run.
   */
  standsAt(dir: string): Promise<WorktreeStand | undefined> {
    const b = this.branchFor(dir);
    if (b === undefined || resolve(dir) === resolve(this.place.checkout)) return Promise.resolve(undefined);
    return this.one(async () => {
      const head = await this.headAt(dir);
      const off = await offBranchOf(dir, b, this.git);
      return { head, ...(off !== undefined ? { offBranch: off } : {}) };
    });
  }

  /**
   * ADR-0049 amendment 3: where the run checkout is when it is not on the run branch (with the
   * commits it holds that the run branch does not), else undefined. Read after a turn, a script
   * and a check, in the queue of git moves.
   */
  offBranch(): Promise<OffBranch | undefined> {
    const b = this.place.branch;
    return b === undefined ? Promise.resolve(undefined) : this.one(() => offBranchOf(this.place.checkout, b, this.git));
  }

  /**
   * The branch a checkout of the run must be on (ADR-0049 amendment 3): the run branch for the run
   * checkout, `flowbench/<run>-<slug>` for the worktree `<worktrees>/<slug>` (as `worktree` makes
   * it). Undefined for a folder that is neither, or a place with no run branch.
   */
  private branchFor(dir: string): string | undefined {
    const at = resolve(dir);
    if (at === resolve(this.place.checkout)) return this.place.branch;
    return dirname(at) === resolve(this.place.worktrees) ? `flowbench/${this.place.runId}-${basename(at)}` : undefined;
  }

  /** The folder of the run that must be on `branch` (the inverse of `branchFor`), or undefined. */
  private folderOf(branch: string): string | undefined {
    if (branch === this.place.branch) return this.place.checkout;
    const own = `flowbench/${this.place.runId}-`;
    return branch.startsWith(own) && !branch.slice(own.length).includes('/') ? join(this.place.worktrees, branch.slice(own.length)) : undefined;
  }

  /** Stops the effect when the checkout at `dir` is not on its branch (`branchFor`, ADR-0049 amendment 3). */
  private async hold(dir: string): Promise<void> {
    const b = this.branchFor(dir);
    if (b !== undefined) await holdBranch(dir, b, this.git, resolve(dir) === resolve(this.place.checkout) ? 'checkout' : 'worktree');
  }

  /**
   * ADR-0049 amendment 3, the person's way on: the checkout of the run meant to be on `branch` goes
   * back to it (`git switch`, never forced, stashed or reset). Nothing happens when it is on it
   * already (parallel steps may each have halted). A checkout with uncommitted changes is refused,
   * naming them: switching would carry them onto the branch unseen. The other branch stays as it is.
   */
  async rebranch(branch: string): Promise<void> {
    const dir = this.folderOf(branch);
    if (dir === undefined || !existsSync(dir)) throw new Error(`No checkout of this run is meant to be on ${branch}.`);
    if (this.branchFor(dir) !== branch) throw new Error(`No checkout of this run is meant to be on ${branch}.`);
    if ((await offBranchOf(dir, branch, this.git)) === undefined) return;
    const paths = changedPaths(await gitOk(this.git, dir, ['status', '--porcelain', '-z', '--untracked-files=all'], `Could not read the state of ${dir}`)).filter((p) => p !== '.work' && !p.startsWith('.work/'));
    if (paths.length) {
      // the first few, as a halt's words name run files (trackedWhy)
      const shown = `${paths.slice(0, SAID_FILES).join(', ')}${paths.length > SAID_FILES ? ` and ${String(paths.length - SAID_FILES)} more` : ''}`;
      // a worktree is named by its folder, so the person knows where to look (FLOW-133)
      const which = resolve(dir) === resolve(this.place.checkout) ? 'The checkout' : `The worktree ${dir}`;
      throw new Error(`${which} has uncommitted changes (${shown}). Commit or remove them on the branch it is on, then try again.`);
    }
    await gitOk(this.git, dir, ['switch', '-q', '--no-guess', branch], `Could not switch the checkout back to ${branch}`);
  }

  /** Merge each branch into the run branch; a conflict is aborted and named, never resolved for anyone (W4, E10). */
  async integrate(branches: readonly string[]): Promise<EffectResult> {
    const co = this.place.checkout;
    const git = this.git;
    // the merges go onto the run branch, never onto a branch the checkout was moved to (ADR-0049 amendment 3)
    await this.hold(co);
    if ((await git(co, ['symbolic-ref', '-q', 'HEAD'])).code !== 0) throw new Error(`The run checkout ${co} is not on a branch. Check out the run branch first.`);
    // a merge left half done is this worker's own, cut off by a crash (only the engine writes the run checkout): undo it first (W4, review F4)
    if (await this.merging()) await gitOk(git, co, ['merge', '--abort'], `Could not undo the merge a stopped engine left in ${co}`);
    for (const b of branches) {
      if ((await git(co, ['rev-parse', '--verify', '--quiet', `${b}^{commit}`])).code !== 0) throw new Error(`There is no branch "${b}" to integrate.`);
      // a worktree whose agent switched it holds work its branch does not: merged as it is, that work would be left out (ADR-0049 amendment 3)
      const wt = this.folderOf(b);
      if (wt !== undefined && wt !== co && existsSync(wt)) await this.hold(wt);
      // what it would bring onto the run branch, before it does (ADR-0049 amendment 2)
      await holdRunFiles(co, this.place.base, b, b, git);
      const m = await git(co, ['merge', '--no-ff', '--no-edit', '-q', '-m', `flowbench ${this.place.runId}: integrate ${b}`, b]);
      if (m.code === 0) continue;
      const files = (await gitOk(git, co, ['diff', '--name-only', '--diff-filter=U'], `Could not list the conflicts of ${b}`)).split(/\r?\n/).filter(Boolean);
      // git may refuse a merge before it starts one (an untracked file in the way, say): then there is nothing to undo
      if (await this.merging()) await gitOk(git, co, ['merge', '--abort'], `Could not undo the merge of ${b}`);
      if (!files.length) throw new Error(`Could not merge ${b}: ${gitSaid(m)}`);
      return { kind: 'integrate', ok: false, branch: b, files };
    }
    return { kind: 'integrate', ok: true };
  }

  /** Whether the run checkout is in the middle of a merge: `MERGE_HEAD` is there (exit 0) or not (exit 1). */
  private async merging(): Promise<boolean> {
    const r = await this.git(this.place.checkout, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
    if (r.code === 0) return true;
    if (r.code === 1) return false;
    throw new Error(`Could not tell whether ${this.place.checkout} is merging: ${gitSaid(r)}`);
  }

  /**
   * What each copy wrote (`tpl` with `{n}`), merged into `out` in copy order: a JSON array, or
   * sections under each item. A copy that wrote nothing is named, and nothing is merged (W7).
   */
  gather(out: string, tpl: string, copies: ReadonlyArray<{ n: number; line?: string | undefined }>): EffectResult {
    const rel = (p: string) => (p.startsWith('.work/') ? p : `${this.runRel}${p.replace(/^\.\//, '')}`);
    if (!tpl.includes('{n}')) return { kind: 'gather', ok: false, error: `"${tpl}" has no {n} for the copy number.` };
    const json = out.endsWith('.json');
    const parts: string[] = [];
    const missing: string[] = [];
    for (const c of copies) {
      const path = rel(tpl.split('{n}').join(String(c.n)));
      const text = this.read(path);
      if (text === undefined) {
        missing.push(path);
        continue;
      }
      const item = (c.line ?? '').replace(/^[-*+]\s+/, '').replace(/^\d+[.)]\s+/, '');
      parts.push(json ? text.trim() : `## ${item || `Item ${String(c.n)}`}\n\n${text.replace(/\s+$/, '')}\n`);
    }
    if (missing.length) return { kind: 'gather', ok: false, error: `Nothing to merge from ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ` and ${String(missing.length - 3)} more` : ''}: the copy did not write it.` };
    this.write(rel(out), json ? `[\n${parts.join(',\n')}\n]\n` : parts.join('\n'));
    return { kind: 'gather', ok: true, hashes: this.hashes([rel(out)]) };
  }

  /**
   * The person's commit of the run's uncommitted work, as GitHub commits from its web page: the
   * author is the person (as given, else as the repository's own git settings hold them), the
   * committer is FlowBench (`COMMITTER`). Only the run's files are staged: the harness
   * overlay is excluded or skip-worktree, so `git add -A` never sees it, and `.work/` is the
   * platform's. Answers the commit made, or undefined when nothing was staged.
   */
  private async commitAs(message: string, given: Author | undefined): Promise<string | undefined> {
    const co = this.place.checkout;
    const author = given ?? (await this.author());
    if (author === undefined) throw new Error("The repository's git settings name no author, and none was given.");
    await gitOk(this.git, co, ['add', '-A'], `Could not stage the work in ${co}`);
    await gitOk(this.git, co, ['reset', '-q', '--', '.work'], `Could not keep .work/ out of the commit in ${co}`);
    const staged = await this.git(co, ['diff', '--cached', '--quiet']);
    if (staged.code === 0) return undefined;
    if (staged.code !== 1) throw new Error(`Could not read what is staged in ${co}: ${gitSaid(staged)}`);
    await gitOk(this.git, co, ['-c', `user.name=${COMMITTER.name}`, '-c', `user.email=${COMMITTER.email}`, '-c', 'user.useConfigOnly=false', 'commit', '-q', '--author', `${author.name} <${author.email}>`, '-m', message], `Could not commit in ${co}`);
    return (await gitOk(this.git, co, ['rev-parse', 'HEAD'], `Could not read the commit made in ${co}`)).trim();
  }

  /** The author the repository's own git settings give (copied into the engine's clone from the person's repository), when they hold both a name and an address. */
  private async author(): Promise<Author | undefined> {
    const one = async (key: string): Promise<string | undefined> => {
      const r = await this.git(this.place.checkout, ['config', '--local', '--get', key]);
      if (r.code === 1) return undefined;
      if (r.code !== 0) throw new Error(`Could not read ${key} in ${this.place.checkout}: ${gitSaid(r)}`);
      return r.stdout.trim() || undefined;
    };
    const name = await one('user.name');
    const email = await one('user.email');
    if (name === undefined || email === undefined) return undefined;
    const a = Author.safeParse({ name, email });
    return a.success ? a.data : undefined;
  }

  /** The branch `dir` is on (`HEAD` when it is on none). */
  private async branchOf(dir: string): Promise<string> {
    return (await gitOk(this.git, dir, ['rev-parse', '--abbrev-ref', 'HEAD'], `Could not read the branch of ${dir}`)).trim();
  }

  /** ADR-0049 amendment 2: FlowBench's run files the branch `dir` works on tracks, or undefined (after a turn). */
  async runFiles(dir?: string): Promise<RunFilesTracked | undefined> {
    const d = dir ?? this.place.checkout;
    const t = await runFilesOn(d, this.place.base, 'HEAD', await this.branchOf(d), this.git);
    return t === undefined ? undefined : named(t);
  }

  /**
   * ADR-0049 amendment 2, the person's way on: a forward commit on `branch` (the run's, or a
   * worktree's) that stops tracking FlowBench's run files (`git rm --cached`: the files stay on disk,
   * where `.work/` is ignored). The author is the person, as given or as the repository's own git
   * settings hold them; the committer is FlowBench. History is never rewritten.
   */
  async untrack(branch: string, given: Author | undefined): Promise<string> {
    const dir = await this.dirOf(branch);
    const t = await runFilesOn(dir, this.place.base, 'HEAD', branch, this.git);
    if (t === undefined) throw new Error(`${branch} tracks none of FlowBench's run files now.`);
    const author = given ?? (await this.author());
    if (author === undefined) throw new Error("The repository's git settings name no author, and none was given. Give your name and email address for the commit.");
    await gitOk(this.git, dir, ['rm', '-r', '-q', '--cached', '--', ...t.all], `Could not stop tracking the run files on ${branch}`);
    const message = `Stop tracking FlowBench's run files (added in ${t.commit.slice(0, 7)})`;
    await gitOk(this.git, dir, ['-c', `user.name=${COMMITTER.name}`, '-c', `user.email=${COMMITTER.email}`, '-c', 'user.useConfigOnly=false', 'commit', '-q', '--no-verify', '--author', `${author.name} <${author.email}>`, '-m', message], `Could not commit on ${branch}`);
    return (await gitOk(this.git, dir, ['rev-parse', 'HEAD'], `Could not read the commit made on ${branch}`)).trim();
  }

  /** The folder of the run where `branch` is checked out: the run checkout, or one of its worktrees. */
  private async dirOf(branch: string): Promise<string> {
    const list = await gitOk(this.git, this.place.checkout, ['worktree', 'list', '--porcelain'], `Could not list the worktrees of ${this.place.checkout}`);
    let at: string | undefined;
    for (const line of list.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) at = line.slice('worktree '.length);
      else if (line === `branch refs/heads/${branch}` && at !== undefined) return at;
    }
    throw new Error(`No folder of this run is on ${branch}.`);
  }

  /** What the repository holds as the run ends: the branch, commits since the run's base, uncommitted files (W8), and the repository's own author. */
  async work(): Promise<EffectResult> {
    const co = this.place.checkout;
    // the harness is never uncommitted work: its new files are excluded and its changed ones skip the worktree (ADR-0056), so git does not list them
    const paths = changedPaths(await gitOk(this.git, co, ['status', '--porcelain', '-z', '--untracked-files=all'], `Could not read the state of ${co}`)).filter((p) => p !== '.work' && !p.startsWith('.work/'));
    const dirty = paths.length;
    const files = dirty ? { files: paths.slice(0, DRESS_LIMITS.workFiles) } : {};
    const who = await this.author();
    const more = { ...files, ...(who !== undefined ? { author: who } : {}) };
    const b = (await gitOk(this.git, co, ['rev-parse', '--abbrev-ref', 'HEAD'], `Could not read the branch of ${co}`)).trim();
    if (!b || b === 'HEAD') return { kind: 'work', dirty, ...more };
    const commits = Number((await gitOk(this.git, co, ['rev-list', '--count', `${this.place.base}..HEAD`], `Could not count the commits since ${this.place.base}`)).trim());
    return { kind: 'work', branch: b, dirty, commits, ...more };
  }
}
