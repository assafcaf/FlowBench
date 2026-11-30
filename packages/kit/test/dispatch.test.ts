/** fb.sh dispatch (exec targets): a hand-made launcher calls a stub agent CLI on PATH. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compile, targetOf } from '@flowbench/core';
import { KIT } from '../src/index.js';
import { FB, REPO_ROOT, fromBash, cleanTemps, git, gitRepo, run, tempDir, withEngine, writeFile } from './helpers.js';

afterAll(cleanTemps);

const MANIFEST = {
  format: 'flowbench.manifest/v1',
  harness: { name: 'ship', version: '0.1.0' },
  runDir: '.work/runs/{run}',
  entries: [{ trigger: 'start', command: '/ship', skill: 'ship', workflow: 'ship' }],
  workflows: [{ id: 'ship', steps: [{ id: 'start', kind: 'trigger' }, { id: 'review', kind: 'agent' }, { id: 'done', kind: 'end' }], loops: [], gates: [] }],
  scripts: [],
  params: [],
  permissions: { allow: [], ask: [], deny: [] },
};

/** The launcher contract: `launch.sh --info <agent>` → key=value lines (exit 1: unknown agent);
 *  `launch.sh <agent> <prompt-file> <out-dir>` runs it in the cwd and leaves out-dir/last.md. */
const LAUNCHER = `#!/usr/bin/env bash
if [ "$1" = --info ]; then
  case "$2" in dev|rev|silent|slow|asker|crash) echo "workspace=main" ;; wt) echo "workspace=worktree" ;; *) exit 1 ;; esac
  exit 0
fi
exec stubagent "$@"
`;

/** The stub CLI: what each agent "does". */
const STUB = `#!/usr/bin/env bash
agent="$1"; pf="$2"; out="$3"
inst="\${FLOWBENCH_STEP#*.}"; inst="\${inst//./-}"
mkdir -p "$CONC"; : >"$CONC/$inst"; ls "$CONC" | wc -l | tr -d ' ' >>"$CONC.log"
{ echo "$agent|$FLOWBENCH_RUN|$FLOWBENCH_STEP|$FLOWBENCH_TARGET|$PWD"; cat "$pf"; } >"$out/seen.txt"
case "$agent" in
  dev) sleep 1; printf 'Done it.\\n\\n\`REPORT %s DONE wrote x\`\\n' "$inst" >"$out/last.md" ;;
  rev) printf 'REPORT %s BLOCKED tests fail\\n' "$inst" >"$out/last.md" ;;
  silent) echo "I forgot" >"$out/last.md" ;;
  crash) echo "boom" >&2; exit 3 ;;
  slow) sleep 30 ;;
  wt) git rev-parse --abbrev-ref HEAD >"$out/branch"; printf 'REPORT %s DONE\\n' "$inst" >"$out/last.md" ;;
  asker)
    if [ "$FLOWBENCH_RESUME" = 1 ]; then printf 'REPORT %s DONE used %s\\n' "$inst" "$(head -n 1 "$pf")" >"$out/last.md"
    else echo "sess-42" >"$out/session"; printf 'REPORT %s ASK which database?\\n' "$inst" >"$out/last.md"; fi ;;
esac
rm -f "$CONC/$inst"
`;

const JOB = '.flowbench/jobs/ship/review.md';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function repo(): { d: string; env: Record<string, string> } {
  const d = gitRepo({ 'README.md': '# t\n', '.gitignore': '.work/\n' });
  const files: Record<string, string> = {
    [FB]: KIT.files['payload/flowbench/bin/fb.sh']!.content,
    '.flowbench/manifest.json': JSON.stringify(MANIFEST, null, 2) + '\n',
    '.flowbench/targets/codex/launch.sh': LAUNCHER,
    [JOB]: '# Review\\n\\nEnd with REPORT.\n',
  };
  for (const [p, c] of Object.entries(files)) writeFile(d, p, c, p.endsWith('.sh'));
  writeFile(d, '.flowbench/config.env', '# config\n');
  writeFile(d, '.flowbench/lock.json', JSON.stringify({ format: 'flowbench.lock/v1', files: Object.entries(files).map(([path, c]) => ({ path, sha256: sha(c), policy: 'managed' })) }, null, 2) + '\n');
  git(d, 'add', '-A');
  git(d, 'commit', '-q', '-m', 'kit');
  const bin = tempDir('bin');
  writeFile(bin, 'stubagent', STUB, true);
  // native paths: Git Bash converts a Windows PATH it is started with; forward slashes work in both
  const conc = join(tempDir('conc'), 'c').replace(/\\/g, '/');
  return { d, env: { PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`, CONC: conc } };
}

const fbe = (d: string, env: Record<string, string>, ...args: string[]) => (withEngine(d), run('bash', [FB, ...args], d, env));
function start(d: string, env: Record<string, string>): string {
  const r = fbe(d, env, 'run-start', 'ship');
  expect(r.code, r.err).toBe(0);
  return r.last.split(' ')[1]!;
}
const sess = (d: string, id: string, k: string, f: string) => readFileSync(join(d, '.work/runs', id, 'sessions', k, f), 'utf8');

describe('fb.sh dispatch', () => {
  it('runs one agent step through the launcher and prints its REPORT line', () => {
    const { d, env } = repo();
    const id = start(d, env);
    const r = fbe(d, env, 'dispatch', id, 'ship.review', 'dev', JOB, '--line', 'Spec: .work/runs/x/spec.md');
    expect(r.code, r.err).toBe(0);
    expect(r.lines).toEqual(['REPORT review DONE wrote x']);
    const seen = sess(d, id, 'ship.review', 'seen.txt').split('\n');
    expect(seen[0]).toMatch(new RegExp(`^dev\\|${id}\\|ship\\.review\\|codex\\|`));
    expect(seen[1]).toBe(`Run ${id}. Job: ${JOB}`);
    expect(seen[2]).toBe('Spec: .work/runs/x/spec.md');
    expect(readFileSync(join(d, '.work/runs', id, 'run.env'), 'utf8')).toMatch(/^target=codex$/m);
    expect(readFileSync(join(d, '.work/runs', id, 'steps/ship.review.status'), 'utf8').trim()).toBe('start');
    expect(readFileSync(join(d, '.work/runs', id, 'log.md'), 'utf8')).toContain('DISPATCH ship.review dev on codex');
  });

  it('BLOCKED passes through; no REPORT line, a crash and a timeout become BLOCKED', () => {
    const { d, env } = repo();
    const id = start(d, env);
    expect(fbe(d, env, 'dispatch', id, 'ship.review', 'rev', JOB).last).toBe('REPORT review BLOCKED tests fail');
    expect(fbe(d, env, 'dispatch', id, 'ship.review', 'silent', JOB).last).toBe('REPORT review BLOCKED no REPORT line');
    expect(fbe(d, env, 'dispatch', id, 'ship.review', 'crash', JOB).last).toBe('REPORT review BLOCKED codex exited 3 (boom)');
    const t0 = Date.now();
    expect(fbe(d, env, 'dispatch', id, 'ship.review', 'slow', JOB, '--timeout', '2').last).toBe('REPORT review BLOCKED timed out after 2s (exit 124)');
    expect(Date.now() - t0).toBeLessThan(20_000);
    // every fresh dispatch archives the session folder before
    const names = readdirSync(join(d, '.work/runs', id, 'sessions')).sort();
    expect(names).toEqual(['ship.review', 'ship.review.try2', 'ship.review.try3', 'ship.review.try4']);
  });

  it('--answer resumes the session of an ASK', () => {
    const { d, env } = repo();
    const id = start(d, env);
    expect(fbe(d, env, 'dispatch', id, 'ship.review', 'asker', JOB).last).toBe('REPORT review ASK which database?');
    expect(fbe(d, env, 'dispatch', id, 'ship.review', 'asker', JOB, '--answer', 'Postgres').last).toBe('REPORT review DONE used Postgres');
    expect(sess(d, id, 'ship.review', 'session').trim()).toBe('sess-42');
    // no session to answer → refused
    const bad = fbe(d, env, 'dispatch', id, 'ship.other', 'asker', JOB, '--answer', 'x');
    expect(bad.code).toBe(2);
    expect(bad.err).toContain('no session of ship.other');
  });

  it('--each fans out one instance per item, at most --max at once, reports in item order, skips done items', () => {
    const { d, env } = repo();
    const id = start(d, env);
    writeFile(d, `.work/runs/${id}/plan.md`, '# Plan\n\n- add model\n- add route\n- add view\n\nnot an item\n');
    const r = fbe(d, env, 'dispatch', id, 'ship.review', 'dev', JOB, '--each', 'plan.md', '--max', '2');
    expect(r.code, r.err).toBe(0);
    expect(r.lines).toEqual(['REPORT review-1 DONE wrote x', 'REPORT review-2 DONE wrote x', 'REPORT review-3 DONE wrote x']);
    expect(sess(d, id, 'ship.review.2', 'seen.txt').split('\n')[1]).toBe(`Run ${id}. Job: ${JOB}. Item 2: - add route`);
    const peaks = readFileSync(env.CONC! + '.log', 'utf8').trim().split('\n').map(Number);
    expect(Math.max(...peaks)).toBeLessThanOrEqual(2);
    // item 2 done → a second dispatch skips it; --item reruns just one
    writeFile(d, `.work/runs/${id}/steps/ship.review.2.status`, 'done\n');
    expect(fbe(d, env, 'dispatch', id, 'ship.review', 'dev', JOB, '--each', 'plan.md', '--max', '3').lines).toEqual([
      'REPORT review-1 DONE wrote x',
      'SKIPPED ship.review.2',
      'REPORT review-3 DONE wrote x',
    ]);
    expect(fbe(d, env, 'dispatch', id, 'ship.review', 'rev', JOB, '--each', 'plan.md', '--item', '2').lines).toEqual(['REPORT review-2 BLOCKED tests fail']);
    // --match picks the items; --first stops after the first DONE
    expect(fbe(d, env, 'dispatch', id, 'ship.review', 'dev', JOB, '--each', 'plan.md', '--match', 'route|view', '--first').lines).toEqual(['REPORT review-1 DONE wrote x']);
  });

  it('a worktree agent runs in its own worktree on its own branch', () => {
    const { d, env } = repo();
    const id = start(d, env);
    expect(fbe(d, env, 'dispatch', id, 'ship.review', 'wt', JOB).last).toBe('REPORT review DONE');
    expect(sess(d, id, 'ship.review', 'branch').trim()).toBe(`flowbench/${id}-ship.review-1`);
    expect(existsSync(join(d, '.work/wt', id, 'ship.review-1'))).toBe(true);
  });

  it('in a run with its own worktree: agents work there, and a worktree agent branches from the run branch', () => {
    const { d, env } = repo();
    const r = fbe(d, env, 'run-start', 'ship', '--new', '--worktree');
    expect(r.code, r.err).toBe(0);
    const id = r.last.split(' ')[1]!;
    const wt = join(d, '.work/run-wt', id);
    writeFile(wt, 'src/run.txt', 'run work\n');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-q', '-m', 'run work');
    expect(fbe(wt, env, 'dispatch', id, 'ship.review', 'dev', JOB).last).toBe('REPORT review DONE wrote x');
    expect(realpathSync(fromBash(sess(d, id, 'ship.review', 'seen.txt').split('\n')[0]!.split('|')[4]!))).toBe(realpathSync(wt));
    expect(fbe(d, env, 'dispatch', id, 'ship.fix', 'wt', JOB).last).toBe('REPORT fix DONE');
    const item = join(d, '.work/wt', id, 'ship.fix-1');
    expect(sess(d, id, 'ship.fix', 'branch').trim()).toBe(`flowbench/${id}-ship.fix-1`);
    expect(readFileSync(join(item, 'src/run.txt'), 'utf8')).toBe('run work\n');
    git(item, 'commit', '-q', '--allow-empty', '-m', 'item');
    expect(fbe(d, env, 'integrate', id, `flowbench/${id}-ship.fix-1`).last).toBe('INTEGRATE OK 1');
    expect(git(wt, 'log', '-1', '--format=%s').out.trim()).toBe(`flowbench ${id}: integrate flowbench/${id}-ship.fix-1`);
    expect(git(d, 'symbolic-ref', '--short', 'HEAD').out.trim()).toBe('main');
  });

  it('refuses an unknown agent, a job that is not the harness\'s, an edited launcher and a repo with no exec target', () => {
    const { d, env } = repo();
    const id = start(d, env);
    expect(fbe(d, env, 'dispatch', id, 'ship.review', 'nobody', JOB).err).toContain('not in the codex launcher');
    expect(fbe(d, env, 'dispatch', id, 'ship.review', 'dev', 'README.md').err).toContain('not a job file');
    writeFile(d, '.flowbench/targets/codex/launch.sh', LAUNCHER + '# edited\n', true);
    const ed = fbe(d, env, 'dispatch', id, 'ship.review', 'dev', JOB);
    expect(ed.code).toBe(2);
    expect(ed.err).toContain('differs from the dressed harness');
    const none = fbe(d, { ...env, FLOWBENCH_TARGET: 'pi' }, 'dispatch', id, 'ship.x', 'dev', JOB);
    expect(none.code).toBe(2);
    expect(none.err).toContain('no launcher for "pi"');
  });
});

/** A stub `codex` CLI: records its arguments and stdin, prints a thread.started event and
 *  writes the -o file with a REPORT line (an ASK first for the "asker" prompt). */
const CODEX_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$CONC.args"
o=""; prev=""
for a in "$@"; do [ "$prev" = -o ] && o="$a"; prev="$a"; done
cat >"$CONC.stdin"
inst="\${FLOWBENCH_STEP#*.}"; inst="\${inst//./-}"
echo '{"type":"thread.started","thread_id":"th-1"}'
if [ "$2" = resume ]; then printf 'REPORT %s DONE after %s\\n' "$inst" "$(head -n 1 "$CONC.stdin")" >"$o"
elif grep -q 'ASKME' "$CONC.stdin"; then printf 'REPORT %s ASK which database?\\n' "$inst" >"$o"
else printf 'Done.\\nREPORT %s DONE\\n' "$inst" >"$o"; fi
`;

describe('fb.sh dispatch with the compiled Codex launcher', () => {
  it('runs codex exec with the model, effort and sandbox roots, the role first on stdin, and resumes with --answer', () => {
    const src = JSON.parse(readFileSync(join(REPO_ROOT, 'fixtures/pad-like/workflow.targets.json'), 'utf8')) as unknown;
    const r = compile(src, { kit: KIT, compilerVersion: '0.1.0', targets: ['codex'] });
    expect(r.ok).toBe(true);
    const d = gitRepo({ 'README.md': '# t\n', '.gitignore': '.work/\n' });
    const locked: Array<{ path: string; sha256: string; policy: string }> = [];
    for (const f of r.tree!.files) {
      const to = targetOf(f.path);
      if (!to || !to.startsWith('.flowbench/')) continue;
      writeFile(d, to, f.content, f.executable);
      locked.push({ path: to, sha256: sha(f.content), policy: 'managed' });
    }
    writeFile(d, '.flowbench/lock.json', JSON.stringify({ format: 'flowbench.lock/v1', files: locked }, null, 2) + '\n');
    git(d, 'add', '-A');
    git(d, 'commit', '-q', '-m', 'dress');
    const bin = tempDir('bin');
    writeFile(bin, 'codex', CODEX_STUB, true);
    const conc = join(tempDir('conc'), 'c').replace(/\\/g, '/');
    const env = { PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`, CONC: conc };
    const id = start(d, env);
    const job = '.flowbench/jobs/ship/spec.md';
    const one = fbe(d, env, 'dispatch', id, 'ship.spec', 'spec-writer', job);
    expect(one.code, one.err).toBe(0);
    expect(one.lines).toEqual(['REPORT spec DONE']);
    const args = readFileSync(conc + '.args', 'utf8').trim().split('\n');
    expect(args[0]).toMatch(/^exec --json -o \S+last\.md -c approval_policy="never" -c sandbox_mode="workspace-write" -c sandbox_workspace_write\.writable_roots=\["[^"]+\.work\/runs","[^"]+\.git"\] -m gpt-5\.5 -c model_reasoning_effort="high" -$/);
    const stdin = readFileSync(conc + '.stdin', 'utf8');
    expect(stdin.startsWith(readFileSync(join(d, '.flowbench/agents/spec-writer.md'), 'utf8'))).toBe(true);
    expect(stdin.trimEnd().endsWith(`Run ${id}. Job: ${job}`)).toBe(true);
    expect(sess(d, id, 'ship.spec', 'session').trim()).toBe('th-1');
    // ASK, then the answer resumes the same thread
    expect(fbe(d, env, 'dispatch', id, 'ship.spec', 'spec-writer', job, '--line', 'ASKME').last).toBe('REPORT spec ASK which database?');
    expect(fbe(d, env, 'dispatch', id, 'ship.spec', 'spec-writer', job, '--answer', 'Postgres').last).toBe('REPORT spec DONE after Postgres');
    expect(readFileSync(conc + '.args', 'utf8').trim().split('\n').at(-1)).toMatch(/^exec resume --json .* th-1 -$/);
  });
});

/** A stub `pi`: records its arguments; prints the REPORT line as its final message on stdout. */
const PI_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$CONC.args"
last=""; for a in "$@"; do last="$a"; done
inst="\${FLOWBENCH_STEP#*.}"; inst="\${inst//./-}"
case "$last" in *ASKME*) printf 'REPORT %s ASK which database?\\n' "$inst" ;; Postgres*) printf 'REPORT %s DONE after %s\\n' "$inst" "$(printf '%s' "$last" | head -n 1)" ;; *) printf 'REPORT %s DONE\\n' "$inst" ;; esac
`;

describe('fb.sh dispatch with the compiled Pi launcher', () => {
  it('runs pi -a -p with the role, model, thinking, tools and one session per step, which --answer resumes', () => {
    const src = JSON.parse(readFileSync(join(REPO_ROOT, 'fixtures/pad-like/workflow.targets.json'), 'utf8')) as unknown;
    const r = compile(src, { kit: KIT, compilerVersion: '0.1.0', targets: ['pi'] });
    expect(r.ok).toBe(true);
    const d = gitRepo({ 'README.md': '# t\n', '.gitignore': '.work/\n' });
    const locked: Array<{ path: string; sha256: string; policy: string }> = [];
    for (const f of r.tree!.files) {
      const to = targetOf(f.path);
      if (!to || !to.startsWith('.flowbench/')) continue;
      writeFile(d, to, f.content, f.executable);
      locked.push({ path: to, sha256: sha(f.content), policy: 'managed' });
    }
    writeFile(d, '.flowbench/lock.json', JSON.stringify({ format: 'flowbench.lock/v2', files: locked }, null, 2) + '\n');
    git(d, 'add', '-A');
    git(d, 'commit', '-q', '-m', 'dress');
    const bin = tempDir('bin');
    writeFile(bin, 'pi', PI_STUB, true);
    const conc = join(tempDir('conc'), 'c').replace(/\\/g, '/');
    const env = { PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`, CONC: conc };
    const id = start(d, env);
    const job = '.flowbench/jobs/ship/spec.md';
    expect(fbe(d, env, 'dispatch', id, 'ship.spec', 'spec-writer', job).lines).toEqual(['REPORT spec DONE']);
    const sid = `${id}-ship.spec`.replace(/[^A-Za-z0-9._-]/g, '-');
    const args = readFileSync(conc + '.args', 'utf8').trim().split('\n');
    expect(args[0]).toMatch(new RegExp(`^-a -p --session-dir \\S+/sessions/ship\\.spec/pi --session-id ${sid.replace(/\./g, '\\.')} --append-system-prompt \\S+/\\.flowbench/agents/spec-writer\\.md --model anthropic/claude-opus-4-5 --thinking medium --tools read,grep,find,write,bash -- Run ${id}\\. Job: `));
    expect(sess(d, id, 'ship.spec', 'session').trim()).toBe(sid);
    expect(fbe(d, env, 'dispatch', id, 'ship.spec', 'spec-writer', job, '--line', 'ASKME').last).toBe('REPORT spec ASK which database?');
    expect(fbe(d, env, 'dispatch', id, 'ship.spec', 'spec-writer', job, '--answer', 'Postgres').last).toBe('REPORT spec DONE after Postgres');
    expect(readFileSync(conc + '.args', 'utf8').split(`--session-id ${sid} `)).toHaveLength(4);
  });
});
