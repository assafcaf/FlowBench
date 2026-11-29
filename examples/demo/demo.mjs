#!/usr/bin/env node
// FlowBench demo: make a throwaway sample project, compile the PAD-like workflow, dress the
// project with it, check it, and say how to start the workflow in Claude Code.
//
//   npm run demo                 # works in ./.demo (wiped and made again each time)
//   node examples/demo/demo.mjs <dir>
//
// Nothing outside <dir> is written (the CLI is built first if packages/cli/dist is missing).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = resolve(process.argv[2] ?? join(ROOT, '.demo'));
const rel = (p) => relative(ROOT, p) || '.';
const SAMPLE = join(DIR, 'sample-app');
const HARNESS = join(DIR, 'harness');
const CLI = join(ROOT, 'packages/cli/dist/cli.js');
const WORKFLOW = 'fixtures/pad-like/workflow.json';

const title = (t) => console.log(`\n── ${t} ${'─'.repeat(Math.max(0, 66 - t.length))}`);
/** Print the command as typed, run it, print what it printed. */
function run(cmd, args, { cwd = ROOT, shown = [cmd, ...args], tail = 0 } = {}) {
  console.log(`$ ${shown.join(' ')}`);
  const out = execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = out.replace(/\n$/, '').split('\n');
  if (tail && lines.length > tail) console.log(`  … ${lines.length - tail} lines as above …`);
  if (out) console.log((tail ? lines.slice(-tail) : lines).join('\n'));
  return out;
}
const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=FlowBench demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd: SAMPLE,
    encoding: 'utf8',
  });

/** Print a file of the sample like `cat` would, with Node (PowerShell has no `cat` to exec). */
function show(p) {
  console.log(`$ cat ${p}`);
  console.log(readFileSync(join(SAMPLE, p), 'utf8').replace(/\n$/, ''));
}

function put(p, content) {
  mkdirSync(dirname(join(SAMPLE, p)), { recursive: true });
  writeFileSync(join(SAMPLE, p), content);
}

/* ── 0. the CLI ── */
if (!existsSync(CLI)) {
  console.log('Building the flowbench CLI (first run only)…');
  for (const w of ['@flowbench/kit', '@flowbench/cli']) execFileSync('npm', ['run', 'build', '-w', w], { cwd: ROOT, stdio: 'ignore' });
}
const flowbench = (args, opts = {}) => run(process.execPath, [rel(CLI), ...args], { shown: ['flowbench', ...args], ...opts });

/* ── 1. a sample project with its own CLAUDE.md and settings.json ── */
title(`1. A sample project: ${rel(SAMPLE)}`);
rmSync(DIR, { recursive: true, force: true });
put('package.json', JSON.stringify({ name: 'sample-app', version: '1.0.0', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
put('src/cart.js', 'export const total = (items) => items.reduce((sum, i) => sum + i.price * i.qty, 0);\n');
put('test/cart.test.js', "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { total } from '../src/cart.js';\n\ntest('total adds price × qty', () => {\n  assert.equal(total([{ price: 2, qty: 3 }, { price: 1, qty: 1 }]), 7);\n});\n");
put('CLAUDE.md', '# sample-app\n\nA tiny shopping cart. Run `npm test` before you commit.\nKeep functions pure; no dependencies.\n');
put('.claude/settings.json', '{\n  "permissions": {\n    "allow": ["Bash(npm test)", "Bash(ls:*)"]\n  }\n}\n');
git('init', '-q');
git('symbolic-ref', 'HEAD', 'refs/heads/main'); // not `init -b main`: that needs git 2.28
git('add', '-A');
git('commit', '-q', '-m', 'sample app');
run('git', ['log', '--oneline'], { cwd: SAMPLE });
show('.claude/settings.json');

/* ── 2. compile ── */
title('2. Compile the PAD-like workflow into a harness');
flowbench(['compile', WORKFLOW, '--out', rel(HARNESS)]);

/* ── 3. dress ── */
title('3. Dress the sample project (a dry run first, then --apply)');
flowbench(['dress', rel(HARNESS), rel(SAMPLE)]);
flowbench(['dress', rel(HARNESS), rel(SAMPLE), '--apply'], { tail: 1 });

/* ── 4. what changed ── */
title('4. What the dress changed');
run('git', ['status', '--short'], { cwd: SAMPLE });
run('git', ['diff', '--', '.claude/settings.json'], { cwd: SAMPLE });

/* ── 5. commit, then check ── */
// worktree agents see only committed files, and a run starts only from a clean tree
title('5. Commit the harness, then check it');
const commitArgs = ['-c', 'user.name=FlowBench demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Dress with the ship harness'];
run('git', ['add', '-A'], { cwd: SAMPLE });
run('git', commitArgs, { cwd: SAMPLE, shown: ['git', 'commit', '-q', '-m', '"Dress with the ship harness"'] });
run('bash', ['.claude/flowbench/bin/fb.sh', 'preflight'], { cwd: SAMPLE });

/* ── 6. how to start ── */
const manifest = JSON.parse(readFileSync(join(SAMPLE, '.claude/flowbench/manifest.json'), 'utf8'));
title('6. Start the workflow in Claude Code');
for (const e of manifest.entries)
  console.log(`Entry skill "${e.skill}" (workflow "${e.workflow}"). In the project:\n\n  cd ${rel(SAMPLE)}\n  claude\n  > ${e.command} Add a 10% discount for orders over 100\n`);
console.log(`Take it off again with: flowbench undress ${rel(SAMPLE)} --apply`);
