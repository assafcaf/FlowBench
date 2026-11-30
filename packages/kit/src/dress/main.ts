/**
 * bin/dress.mjs: dress or undress a target repo with the harness this file ships in.
 *
 *   node bin/dress.mjs dress   [<target>] [--apply] [--force] [--allow-dirty] [--no-git] [--set k=v]... [--json] [--harness <dir>]
 *   node bin/dress.mjs undress [<target>] [--apply] [--force] [--json]
 *
 * Dry run by default: print the plan and write nothing. --apply writes it (lock last).
 * Exit 0 = done (or a clean dry run), 1 = blockers or conflicts, 2 = usage error.
 */
import { existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { planDress, planIsNoop, planUndress } from '@flowbench/core';
import type { DressOptions, DressPlan } from '@flowbench/schema';
import { applyPlan, hasLegacyBase, readHarness, readTarget } from './fs.js';

const USAGE = `Usage:
  install.sh   [<target repo>] [--apply] [--force] [--allow-dirty] [--no-git] [--set name=value]... [--json]
  uninstall.sh [<target repo>] [--apply] [--force] [--json]

Without --apply nothing is written: the plan is printed so you can check it first.`;

const LABEL: Record<string, string> = {
  create: 'CREATE', update: 'UPDATE', skip: 'SKIP', merge: 'MERGE', conflict: 'CONFLICT',
  keep: 'KEEP', delete: 'DELETE', orphan: 'ORPHAN', backup: 'BACKUP',
};

function summaryLine(p: DressPlan): string {
  const s = p.summary;
  const parts = [
    `+${s.create} new`,
    `~${s.update + s.merge + s.backup} changed`,
    `-${s.delete} removed`,
    `${s.keep + s.orphan} kept`,
    `${s.skip} unchanged`,
  ];
  if (s.conflict) parts.push(`${s.conflict} conflict${s.conflict === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

function printPlan(p: DressPlan): void {
  for (const st of p.steps) {
    if (st.action === 'skip') continue;
    const why = ['conflict', 'orphan', 'keep', 'backup'].includes(st.action) ? `: ${st.reason}` : '';
    console.log(`${LABEL[st.action]} ${st.path}${why}`);
  }
  for (const b of p.blockers) console.log(`BLOCKED ${b}`);
  console.log(summaryLine(p));
}

function fail(msg: string, code = 2): never {
  console.error(msg);
  process.exit(code);
}

const OPTIONS = {
  apply: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  force: { type: 'boolean' },
  'allow-dirty': { type: 'boolean' },
  'no-git': { type: 'boolean' },
  json: { type: 'boolean' },
  set: { type: 'string', multiple: true },
  harness: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

/** The options each mode takes; any other one is a usage error (exit 2). */
const ALLOWED: Record<'dress' | 'undress', ReadonlyArray<keyof typeof OPTIONS>> = {
  dress: ['apply', 'dry-run', 'force', 'allow-dirty', 'no-git', 'json', 'set', 'harness', 'help'],
  undress: ['apply', 'dry-run', 'force', 'json', 'help'],
};

const SCRIPT = { dress: 'install.sh', undress: 'uninstall.sh' } as const;

function main(argv: string[]): number {
  const [mode, ...rest] = argv;
  if (mode !== 'dress' && mode !== 'undress') fail(USAGE);
  const me = SCRIPT[mode];
  const known = ALLOWED[mode].filter((k) => k !== 'harness' && k !== 'help').map((k) => (k === 'set' ? '--set name=value' : `--${k}`)).join(' ');
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '--') break;
    if (!a.startsWith('-') || a === '-') continue;
    const name = a.startsWith('--') ? a.slice(2).split('=')[0]! : a === '-h' ? 'help' : a;
    if (!(ALLOWED[mode] as readonly string[]).includes(name))
      fail(`${me}: unknown option "${a}". It takes: ${known}.\n\n${USAGE}`);
    if (OPTIONS[name as keyof typeof OPTIONS].type === 'string' && !a.includes('=')) i++; // its value
  }
  let parsed;
  try {
    parsed = parseArgs({ args: rest, allowPositionals: true, strict: true, options: OPTIONS });
  } catch (e) {
    fail(`${me}: ${(e as Error).message}\n\n${USAGE}`);
  }
  const { values: o, positionals } = parsed;
  if (o.help) {
    console.log(USAGE);
    return 0;
  }
  if (positionals.length > 1) fail(`${me}: give one target repo, not ${positionals.length}: ${positionals.join(' ')}.\n\n${USAGE}`);
  const target = resolve(positionals[0] ?? '.');
  if (!existsSync(target) || !statSync(target).isDirectory()) fail(`${me}: ${target} is not a folder.`);
  const set: Record<string, string> = {};
  for (const kv of o.set ?? []) {
    const i = kv.indexOf('=');
    if (i < 1) fail(`${me}: --set needs name=value, got "${kv}".`);
    set[kv.slice(0, i)] = kv.slice(i + 1);
  }
  const apply = !!o.apply && !o['dry-run'];
  const opts: DressOptions = {
    dryRun: !apply,
    ...(o.force ? { force: true } : {}),
    ...(o['allow-dirty'] ? { allowDirty: true } : {}),
    ...(o['no-git'] ? { noGit: true } : {}),
    ...(Object.keys(set).length ? { set } : {}),
  };

  const harnessDir = resolve(o.harness ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'));
  let harness;
  if (mode === 'dress') {
    try {
      harness = readHarness(harnessDir);
    } catch (e) {
      fail((e as Error).message, 1);
    }
  }
  const snapshot = readTarget(target, harness);
  const plan = harness ? planDress(harness, snapshot, opts) : planUndress(snapshot, opts);
  const conflicts = plan.summary.conflict > 0;

  if (o.json) console.log(JSON.stringify(plan, null, 2));
  else printPlan(plan);
  if (plan.blockers.length) {
    if (!o.json) console.log('Nothing was written.');
    return 1;
  }
  const noop = planIsNoop(plan, snapshot, harness) && !hasLegacyBase(target);
  if (!apply) {
    if (!o.json)
      console.log(noop ? 'Nothing to do.' : `Dry run: nothing was written. Run again with --apply to ${mode === 'dress' ? 'dress' : 'undress'} ${target}.`);
    return conflicts ? 1 : 0;
  }
  if (noop) {
    if (!o.json) console.log(`Nothing to do: ${target} is already ${mode === 'dress' ? `dressed with ${plan.harness.name} ${plan.harness.version}` : 'undressed'}.`);
    return conflicts ? 1 : 0;
  }
  applyPlan(target, plan, snapshot, harness);
  if (!o.json) {
    if (mode === 'dress')
      console.log(
        `Dressed ${target} with ${plan.harness.name} ${plan.harness.version}.` +
          (conflicts ? ' Some files are in conflict: merge each <path>.flowbench-new by hand, then delete it.' : '') +
          ' Next: commit the new files (a run refuses to start while harness files are uncommitted), then check it with `bash .flowbench/bin/fb.sh preflight`.',
      );
    else console.log(`Undressed ${target}: the harness ${plan.harness.name} ${plan.harness.version} is removed.`);
  }
  return conflicts ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`dress: ${(e as Error).message}`);
  process.exitCode = 1;
}
