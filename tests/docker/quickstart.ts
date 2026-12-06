/**
 * The README's Docker quick start is the script this test runs (ADR-0054 item 4), so the docs fail
 * CI when they drift from what works. It reads the `sh` block under "### With Docker, in short",
 * runs it line by line in a fresh folder, as a new person would, and checks the result.
 *
 * Two lines are not run as written, and only these: the `git clone` (this checkout's files are
 * copied instead, so the test is of this commit, not of main on GitHub), and the comment that
 * tells the person to put their sign-in in .env (the test writes a key, which is enough to start).
 * Every other line runs as is: if the README gains a step the test doesn't know, it runs it too.
 *
 * Then: the last line said where FlowBench runs and the page answers there; the repositories
 * folder, which nobody made, exists and the app's user may write in it (the entrypoint gave it
 * over, install #2); down, removing the volumes.
 *
 * Run: npx tsx tests/docker/quickstart.ts (Docker with compose v2, Node 24). Ports and the compose
 * project name are the shell's (they win over .env as compose reads it), so it runs beside other
 * stacks. FB_QUICKSTART_CA names a proxy certificate where the network needs one.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const WEB_PORT = process.env['FB_QUICKSTART_WEB_PORT'] ?? '15280';
const GATEWAY_PORT = process.env['FB_QUICKSTART_GATEWAY_PORT'] ?? '17530';
const PROJECT = `fbquick${String(process.pid)}`;

function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Quick start test failed: ${what}`);
  process.stdout.write(`   ✓ ${what}\n`);
}

/** The README's quick start block: its lines, comments included. */
export function quickStart(readme: string): string[] {
  const at = readme.indexOf('### With Docker, in short');
  if (at < 0) throw new Error('The README has no "### With Docker, in short" section.');
  const m = /```sh\n([\s\S]*?)```/u.exec(readme.slice(at));
  if (!m) throw new Error('The README\'s quick start has no ```sh block.');
  return m[1]!.split('\n').filter((l) => l.trim() !== '');
}

/** The folder a `git clone <address> [folder]` line makes (git's default: the address's last part, without .git). */
export function cloneOf(line: string): string | undefined {
  const m = /^git clone (\S+)(?: (\S+))?\s*$/u.exec(line);
  if (!m) return undefined;
  return m[2] ?? m[1]!.replace(/\/+$/u, '').split('/').pop()!.replace(/\.git$/u, '');
}

/** The script to run: the clone becomes a copy of this checkout, the sign-in comment writes a key. */
export function scriptOf(lines: string[], src: string): string {
  let cloned = false;
  let signedIn = false;
  const out = ['set -eu'];
  for (const l of lines) {
    const clone = cloneOf(l);
    if (clone !== undefined) {
      cloned = true;
      out.push(`mkdir ${clone} && (cd '${src}' && git ls-files -z | tar --null -T - -cf -) | (cd ${clone} && tar xf -)`);
    } else if (/^#.*in \.env:.*(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)/u.test(l)) {
      signedIn = true;
      out.push("printf '\\nANTHROPIC_API_KEY=sk-ant-quickstart-not-a-real-key\\n' >> .env");
    } else out.push(l);
  }
  if (!cloned) throw new Error('The quick start no longer clones the repository (git clone <address>): update this test with it.');
  if (!signedIn) throw new Error('The quick start no longer says where the sign-in goes in .env: update this test with it.');
  return out.join('\n');
}

function main(): void {
  const lines = quickStart(readFileSync(join(ROOT, 'README.md'), 'utf8'));
  const script = scriptOf(lines, ROOT);
  const home = mkdtempSync(join(tmpdir(), 'fb-quickstart-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    COMPOSE_PROJECT_NAME: PROJECT,
    FLOWBENCH_WEB_PUBLISH: WEB_PORT,
    FLOWBENCH_GATEWAY_PUBLISH: GATEWAY_PORT,
    ...(process.env['FB_QUICKSTART_CA'] ? { FLOWBENCH_PROXY_CA: process.env['FB_QUICKSTART_CA'] } : {}),
  };
  const dir = join(home, lines.map(cloneOf).find((x) => x !== undefined)!);
  const compose = (...args: string[]): string => execFileSync('docker', ['compose', ...args], { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    process.stdout.write(`\n── the README's quick start, in ${home}\n${script.split('\n').map((l) => `   $ ${l}`).join('\n')}\n`);
    const r = spawnSync('sh', ['-c', script], { cwd: home, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 30 * 60_000 });
    process.stdout.write(r.stdout);
    check(r.status === 0, `every line ran (exit ${String(r.status)})`);
    const url = /FlowBench is running at (http:\/\/127\.0\.0\.1:\d+)/u.exec(r.stdout)?.[1];
    check(url === `http://127.0.0.1:${WEB_PORT}`, `it said where FlowBench runs (${url ?? 'nothing'})`);
    // the published port can lag compose's "healthy" by a moment: a few tries, then fail
    let status = 0;
    for (let i = 0; i < 30 && status !== 200; i++) {
      status = spawnSync('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', url!], { encoding: 'utf8' }).stdout === '200' ? 200 : 0;
      if (status !== 200) spawnSync('sleep', ['2']);
    }
    check(status === 200, 'the page answers there');
    check(existsSync(join(dir, 'repos')), 'the repositories folder nobody made is there');
    const wrote = compose('exec', '-T', '-u', 'node', 'web', 'sh', '-c', 'touch /repos/.quickstart && rm /repos/.quickstart && echo ok').trim();
    check(wrote === 'ok', 'the app may write in it (a new repository or a clone can go there)');
  } catch (e) {
    process.stderr.write(`\n${e instanceof Error ? e.message : String(e)}\n`);
    try {
      process.stderr.write(compose('logs', '--no-color', '--tail', '100'));
    } catch {
      /* the logs are a help, not the result */
    }
    process.exitCode = 1;
  } finally {
    if (existsSync(join(dir, 'compose.yaml'))) {
      process.stdout.write('\n── down, removing the volumes\n');
      try {
        compose('down', '-v');
      } catch {
        /* nothing was up */
      }
    }
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
  if (process.exitCode === undefined) process.stdout.write('\nQuick start test passed.\n');
}
