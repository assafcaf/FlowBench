/**
 * Argument handling for `flowbench` (04-architecture §7), with Node's util.parseArgs. Pure:
 * turns argv into a Command or a UsageError (exit 2); nothing here reads disk.
 */
import { parseArgs } from 'node:util';
import { needKey } from '@flowbench/core';

export const USAGE = `Usage:
  flowbench validate <workflow.json> [--target t,...] [--way-of-working] [--json]
  flowbench compile  <workflow.json> --out <dir> [--target t,...] [--way-of-working] [--force] [--json]
  flowbench dress    <harness-dir|workflow.json> <repo> [--target t,...] [--way-of-working] [--apply] [--force] [--allow-dirty] [--no-git] [--set name=value]... [--use need=plugin]... [--json]
  flowbench undress  <repo> [--apply] [--force] [--json]
  flowbench diff     <a> <b> [--target t,...] [--way-of-working] [--json]   a, b = workflow.json or harness dir
  flowbench diff     <a> --repo <repo>                   same as dress <a> <repo> (a dry run)
  flowbench doctor   <repo> [--json]                     each dressed target's CLI, then fb.sh preflight
  flowbench run      <repo> [<command> [<input>...]]     put FlowBench's fb.sh in place in the repo;
                                                         runs start from the app or MCP start_run

--target picks the coding agents to compile for: claude, codex, pi (default: the workflow's
harness.targets, else claude). dress and undress are dry runs unless you pass --apply.
--way-of-working adds a skill, way-of-working, that suggests how to work through the workflow
by hand (compiling a workflow.json only).
--use tracker=linear picks the plugin a step's need is filled with in that repo (the same as
--set use_tracker=linear).
Exit codes: 0 = ok, 1 = errors, conflicts or differences, 2 = usage error.`;

export interface DressFlags {
  /** --target ids, when given. */
  targets?: string[];
  /** --way-of-working: compile the suggested way of working into the harness (ADR-0068). */
  way?: boolean;
  apply: boolean;
  force: boolean;
  allowDirty: boolean;
  noGit: boolean;
  set: Record<string, string>;
  json: boolean;
}

export type Command =
  | { cmd: 'help' }
  | { cmd: 'validate'; file: string; json: boolean; targets?: string[]; way?: boolean }
  | { cmd: 'compile'; file: string; out: string; force: boolean; json: boolean; targets?: string[]; way?: boolean }
  | ({ cmd: 'dress'; harness: string; target: string } & DressFlags)
  | ({ cmd: 'undress'; target: string } & Omit<DressFlags, 'set' | 'targets' | 'way'>)
  | { cmd: 'diff'; a: string; b: string; json: boolean; targets?: string[]; way?: boolean }
  | { cmd: 'doctor'; target: string; json: boolean }
  | { cmd: 'run'; target: string; command?: string; input: string[] };

export class UsageError extends Error {}

const COMMANDS = ['validate', 'compile', 'dress', 'undress', 'diff', 'doctor', 'run'] as const;

const OPTIONS = {
  json: { type: 'boolean' },
  out: { type: 'string', short: 'o' },
  force: { type: 'boolean' },
  apply: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  'allow-dirty': { type: 'boolean' },
  'no-git': { type: 'boolean' },
  set: { type: 'string', multiple: true },
  use: { type: 'string', multiple: true },
  harness: { type: 'string' },
  target: { type: 'string' },
  'way-of-working': { type: 'boolean' },
  repo: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

/** Which options each command takes; any other one is a usage error. */
const ALLOWED: Record<(typeof COMMANDS)[number], ReadonlyArray<keyof typeof OPTIONS>> = {
  validate: ['json', 'target', 'way-of-working'],
  compile: ['out', 'force', 'json', 'target', 'way-of-working'],
  doctor: ['json'],
  run: [],
  dress: ['apply', 'dry-run', 'force', 'allow-dirty', 'no-git', 'set', 'use', 'harness', 'json', 'target', 'way-of-working'],
  undress: ['apply', 'dry-run', 'force', 'allow-dirty', 'no-git', 'json'],
  diff: ['target', 'repo', 'json', 'way-of-working'],
};

function parseSet(list: string[] | undefined): Record<string, string> {
  const set: Record<string, string> = {};
  for (const kv of list ?? []) {
    const i = kv.indexOf('=');
    if (i < 1) throw new UsageError(`--set needs name=value, got "${kv}". Example: --set TEST_CMD="npm test".`);
    set[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return set;
}

/** `--use tracker=linear` → `use_tracker=linear` (the need's repo setting). */
function parseUse(list: string[] | undefined): Record<string, string> {
  const set: Record<string, string> = {};
  for (const kv of list ?? []) {
    const i = kv.indexOf('=');
    if (i < 1 || i === kv.length - 1) throw new UsageError(`--use needs need=plugin, got "${kv}". Example: --use tracker=linear.`);
    set[needKey(kv.slice(0, i))] = kv.slice(i + 1);
  }
  return set;
}

const KNOWN_TARGETS = ['claude', 'codex', 'pi'];

/** `--target claude,codex` → ids; an unknown id is a usage error. */
function parseTargets(v: string | undefined): { targets?: string[] } {
  if (v === undefined) return {};
  const ids = v.split(',').map((x) => x.trim()).filter(Boolean);
  if (!ids.length) throw new UsageError(`--target needs one or more of: ${KNOWN_TARGETS.join(', ')} (comma-separated).`);
  for (const id of ids) if (!KNOWN_TARGETS.includes(id)) throw new UsageError(`--target: "${id}" is not a target. Use one or more of: ${KNOWN_TARGETS.join(', ')}.`);
  return { targets: [...new Set(ids)] };
}

function count(what: string, n: number, want: string): never {
  throw new UsageError(n === 0 ? `${what}: give ${want}.` : `${what}: give ${want}, not ${n} paths.`);
}

export function parseCommand(argv: string[]): Command {
  const [name, ...rest] = argv;
  if (name === undefined || name === 'help' || name === '--help' || name === '-h') return { cmd: 'help' };
  if (!(COMMANDS as readonly string[]).includes(name))
    throw new UsageError(`"${name}" is not a flowbench command. Use one of: ${COMMANDS.join(', ')}.`);
  const cmd = name as (typeof COMMANDS)[number];
  let parsed;
  try {
    parsed = parseArgs({ args: rest, allowPositionals: true, strict: true, options: OPTIONS });
  } catch (e) {
    throw new UsageError(`${cmd}: ${(e as Error).message}`);
  }
  const { values: o, positionals: p } = parsed;
  if (o.help) return { cmd: 'help' };
  for (const k of Object.keys(o) as Array<keyof typeof OPTIONS>)
    if (k !== 'help' && !ALLOWED[cmd].includes(k)) throw new UsageError(`${cmd} does not take --${k}.`);
  const json = !!o.json;
  const way = o['way-of-working'] ? { way: true } : {};

  switch (cmd) {
    case 'validate':
      if (p.length !== 1) count('validate', p.length, 'one workflow.json');
      return { cmd, file: p[0]!, json, ...parseTargets(o.target), ...way };
    case 'compile':
      if (p.length !== 1) count('compile', p.length, 'one workflow.json');
      if (!o.out) throw new UsageError('compile needs --out <dir>: the folder to write the harness into.');
      return { cmd, file: p[0]!, out: o.out, force: !!o.force, json, ...parseTargets(o.target), ...way };
    case 'dress': {
      const want = o.harness ? 1 : 2;
      if (p.length !== want) count('dress', p.length, o.harness ? 'one target repo' : 'a harness (folder or workflow.json) and a target repo');
      const harness = o.harness ?? p[0]!;
      const target = p[want - 1]!;
      return {
        cmd, harness, target, json,
        apply: !!o.apply && !o['dry-run'],
        force: !!o.force,
        allowDirty: !!o['allow-dirty'],
        noGit: !!o['no-git'],
        set: { ...parseSet(o.set), ...parseUse(o.use) },
        ...parseTargets(o.target),
        ...way,
      };
    }
    case 'undress':
      if (p.length !== 1) count('undress', p.length, 'one target repo');
      return {
        cmd, target: p[0]!, json,
        apply: !!o.apply && !o['dry-run'],
        force: !!o.force,
        allowDirty: !!o['allow-dirty'],
        noGit: !!o['no-git'],
      };
    case 'doctor':
      if (p.length !== 1) count('doctor', p.length, 'one dressed repo');
      return { cmd, target: p[0]!, json };
    case 'run':
      if (p.length < 1) count('run', p.length, 'a dressed repo');
      return { cmd, target: p[0]!, ...(p[1] ? { command: p[1] } : {}), input: p.slice(2) };
    case 'diff': {
      // `diff <a> --target <repo>` (one harness) is the older spelling of --repo
      const repo = o.repo ?? (p.length === 1 ? o.target : undefined);
      if (repo !== undefined) {
        if (p.length !== 1) count('diff --repo', p.length, 'one harness (folder or workflow.json)');
        return { cmd: 'dress', harness: p[0]!, target: repo, json, apply: false, force: false, allowDirty: false, noGit: false, set: {}, ...(o.repo !== undefined ? parseTargets(o.target) : {}), ...way };
      }
      if (p.length !== 2) count('diff', p.length, 'two harnesses (folders or workflow.json files)');
      return { cmd, a: p[0]!, b: p[1]!, json, ...parseTargets(o.target), ...way };
    }
  }
}
