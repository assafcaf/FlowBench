/**
 * `flowbench` (04-architecture §7): validate, compile, dress, undress, diff.
 * run(argv, io) returns the exit code: 0 ok, 1 errors / conflicts / blockers / differences, 2 usage.
 */
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { compile, diffTrees, hasErrors, normalizeLock, planDress, planIsNoop, planUndress, validate } from '@flowbench/core';
import { KIT } from '@flowbench/kit';
import { applyPlan, fbBash, hasLegacyBase, installEngine, readTarget } from '@flowbench/kit/node';
import { ENGINE } from '@flowbench/kit';
import type { Diagnostic, DressOptions, FileTree } from '@flowbench/schema';
import { USAGE, UsageError, parseCommand, type Command } from './args.js';
import { COMPILER_VERSION, InputError, isDir, loadTree, readWorkflow, writeTree } from './disk.js';
import { diffLines, planLines, validateLines } from './format.js';

export interface IO {
  out: (line: string) => void;
  err: (line: string) => void;
}

const stdio: IO = { out: (l) => process.stdout.write(l + '\n'), err: (l) => process.stderr.write(l + '\n') };

const json = (io: IO, v: unknown): void => io.out(JSON.stringify(v, null, 2));

export function run(argv: string[], io: IO = stdio): number | Promise<number> {
  let c: Command;
  try {
    c = parseCommand(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    io.err(`${e.message}\n\n${USAGE}`);
    return 2;
  }
  try {
    return exec(c, io);
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    io.err(e.message);
    return e.code;
  }
}

const CLI_OF: Record<string, { bin: string; install: string }> = {
  claude: { bin: 'claude', install: 'npm install -g @anthropic-ai/claude-code' },
  codex: { bin: 'codex', install: 'npm install -g @openai/codex' },
  pi: { bin: 'pi', install: 'npm install -g @earendil-works/pi-coding-agent' },
};

/** `flowbench doctor <repo>`: the dressed targets (from the lock), each one's CLI and version,
 *  then the repo's own `fb.sh preflight`. Exit 1 when preflight fails or a CLI is missing. */
function doctor(repo: string, asJson: boolean, io: IO): number {
  const snap = readTarget(repo);
  if (!snap.lock) throw new InputError(`${repo} is not dressed: there is no .flowbench/lock.json. Dress it first (flowbench dress <harness> ${repo} --apply).`, 1);
  const targets = normalizeLock(snap.lock).targets;
  const clis = targets.map((t) => {
    const c = CLI_OF[t];
    const v = c ? spawnSync(c.bin, ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' }) : undefined;
    const ok = !!v && v.status === 0;
    return { target: t, cli: c?.bin ?? t, ok, version: ok ? (v!.stdout || v!.stderr).trim().split('\n')[0]! : undefined, install: c?.install };
  });
  let bash: string | undefined;
  let noBash = '';
  try {
    bash = fbBash();
  } catch (e) {
    noBash = (e as Error).message;
  }
  // the engine is this FlowBench's (docs/engine.md): put it in place, then the repo's entry point hands the call on
  if (bash) installEngine(repo);
  const pf = bash ? spawnSync(bash, ['.flowbench/bin/fb.sh', 'preflight'], { cwd: repo, encoding: 'utf8' }) : { status: 127, stdout: `FAIL  ${noBash}\n` };
  const lines = (pf.stdout ?? '').split(/\r?\n/).filter(Boolean);
  const preflightOk = lines.at(-1) === 'PREFLIGHT OK';
  const ok = preflightOk && clis.every((x) => x.ok);
  if (asJson) json(io, { ok, targets, clis, preflight: { ok: preflightOk, lines } });
  else {
    io.out(`Dressed for: ${targets.join(', ')}`);
    for (const x of clis) io.out(x.ok ? `ok    ${x.target}: ${x.cli} ${x.version}` : `FAIL  ${x.target}: ${x.cli} is not on PATH. Install it: ${x.install}`);
    for (const l of lines) io.out(l);
    if (pf.status === null) io.out('FAIL  bash is not on PATH, so fb.sh preflight could not run.');
  }
  return ok ? 0 : 1;
}

/**
 * `flowbench run <repo> [<command> [<input>...]]`: puts this FlowBench's fb.sh in place for the
 * harness's own checks. Runs are the engine service's now (docs/cutover-spec.md): with a command it
 * says where a run starts (the app's Run dialog, or the MCP tool start_run) instead of walking one
 * in this process.
 */
function runIn(repo: string, command: string | undefined, input: string[], io: IO): number | Promise<number> {
  const snap = readTarget(repo);
  if (!snap.lock) throw new InputError(`${repo} is not dressed: there is no .flowbench/lock.json. Dress it first (flowbench dress <harness> ${repo} --apply).`, 1);
  const file = installEngine(repo);
  io.out(`Run engine ${ENGINE.version} is in place: ${file}`);
  if (!command) {
    io.out(`Start a run with: flowbench run ${repo} <command> [input]`);
    return 0;
  }
  io.err(`Runs start on FlowBench's engine service now: start ${commandOf(command)} from the app's Run dialog, or with the MCP tool start_run.${input.length ? ' Your input was not used.' : ''}`);
  return 1;
}

/**
 * The command as typed. Git Bash turns `/ship` into a Windows path (`C:/Program Files/Git/ship`)
 * before FlowBench sees it: a command is one word, so a path's last part is the command meant.
 */
export function commandOf(typed: string): string {
  if (!/^(?:[A-Za-z]:)?[\\/].*[\\/]/.test(typed)) return typed;
  return `/${typed.split(/[\\/]/).pop()}`;
}

/** Print the diagnostics that stopped a compile (summary line first) and return 1. */
function failed(io: IO, asJson: boolean, file: string, diags: Diagnostic[]): number {
  if (asJson) json(io, diags);
  else for (const l of validateLines(file, diags)) io.out(l);
  return 1;
}

function exec(c: Command, io: IO): number | Promise<number> {
  switch (c.cmd) {
    case 'help':
      io.out(USAGE);
      return 0;

    case 'validate': {
      const r = readWorkflow(c.file);
      const diags = r.ok ? validate(r.json, { targets: c.targets, ...(c.way ? { wayOfWorking: true } : {}) }) : r.diagnostics;
      if (c.json) json(io, diags);
      else for (const l of validateLines(c.file, diags)) io.out(l);
      return hasErrors(diags) ? 1 : 0;
    }

    case 'compile': {
      const r = readWorkflow(c.file);
      if (!r.ok) return failed(io, c.json, c.file, r.diagnostics);
      const res = compile(r.json, { kit: KIT, compilerVersion: COMPILER_VERSION, ...(c.targets ? { targets: c.targets } : {}), ...(c.way ? { wayOfWorking: 'skill' as const } : {}) });
      if (!res.ok || !res.tree) return failed(io, c.json, c.file, res.diagnostics);
      const tree = res.tree;
      const warnings = res.diagnostics;
      const w = writeTree(c.out, tree, c.force);
      if (c.json) {
        json(io, { ok: true, out: c.out, hash: tree.hash, sourceHash: tree.sourceHash, files: tree.files.map((f) => f.path), removed: w.removed, diagnostics: warnings });
        return 0;
      }
      io.out(
        `Compiled ${c.file} into ${c.out}: ${w.written} files` +
          (w.removed.length ? `, ${w.removed.length} from the previous compile removed` : '') +
          (warnings.length ? `, ${warnings.length} warning${warnings.length === 1 ? '' : 's'}` : '') +
          '.',
      );
      for (const p of w.removed) io.out(`DELETE ${p}`);
      for (const d of validateLines(c.file, warnings).slice(1)) io.out(d);
      io.out(`Next: flowbench dress ${c.out} <repo>`);
      return 0;
    }

    case 'dress':
    case 'undress': {
      const target = resolve(c.target);
      if (!isDir(target)) throw new InputError(`${c.target} is not a folder. Give the path to the repo to ${c.cmd}.`);
      let harness: FileTree | undefined;
      if (c.cmd === 'dress') {
        const r = loadTree(c.harness, c.targets, c.way);
        if (!r.ok) return failed(io, c.json, c.harness, r.diagnostics);
        harness = r.tree;
      }
      const opts: DressOptions = {
        dryRun: !c.apply,
        ...(c.force ? { force: true } : {}),
        ...(c.allowDirty ? { allowDirty: true } : {}),
        ...(c.noGit ? { noGit: true } : {}),
        ...(c.cmd === 'dress' && Object.keys(c.set).length ? { set: c.set } : {}),
      };
      const snapshot = readTarget(target, harness);
      const plan = harness ? planDress(harness, snapshot, opts) : planUndress(snapshot, opts);
      const conflicts = plan.summary.conflict > 0;
      const say = (l: string) => {
        if (!c.json) io.out(l);
      };
      if (c.json) json(io, plan);
      else for (const l of planLines(c.cmd, c.target, plan)) io.out(l);
      if (plan.blockers.length) {
        say('Nothing was written.');
        return 1;
      }
      const noop = planIsNoop(plan, snapshot, harness) && !hasLegacyBase(target);
      if (noop) {
        say(`Nothing to do: ${c.target} is already ${c.cmd === 'dress' ? `dressed with ${plan.harness.name} ${plan.harness.version}` : 'undressed'}.`);
        return conflicts ? 1 : 0;
      }
      if (!c.apply) {
        say(`Dry run: nothing was written. Run again with --apply to ${c.cmd} ${c.target}.`);
        return conflicts ? 1 : 0;
      }
      applyPlan(target, plan, snapshot, harness);
      if (c.cmd === 'dress')
        say(
          `Dressed ${c.target} with ${plan.harness.name} ${plan.harness.version}.` +
            (conflicts ? ' Some files are in conflict: merge each <path>.flowbench-new by hand, then delete it.' : '') +
            ` Next: commit the new files (a run refuses to start while harness files are uncommitted), then check it with \`flowbench doctor ${c.target}\`.`,
        );
      else say(`Undressed ${c.target}: ${plan.harness.name} ${plan.harness.version} is removed.`);
      return conflicts ? 1 : 0;
    }

    case 'doctor':
      return doctor(resolve(c.target), c.json, io);

    case 'run':
      return runIn(resolve(c.target), c.command, c.input, io);

    case 'diff': {
      const a = loadTree(c.a, c.targets, c.way);
      if (!a.ok) return failed(io, c.json, c.a, a.diagnostics);
      const b = loadTree(c.b, c.targets, c.way);
      if (!b.ok) return failed(io, c.json, c.b, b.diagnostics);
      const d = diffTrees(a.tree, b.tree);
      if (c.json) json(io, d);
      else for (const l of diffLines(c.a, c.b, d)) io.out(l);
      return d.same ? 0 : 1;
    }
  }
}
