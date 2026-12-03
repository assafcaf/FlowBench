/**
 * The import command's wiring: the disk, this repository's compiler and kit, and a Gateway client
 * signed in with the person's access token (read from its file on use, never printed). Wiring
 * only; every rule is in cli.ts, convert.ts and disk.ts, and tested there.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { openCompiler } from '@flowbench/compiler';
import { fail, ok, type Result } from '@flowbench/contracts';
import { GatewayClient } from '@flowbench/gateway-client';
import { KIT } from '@flowbench/kit';
import { importOldRuns, type ImportDeps } from './cli.js';
import { findOldRuns } from './disk.js';

/** `FLOWBENCH_ENGINE_REPOS`: repository names to their absolute paths here. */
export function readRepos(text: string | undefined): Result<Record<string, string>> {
  if (text === undefined || text.trim() === '') return ok({});
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return fail('invalid', 'FLOWBENCH_ENGINE_REPOS is not JSON. Set it to {"<name>": "<absolute path>", …}.');
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail('invalid', 'FLOWBENCH_ENGINE_REPOS must be an object of repository names to paths.');
  const out: Record<string, string> = {};
  for (const [name, path] of Object.entries(v)) {
    if (typeof path !== 'string') return fail('invalid', `FLOWBENCH_ENGINE_REPOS: the path of ${name} is not text.`);
    out[name] = path;
  }
  return ok(out);
}

/** The real dependencies, on this machine. */
export function nodeDeps(env: Readonly<Record<string, string | undefined>>, say: (line: string) => void): Result<ImportDeps> {
  const compiler = openCompiler({ nodeVersion: process.versions.node, env, kit: KIT, onError: (e) => { say(`compiler: ${e.message}`); }, version: '0.1.0' });
  if (!compiler.ok) return compiler;
  const c = compiler.value;
  return ok({
    find: findOldRuns,
    compile: (doc) => c.plan(doc),
    write: (path, text) => writeFile(path, text, 'utf8'),
    mkdir: async (dir) => {
      await mkdir(dir, { recursive: true });
    },
    gateway: async (url, tokenFile) => {
      const token = (await readFile(tokenFile, 'utf8')).trim();
      const signed = await new GatewayClient({ url, client: 'cli' }).signIn(token);
      if (!signed.ok) return signed;
      const session = signed.value.session;
      const client = new GatewayClient({ url, client: 'cli', session: () => session });
      return ok((part) => client.importRun(part));
    },
    say,
  });
}

/* v8 ignore start: the process entry */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const say = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };
  const repos = readRepos(process.env['FLOWBENCH_ENGINE_REPOS']);
  const deps = nodeDeps(process.env, say);
  if (!repos.ok || !deps.ok) {
    say(!repos.ok ? repos.error.message : !deps.ok ? deps.error.message : '');
    process.exitCode = 2;
  } else process.exitCode = await importOldRuns(process.argv.slice(2), repos.value, deps.value);
}
/* v8 ignore stop */
