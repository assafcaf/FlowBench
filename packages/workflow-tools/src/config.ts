/**
 * The tool server's configuration (docs/workflow-tools-spec.md WT14, WT15): read from the
 * environment under `FLOWBENCH_TOOLS_`, with command-line flags for what a launcher fills per
 * conversation, proven before anything starts. A problem is reported by variable name only, never
 * by value (SE2). The grant itself is not configuration: only the path of its file is, and the
 * file is read on use.
 */
import { isAbsolute } from 'node:path';
import { fail, ok, readConfig, type Result } from '@flowbench/contracts';
import { z } from 'zod';

export const ENV_PREFIX = 'FLOWBENCH_TOOLS_';

/** WTA3: one request to the Gateway has 30 s. */
export const DEFAULT_TIMEOUT_MS = 30_000;

const absolute = z.string().refine(isAbsolute, { error: 'must be an absolute path' });
const flag = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const Schema = z.object({
  /** The Gateway's base URL (`http://127.0.0.1:7430`): http or https, no path, query or credentials. */
  FLOWBENCH_TOOLS_GATEWAY_URL: z.url({ protocol: /^https?$/ }).refine((u) => {
    const url = new URL(u);
    return url.pathname === '/' && url.search === '' && url.username === '' && url.password === '';
  }, { error: 'must be an http(s) URL with no path, query or credentials' }),
  /** The project whose draft the tools act on: the Registry's project id. */
  FLOWBENCH_TOOLS_PROJECT: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'must be a project id: 1 to 64 lower-case letters, digits or dashes, not starting with a dash'),
  /** The file holding the person's grant for this conversation. */
  FLOWBENCH_TOOLS_GRANT_FILE: absolute,
  FLOWBENCH_TOOLS_READ_ONLY: flag.default(false),
  /** WT16: the file holding the turn's mode (`ask` or `edit`), read on each edit. */
  FLOWBENCH_TOOLS_MODE_FILE: absolute.optional(),
  /** WT18 (ADR-0067): the proposal the tools act on instead of the draft. */
  FLOWBENCH_TOOLS_PROPOSAL: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,39}$/, 'must be a proposal name: 1 to 40 lower-case letters, digits, ".", "_" or "-", starting with a letter or digit').optional(),
  FLOWBENCH_TOOLS_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(DEFAULT_TIMEOUT_MS),
});

export interface ToolsConfig {
  /** The Gateway's base URL, without a trailing slash. */
  gatewayUrl: string;
  project: string;
  grantFile: string;
  readOnly: boolean;
  /** WT16: edits are allowed only while this file says `edit`. */
  modeFile?: string;
  /** WT18: the proposal the tools read and save instead of the draft. */
  proposal?: string;
  timeoutMs: number;
}

/** Flags a launcher may pass instead of variables; each sets the variable it names. */
const FLAGS: Readonly<Record<string, string>> = {
  '--gateway': 'FLOWBENCH_TOOLS_GATEWAY_URL',
  '--project': 'FLOWBENCH_TOOLS_PROJECT',
  '--grant-file': 'FLOWBENCH_TOOLS_GRANT_FILE',
  '--mode-file': 'FLOWBENCH_TOOLS_MODE_FILE',
  '--proposal': 'FLOWBENCH_TOOLS_PROPOSAL',
};

/**
 * WT15: the command line over the environment. `--read-only` sets the read-only flag; `--project
 * <id>`, `--gateway <url>`, `--grant-file <path>`, `--mode-file <path>` and `--proposal <name>` (or `--name=value`) set their variable. An
 * unknown argument is refused by its position; a flag with no value, by the flag's name.
 */
export function withArgs(env: Readonly<Record<string, string | undefined>>, argv: readonly string[]): Result<Record<string, string | undefined>> {
  const out: Record<string, string | undefined> = { ...env };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--read-only') {
      out['FLOWBENCH_TOOLS_READ_ONLY'] = 'true';
      continue;
    }
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const variable = FLAGS[name];
    // named by position, never by text: a stray argument may be a value that must not be echoed (SE2)
    if (variable === undefined) return fail('invalid', `Argument ${String(i + 1)} is not a flag of this server. Use --read-only, --project, --gateway, --grant-file, --mode-file or --proposal.`);
    const value = eq === -1 ? argv[(i += 1)] : arg.slice(eq + 1);
    if (value === undefined || value === '') return fail('invalid', `The flag ${name} needs a value.`);
    out[variable] = value;
  }
  return ok(out);
}

export function toolsConfig(env: Readonly<Record<string, string | undefined>>): Result<ToolsConfig> {
  const r = readConfig(Schema, env, ENV_PREFIX);
  if (!r.ok) return r;
  const c = r.value;
  return ok({
    gatewayUrl: new URL(c.FLOWBENCH_TOOLS_GATEWAY_URL).origin,
    project: c.FLOWBENCH_TOOLS_PROJECT,
    grantFile: c.FLOWBENCH_TOOLS_GRANT_FILE,
    readOnly: c.FLOWBENCH_TOOLS_READ_ONLY,
    ...(c.FLOWBENCH_TOOLS_MODE_FILE !== undefined ? { modeFile: c.FLOWBENCH_TOOLS_MODE_FILE } : {}),
    ...(c.FLOWBENCH_TOOLS_PROPOSAL !== undefined ? { proposal: c.FLOWBENCH_TOOLS_PROPOSAL } : {}),
    timeoutMs: c.FLOWBENCH_TOOLS_TIMEOUT_MS,
  });
}
