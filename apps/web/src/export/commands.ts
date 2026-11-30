/**
 * Every `flowbench` command the app shows, built from one function (expert review 2026-11-29,
 * devtools-dx F1). The flags are the CLI's own (packages/cli/src/args.ts); a unit test parses each
 * command built here with that parser, so a renamed or missing flag fails the build, not the user.
 *
 * Invocation: `@flowbench/cli` is not published, and `npx flowbench` resolves to an unrelated npm
 * package, so the app never prints it. It prints the built CLI of a FlowBench checkout, the way the
 * README documents it (`npm run build`, then `node packages/cli/dist/cli.js` = `npm run flowbench`),
 * as `node "$FLOWBENCH/packages/cli/dist/cli.js" …`: `npm run flowbench` would run in the FlowBench
 * folder, so `.` would be FlowBench, not your repo. Every command here runs in the repo.
 */

/** Where the checkout lives: set once in the shell (shown above the commands). */
export const FLOWBENCH_VAR = 'FLOWBENCH';
/** The CLI, as every command starts. */
export const CLI = `node "$${FLOWBENCH_VAR}/packages/cli/dist/cli.js"`;
/** The one line that sets the variable. */
export const SETUP = `export ${FLOWBENCH_VAR}=~/FlowBench   # your FlowBench checkout, after npm install && npm run build`;

export type CommandOp = 'dress' | 'undress' | 'doctor' | 'validate';

export interface CommandOpts {
  /** dress: the harness folder (unzipped) or a workflow.json. */
  harness?: string;
  /** The repo; default "." (the commands run inside it). */
  repo?: string;
  /** dress: per-repo param values, as `--set name=value`. */
  set?: Record<string, string>;
  /** dress, undress: write (without it they are dry runs). */
  apply?: boolean;
  /** dress (dry run): print the plan as JSON. */
  json?: boolean;
  /** validate: the workflow file. */
  file?: string;
}

/** A word as the shell must see it: bare when safe, else single-quoted. */
export function shellQuote(s: string): string {
  if (s !== '' && /^[A-Za-z0-9_./:=@%+,-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** `--set name=value`, quoted so a value with spaces stays one word (`--set 'test_command=npm test'`). */
const setArgs = (set: Record<string, string> = {}): string[] => Object.entries(set).flatMap(([k, v]) => ['--set', `${k}=${v}`]);

/**
 * The argv after `flowbench` (what packages/cli parses) and the line to copy. Pure.
 * dress/undress get `--apply` only when `apply` is set: without it the CLI writes nothing.
 */
export function commandFor(op: CommandOp, o: CommandOpts = {}): { argv: string[]; text: string } {
  const repo = o.repo ?? '.';
  let argv: string[];
  switch (op) {
    case 'dress':
      argv = ['dress', o.harness ?? 'workflow.json', repo, ...setArgs(o.set), ...(o.json ? ['--json'] : []), ...(o.apply ? ['--apply'] : [])];
      break;
    case 'undress':
      argv = ['undress', repo, ...(o.apply ? ['--apply'] : [])];
      break;
    case 'doctor':
      argv = ['doctor', repo];
      break;
    case 'validate':
      argv = ['validate', o.file ?? 'workflow.json'];
      break;
  }
  return { argv, text: `${CLI} ${argv.map(shellQuote).join(' ')}` };
}

/** The folder the zip unzips into, beside the repo (never inside it: the dress's dirty check and
 *  `git add -A` would see it). */
export const harnessDir = (zipBase: string) => `../${zipBase}`;

/** Unzip the downloaded harness beside the repo (`unzip` alone would spray it into the repo). */
export const unzipCommand = (zipFile: string, zipBase: string) => `unzip -q ~/Downloads/${shellQuote(zipFile)} -d ${shellQuote(harnessDir(zipBase))}`;

/** The check every dressed repo runs first (prints PREFLIGHT OK). `doctor` runs it too. */
export const PREFLIGHT = 'bash .flowbench/bin/fb.sh preflight';

/** Commit what the dress wrote: preflight fails until the harness files are committed. */
export const commitCommand = (name: string, version: string, hash: string) =>
  `git add -A && git commit -m ${shellQuote(`Dress with ${name} ${version} (#${hash.slice(0, 8)})`)}`;

export interface ApplyLine {
  key: 'unzip' | 'branch' | 'apply' | 'commit' | 'doctor';
  label: string;
  text: string;
}

/**
 * The commands that dress a repo, in the order they must run (devtools-dx F1): unzip beside the
 * repo, a branch, the write, the commit, then doctor (which runs preflight and ends in PREFLIGHT OK
 * only once the harness is committed). `unzipped`: the harness folder is already there (the dry run
 * came from it), so the unzip is left out.
 */
export function applySequence(o: {
  zipFile: string;
  zipBase: string;
  branch: string;
  harness: { name: string; version: string; hash: string };
  set?: Record<string, string>;
  unzipped?: boolean;
}): ApplyLine[] {
  const lines: ApplyLine[] = [];
  if (!o.unzipped) lines.push({ key: 'unzip', label: 'Unzip the harness beside your repo', text: unzipCommand(o.zipFile, o.zipBase) });
  lines.push(
    { key: 'branch', label: 'In your repo, on a new branch', text: `git switch -c ${o.branch}` },
    { key: 'apply', label: 'Write the files, then the lock', text: commandFor('dress', { harness: harnessDir(o.zipBase), ...(o.set ? { set: o.set } : {}), apply: true }).text },
    { key: 'commit', label: 'Commit them', text: commitCommand(o.harness.name, o.harness.version, o.harness.hash) },
    { key: 'doctor', label: 'Check it: ends in PREFLIGHT OK', text: commandFor('doctor').text },
  );
  return lines;
}
