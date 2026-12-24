/** Shared bits for the e2e tests: the built CLI, throwaway git repos, tree hashes. */
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executablesOf } from '@flowbench/kit/node';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CLI = join(ROOT, 'packages/cli/dist/cli.js');
export const FIXTURE = join(ROOT, 'fixtures/pad-like/workflow.json');
export const FIXTURE_V2 = join(ROOT, 'fixtures/pad-like/workflow.v2.json');

export const tmp = (name: string): string => mkdtempSync(join(tmpdir(), `fb-e2e-${name}-`));

export interface Run {
  code: number;
  out: string;
  err: string;
}
const done = (r: SpawnSyncReturns<string>): Run => ({ code: r.status ?? -1, out: r.stdout, err: r.stderr });

/** `flowbench <args>` with the built CLI. */
export const fb = (...args: string[]): Run => done(spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' }));

/** `flowbench <args> --json`, parsed. */
export function fbJson<T = Record<string, unknown>>(...args: string[]): { code: number; json: T } {
  const r = fb(...args, '--json');
  try {
    return { code: r.code, json: JSON.parse(r.out) as T };
  } catch {
    throw new Error(`flowbench ${args.join(' ')} --json printed no JSON (exit ${r.code}):\n${r.out}\n${r.err}`);
  }
}

export const sh = (cwd: string, cmd: string, args: string[], env?: Record<string, string>): Run => done(spawnSync(cmd, args, { cwd, encoding: 'utf8', ...(env ? { env: { ...process.env, ...env } } : {}) }));

export function git(repo: string, ...args: string[]): string {
  const r = sh(repo, 'git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgsign=false', ...args]);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed:\n${r.err}`);
  return r.out;
}

export const commit = (repo: string, msg: string): string => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '--allow-empty', '-m', msg);
  return git(repo, 'rev-parse', 'HEAD').trim();
};

/** The user's own files before any dress: their settings (one-line arrays, on purpose) and CLAUDE.md. */
export const USER_SETTINGS = '{\n  "permissions": {\n    "allow": ["Bash(ls:*)", "Bash(npm test)"],\n    "deny": ["Read(.env)"]\n  },\n  "model": "sonnet"\n}\n';
export const USER_CLAUDE_MD = '# Sample app\n\nRun `npm test` before you commit.\nNever touch `vendor/`.\n';

/** A throwaway git repo with its own .claude/settings.json and CLAUDE.md, committed. */
export function userRepo(): { dir: string; pre: string } {
  const dir = tmp('repo');
  const put = (p: string, c: string) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  };
  put('.claude/settings.json', USER_SETTINGS);
  put('CLAUDE.md', USER_CLAUDE_MD);
  put('src/index.js', 'export const add = (a, b) => a + b;\n');
  put('package.json', '{ "name": "sample", "private": true, "scripts": { "test": "node -e 0" } }\n');
  git(dir, 'init', '-q');
  git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main'); // git 2.23 has no init -b
  return { dir, pre: commit(dir, 'sample app') };
}

export const read = (dir: string, p: string): string => readFileSync(join(dir, p), 'utf8');

export function walk(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(dir, rel)).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    if (statSync(join(dir, r)).isDirectory()) out.push(...walk(dir, r));
    else out.push(r);
  }
  return out;
}

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

/** FileTree.hash, worked out independently: sha256 over "path\0(755|644)\0sha256\n" in path order. */
export function treeHashOf(files: Array<{ path: string; bytes: Uint8Array; executable: boolean }>): string {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return sha(sorted.map((f) => `${f.path}\0${f.executable ? 755 : 644}\0${sha(f.bytes)}\n`).join(''));
}

/** The tree hash of a folder on disk (executable = any x bit; on Windows, which keeps none,
 *  what the harness says, as readHarness does). */
export const dirHash = (dir: string): string => {
  const paths = walk(dir);
  const exe = process.platform === 'win32' ? executablesOf(paths.map((p) => ({ path: p, content: readFileSync(join(dir, p), 'utf8') }))) : undefined;
  return treeHashOf(paths.map((p) => ({ path: p, bytes: readFileSync(join(dir, p)), executable: exe ? exe.has(p) : (statSync(join(dir, p)).mode & 0o111) !== 0 })));
};

/** Plan step actions by path, from a `dress --json` / `undress --json` plan. */
export const actionsOf = (plan: { steps: Array<{ path: string; action: string }> }): Record<string, string> =>
  Object.fromEntries(plan.steps.map((s) => [s.path, s.action]));

/**
 * The Gateway's Registry door (`POST /__flowbench/gateway/v1/registry`) for a browser context: a
 * static `vite preview` has none, so each context gets a fresh Registry in this process. It builds
 * the envelope the Gateway would (id, time, actor, key from the `idempotency-key` header).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function registryDoor(ctx: any): Promise<(type: string, body: unknown) => Promise<unknown>> {
  const { Registry, SqliteRegistryStore } = await import('@flowbench/registry');
  const { runPlan } = await import('@flowbench/core');
  const judge = (doc: unknown): unknown => {
    const p = runPlan(doc);
    // the harness hash and its build are placeholders: no run in these tests dresses a repository
    const build = { source: `sha256:${'0'.repeat(64)}`, files: [{ path: 'README.md', policy: 'managed', executable: false, sha256: createHash('sha256').update('').digest('hex'), content: '' }] };
    if (p.ok) return { runnable: true, plan: p.plan, harness: `sha256:${'0'.repeat(64)}`, build };
    return { runnable: false, problems: p.diagnostics.filter((d) => d.level === 'error').map((d) => ({ message: d.message, rule: d.rule })) };
  };
  const registry = new Registry({
    store: new SqliteRegistryStore(':memory:'),
    // judged by core's run plan, as the Compiler does (QA P13-1: Run reads the Registry's verdict); the harness hash is a placeholder
    definitions: { compiler: 'e2e (core run plan, no kit)', compile: (doc: unknown) => Promise.resolve(judge(doc)) },
    now: () => new Date().toISOString(),
    newId: () => randomUUID(),
    onError: () => {},
    version: '0.0.0',
    upgrade: () => undefined,
  });
  const status: Record<string, number> = { invalid: 400, not_found: 404, conflict: 409, refused: 422, incompatible: 426, unavailable: 503 };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await ctx.route('**/__flowbench/gateway/v1/registry', async (route: any) => {
    const req = route.request();
    const sent = JSON.parse(req.postData() ?? '{}') as { type: string; v: number; body: unknown };
    const key = (await req.allHeaders())['idempotency-key'] as string | undefined;
    const r = await registry.handle({ id: randomUUID(), type: sent.type, v: sent.v, at: new Date().toISOString(), by: { client: 'web', person: 'e2e' }, ...(key ? { idempotencyKey: key } : {}), body: sent.body });
    await route.fulfill({ status: r.ok ? 200 : (status[r.error.code] ?? 500), contentType: 'application/json', body: JSON.stringify(r.ok ? r.value : r.error) });
  });
  return async (type, body) => {
    const r = await registry.handle({ id: randomUUID(), type, v: 1, at: new Date().toISOString(), by: { client: 'gateway', person: 'e2e' }, idempotencyKey: randomUUID(), body });
    if (!r.ok) throw new Error(r.error.message);
    return r.value;
  };
}

/** The task list the e2e agent writes for Implement: the run's own words, which may look like anything. */
export const TASKS: readonly string[] = ['- T1: Add the theme tokens', '- T2: Wire the theme toggle', '- T3: Remember the choice'];

/**
 * Rule codes never show as text (QA, P13 follow-up; the mock's audit did the same): a problem is a
 * sentence, and its rule is kept in a field, a data attribute or a tooltip. Fails naming the code
 * and the words around it when the page's visible text holds one of the validator's rule ids. Words
 * the run's agent wrote (TASKS) are its content, not the app's, and are read past.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function noRuleCodes(p: any): Promise<void> {
  const { RULES } = await import('@flowbench/core');
  const ids = Object.keys(RULES).sort((a, b) => b.length - a.length);
  const code = new RegExp(`(?<![\\w-])(${ids.join('|')})(?![\\w-])`);
  const text: unknown = await p.evaluate(() => document.body.innerText);
  if (typeof text !== 'string') throw new Error('The page has no text to read.');
  const ours = TASKS.map((t) => t.slice(2)).reduce((left, written) => left.split(written).join(' '), text);
  const hit = code.exec(ours);
  if (hit) throw new Error(`Visible text shows the rule code ${String(hit[1])}: "…${ours.slice(Math.max(0, hit.index - 60), hit.index + 60).replace(/\s+/g, " ")}…"`);
}

/** A screenshot, after the page's visible text is checked for rule codes. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function look(p: any, options: Record<string, unknown>): Promise<unknown> {
  await noRuleCodes(p);
  return p.screenshot(options);
}

