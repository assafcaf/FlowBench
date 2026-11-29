/**
 * `flowbench` (04-architecture §7): validate, compile, dress, undress, diff.
 * run(argv, io) returns the exit code: 0 ok, 1 errors / conflicts / blockers / differences, 2 usage.
 */
import { resolve } from 'node:path';
import { compile, diffTrees, hasErrors, planDress, planIsNoop, planUndress, validate } from '@flowbench/core';
import { KIT } from '@flowbench/kit';
import { applyPlan, hasLegacyBase, readTarget } from '@flowbench/kit/node';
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

export function run(argv: string[], io: IO = stdio): number {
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

/** Print the diagnostics that stopped a compile (summary line first) and return 1. */
function failed(io: IO, asJson: boolean, file: string, diags: Diagnostic[]): number {
  if (asJson) json(io, diags);
  else for (const l of validateLines(file, diags)) io.out(l);
  return 1;
}

function exec(c: Command, io: IO): number {
  switch (c.cmd) {
    case 'help':
      io.out(USAGE);
      return 0;

    case 'validate': {
      const r = readWorkflow(c.file);
      const diags = r.ok ? validate(r.json, { targets: c.targets }) : r.diagnostics;
      if (c.json) json(io, diags);
      else for (const l of validateLines(c.file, diags)) io.out(l);
      return hasErrors(diags) ? 1 : 0;
    }

    case 'compile': {
      const r = readWorkflow(c.file);
      if (!r.ok) return failed(io, c.json, c.file, r.diagnostics);
      const res = compile(r.json, { kit: KIT, compilerVersion: COMPILER_VERSION, ...(c.targets ? { targets: c.targets } : {}) });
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
        const r = loadTree(c.harness, c.targets);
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
            ' Next: check it with `bash .claude/flowbench/bin/fb.sh preflight`, then commit.',
        );
      else say(`Undressed ${c.target}: ${plan.harness.name} ${plan.harness.version} is removed.`);
      return conflicts ? 1 : 0;
    }

    case 'diff': {
      const a = loadTree(c.a, c.targets);
      if (!a.ok) return failed(io, c.json, c.a, a.diagnostics);
      const b = loadTree(c.b, c.targets);
      if (!b.ok) return failed(io, c.json, c.b, b.diagnostics);
      const d = diffTrees(a.tree, b.tree);
      if (c.json) json(io, d);
      else for (const l of diffLines(c.a, c.b, d)) io.out(l);
      return d.same ? 0 : 1;
    }
  }
}
