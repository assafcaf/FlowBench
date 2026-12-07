/**
 * The run tools' configuration: read from the environment under `FLOWBENCH_TOOLS_`, as the
 * workflow tools' is, with command-line flags for what the Assistant fills per conversation,
 * proven before anything starts. A problem is named by variable, never by value (SE2). The grant is
 * not configuration: only the path of its file is, and the file is read on use.
 */
import { isAbsolute } from 'node:path';
import { RunId, fail, ok, readConfig, type Result } from '@flowbench/contracts';
import { z } from 'zod';

export const ENV_PREFIX = 'FLOWBENCH_TOOLS_';

/** One request to the Gateway has 30 s, as the workflow tools' (WTA3). */
export const DEFAULT_TIMEOUT_MS = 30_000;

const absolute = z.string().refine(isAbsolute, { error: 'must be an absolute path' });

const Schema = z.object({
  /** The Gateway's base URL: http or https, no path, query or credentials. */
  FLOWBENCH_TOOLS_GATEWAY_URL: z.url({ protocol: /^https?$/ }).refine((u) => {
    const url = new URL(u);
    return url.pathname === '/' && url.search === '' && url.username === '' && url.password === '';
  }, { error: 'must be an http(s) URL with no path, query or credentials' }),
  /** The talk's ref: the run (`<run>`), or the run and the card it was opened from (`<run>:<card>`). */
  FLOWBENCH_TOOLS_RUN: z.string().transform((ref, ctx) => {
    const r = RunId.safeParse(ref.split(':')[0]);
    if (!r.success) {
      ctx.addIssue({ code: 'custom', message: 'must name a run: <run> or <run>:<card>' });
      return z.NEVER;
    }
    return r.data;
  }),
  /** The file holding the person's grant for this turn. */
  FLOWBENCH_TOOLS_GRANT_FILE: absolute,
  FLOWBENCH_TOOLS_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(DEFAULT_TIMEOUT_MS),
});

export interface RunToolsConfig {
  /** The Gateway's base URL, without a trailing slash. */
  gatewayUrl: string;
  run: string;
  grantFile: string;
  timeoutMs: number;
}

const FLAGS: Readonly<Record<string, string>> = {
  '--gateway': 'FLOWBENCH_TOOLS_GATEWAY_URL',
  '--run': 'FLOWBENCH_TOOLS_RUN',
  '--grant-file': 'FLOWBENCH_TOOLS_GRANT_FILE',
};

/** The command line over the environment: `--run`, `--gateway` and `--grant-file` (or `--name=value`) set their variable. */
export function withArgs(env: Readonly<Record<string, string | undefined>>, argv: readonly string[]): Result<Record<string, string | undefined>> {
  const out: Record<string, string | undefined> = { ...env };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const variable = FLAGS[name];
    // named by position, never by text: a stray argument may be a value that must not be echoed (SE2)
    if (variable === undefined) return fail('invalid', `Argument ${String(i + 1)} is not a flag of this server. Use --run, --gateway or --grant-file.`);
    const value = eq === -1 ? argv[(i += 1)] : arg.slice(eq + 1);
    if (value === undefined || value === '') return fail('invalid', `The flag ${name} needs a value.`);
    out[variable] = value;
  }
  return ok(out);
}

export function runToolsConfig(env: Readonly<Record<string, string | undefined>>): Result<RunToolsConfig> {
  const r = readConfig(Schema, env, ENV_PREFIX);
  if (!r.ok) return r;
  const c = r.value;
  return ok({ gatewayUrl: new URL(c.FLOWBENCH_TOOLS_GATEWAY_URL).origin, run: c.FLOWBENCH_TOOLS_RUN, grantFile: c.FLOWBENCH_TOOLS_GRANT_FILE, timeoutMs: c.FLOWBENCH_TOOLS_TIMEOUT_MS });
}
