/**
 * Add a repo from the Run dialog (docs/runs-repos.md): an existing folder, or a new repository
 * made from scratch. Where a run may write still needs a person's say outside the browser
 * (design-2 §1.4: an endpoint that widens it is where a CSRF slip becomes code execution), so a
 * new place always comes from the computer's own folder picker, which the server opens and the
 * person answers there. The only path the browser may name is the parent of a repo already in
 * the list, or a folder picked in that picker during this session; a new repo goes in it as a
 * new, empty folder. Added repos live in config.json `runs.repos`, apart from what the Assistant
 * may read.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse } from 'node:path';
import { repoNameProblem } from '@flowbench/contracts';
import { inside, realPath } from '../paths.js';
import { git, gitInfo, gitPointer } from './git.js';
import { RunError } from './common.js';
import type { RunManager } from './manager.js';

/** A new repo's name: a folder name that is the same on every OS. */

/** Opens the computer's folder picker; resolves the chosen folder, or undefined when cancelled. */
export type PickFolder = (o: { title: string; start?: string }) => Promise<string | undefined>;

const run = (cmd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string; missing?: boolean }> =>
  new Promise((resolve) => {
    execFile(cmd, args, { encoding: 'utf8', windowsHide: false, timeout: 15 * 60_000, env: { ...process.env, ...env } }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string }) | null;
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), ...(e?.code === 'ENOENT' ? { missing: true } : {}) });
    });
  });

/* Windows: the shell's folder dialog, owned by a topmost form so it opens in front of the browser.
   Title and start folder go in through the environment, never through the script text. */
const PS = [
  'Add-Type -AssemblyName System.Windows.Forms',
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$o = New-Object System.Windows.Forms.Form',
  '$o.TopMost = $true; $o.ShowInTaskbar = $false; $o.Opacity = 0',
  '$o.Show(); $o.Activate()',
  '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
  '$d.Description = $env:FB_PICK_TITLE',
  '$d.ShowNewFolderButton = $true',
  'if ($env:FB_PICK_START) { $d.SelectedPath = $env:FB_PICK_START }',
  "if ($d.ShowDialog($o) -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }",
  '$o.Close()',
].join('; ');

const NO_PICKER = 'This computer has no folder picker FlowBench can open. Add the repo by starting the app with FLOWBENCH_READ_DIRS including it.';

/** The OS folder picker: Windows' folder dialog, macOS `choose folder`, zenity or kdialog on Linux. */
export const osPickFolder: PickFolder = async ({ title, start }) => {
  const env = { FB_PICK_TITLE: title, FB_PICK_START: start ?? '' };
  if (process.platform === 'win32') {
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', PS], env);
    if (r.missing) throw new RunError(501, NO_PICKER);
    if (r.code !== 0) throw Object.assign(new RunError(500, 'The folder picker did not open.'), { output: r.stderr.trim() });
    return r.stdout.trim() || undefined;
  }
  if (process.platform === 'darwin') {
    const r = await run('osascript', ['-e', 'on run argv', '-e', 'POSIX path of (choose folder with prompt (item 1 of argv))', '-e', 'end run', title]);
    if (r.missing) throw new RunError(501, NO_PICKER);
    if (r.code !== 0) return undefined; // cancelled (-128)
    return r.stdout.trim().replace(/\/$/, '') || undefined;
  }
  for (const [cmd, args] of [
    ['zenity', ['--file-selection', '--directory', `--title=${title}`, ...(start ? [`--filename=${start}/`] : [])]],
    ['kdialog', ['--getexistingdirectory', start || homedir(), '--title', title]],
  ] as const) {
    const r = await run(cmd, [...args]);
    if (r.missing) continue;
    return r.code === 0 ? r.stdout.trim() || undefined : undefined;
  }
  throw new RunError(501, NO_PICKER);
};

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** A drive or file-system root, or the home folder itself: too wide for agents to write in. */
function tooWide(p: string): boolean {
  const r = parse(p);
  const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  return same(p.replace(/[\\/]+$/, ''), r.root.replace(/[\\/]+$/, '')) || same(p, realPath(homedir()));
}

/** Git can commit here: user.name and user.email are set (or git works them out). */
export function identity(dir: string): string | undefined {
  const r = git(dir, ['var', 'GIT_COMMITTER_IDENT']);
  return r.code === 0 ? undefined : 'Git does not know who you are. Run `git config --global user.name "Your Name"` and `git config --global user.email you@example.com`, then try again.';
}

/** Why a folder whose `.git` points outside it is not offered for runs, and never made a repository. */
export const cantRunHere = (to: string): string =>
  `Can't run here: its .git points to ${to}, outside the folder (a worktree or a submodule), and FlowBench can't follow it. Put a full clone of the repository in this folder instead.`;

/** `git init` on main (git 2.23 has no `init -b`), the repository settings `config` names, then a first commit of what is there. */
export function initRepo(dir: string, first: { readme?: string; config?: Readonly<Record<string, string>> }): void {
  const fail = (what: string, r: { stderr: string; stdout: string }) => {
    throw Object.assign(new RunError(409, `${what} failed.`), { output: (r.stderr || r.stdout).trim() });
  };
  const outside = gitPointer(dir);
  if (outside !== undefined) throw new RunError(409, cantRunHere(outside));
  let r = git(dir, ['init', '-q']);
  if (r.code !== 0) fail('git init', r);
  r = git(dir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  if (r.code !== 0) fail('Naming the branch main', r);
  for (const [k, v] of Object.entries(first.config ?? {})) {
    r = git(dir, ['config', k, v]);
    if (r.code !== 0) fail(`Setting ${k}`, r);
  }
  if (first.readme !== undefined) writeFileSync(join(dir, 'README.md'), first.readme);
  r = git(dir, ['add', '-A']);
  if (r.code !== 0) fail('git add', r);
  r = git(dir, ['commit', '-q', '--allow-empty', '-m', 'First commit']);
  if (r.code !== 0) fail('The first commit', r);
}

export function createRepos(runs: RunManager, o: { pick?: PickFolder } = {}) {
  const pick = o.pick ?? osPickFolder;
  /** Folders picked in the computer's picker this session, as places for a new repo. */
  const places = new Set<string>();
  let picking = false;

  async function ask(title: string, start?: string): Promise<string | undefined> {
    if (picking) throw new RunError(409, 'A folder picker is already open on your computer. Look for its window.');
    picking = true;
    try {
      const p = await pick({ title, ...(start ? { start } : {}) });
      if (!p) return undefined;
      if (!isAbsolute(p) || !existsSync(p) || !statSync(p).isDirectory()) throw new RunError(400, `${p} is not a folder.`);
      return realPath(p);
    } finally {
      picking = false;
    }
  }

  /** Where a new repo goes by default: beside the newest repo in the list. */
  function suggestedPlace(project?: string): string | undefined {
    const { ordered, recent } = runs.paths(project);
    const f = recent[0] ?? ordered.at(-1);
    return f ? dirname(f) : undefined;
  }

  /** The parents the browser may name: beside a repo in the list, or a place picked this session. */
  function placeOk(p: string): boolean {
    const real = realPath(p);
    const eq = (a: string, b: string) => inside(a, b) && inside(b, a);
    return [...places].some((x) => eq(x, real)) || runs.paths().ordered.some((f) => eq(dirname(f), real));
  }

  return {
    suggestedPlace,

    /** Add a folder the person picks on their computer. */
    async addExisting(): Promise<{ ok: true; cancelled: true } | { ok: true; path: string; text: string }> {
      const p = await ask('Choose a repository folder for FlowBench to run workflows in', suggestedPlace());
      if (!p) return { ok: true, cancelled: true };
      if (tooWide(p)) throw new RunError(400, `${p} is a whole drive or your home folder. Pick the repository's own folder.`);
      if (runs.known(p)) return { ok: true, path: p, text: `${basename(p)} is already in the list.` };
      if (!runs.repos) throw new RunError(501, 'Adding repos is not available here.');
      runs.repos.addRepo(p);
      const g = gitInfo(p);
      return { ok: true, path: p, text: g.repo ? `Added ${basename(p)}.` : `Added ${basename(p)}. It is not a git repository yet.` };
    },

    /** Pick, on the computer, where a new repo goes. */
    async pickPlace(): Promise<{ ok: true; cancelled: true } | { ok: true; path: string }> {
      const p = await ask('Choose where to create the new repository', suggestedPlace());
      if (!p) return { ok: true, cancelled: true };
      places.add(p);
      return { ok: true, path: p };
    },

    /** A new repository from scratch: a new folder, git on main, a README and a first commit. */
    create(b: Record<string, unknown>): { ok: true; path: string; text: string } {
      const name = typeof b.name === 'string' ? b.name.trim() : '';
      const place = typeof b.place === 'string' ? b.place : '';
      const bad = repoNameProblem(name);
      if (bad !== undefined) throw new RunError(400, bad);
      if (!place || !isAbsolute(place) || !existsSync(place)) throw new RunError(400, 'Choose where to create it.');
      if (!placeOk(place)) throw new RunError(403, 'Choose that folder on your computer first (Change…).');
      if (!runs.repos) throw new RunError(501, 'Adding repos is not available here.');
      const parent = realPath(place);
      const dir = join(parent, name);
      if (existsSync(dir)) {
        const n = statSync(dir).isDirectory() ? readdirSync(dir).length : -1;
        throw new RunError(409, n < 0 ? `A file named ${name} is already there.` : `${name} already exists there${n ? ` (${plural(n, 'item')})` : ''}. Pick another name, or add that folder instead.`);
      }
      const who = identity(parent);
      if (who) throw new RunError(409, who);
      mkdirSync(dir);
      try {
        initRepo(dir, { readme: `# ${name}\n` });
      } catch (e) {
        rmSync(dir, { recursive: true, force: true });
        throw e;
      }
      const real = realPath(dir);
      runs.repos.addRepo(real);
      return { ok: true, path: real, text: `Created ${name} on main.` };
    },

    /** Make a folder in the list a git repository: git init on main, and a first commit of what is there. */
    init(folder: string): { ok: true; text: string } {
      const dir = runs.known(folder);
      if (!dir) throw new RunError(400, 'That folder is not open to FlowBench.');
      if (gitInfo(dir).repo) throw new RunError(409, `${basename(dir)} is a git repository already.`);
      const who = identity(dir);
      if (who) throw new RunError(409, who);
      const n = readdirSync(dir).length;
      initRepo(dir, {});
      return { ok: true, text: n ? `${basename(dir)} is a git repository on main; what was there is its first commit.` : `${basename(dir)} is a git repository on main.` };
    },

    /** Take a repo added in the app off the list. The folder stays as it is. */
    remove(folder: string): { ok: true; text: string } {
      if (!runs.repos) throw new RunError(501, 'Adding repos is not available here.');
      const real = isAbsolute(folder) ? realPath(folder) : '';
      const mine = runs.repos.repos().find((p) => isAbsolute(p) && inside(realPath(p), real) && inside(real, realPath(p)));
      if (!mine) throw new RunError(400, 'Only a repo added here can be taken off the list. Others come from FLOWBENCH_READ_DIRS.');
      if (runs.isBusy(realPath(mine))) throw new RunError(409, `A run is being prepared in ${basename(real)}. Wait for it first.`);
      runs.repos.removeRepo(mine);
      return { ok: true, text: `${basename(real)} is off the list. Its folder is untouched.` };
    },
  };
}

export type Repos = ReturnType<typeof createRepos>;
