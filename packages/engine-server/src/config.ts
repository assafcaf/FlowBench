/**
 * The engine process's configuration (docs/engine-service-spec.md §2, rule ES1): read from the
 * environment under `FLOWBENCH_ENGINE_`, proven before anything opens. A problem is reported by
 * variable name only, never by value (SE2).
 */
import { hostname } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fail, readConfig, type Result } from '@flowbench/contracts';
import { AgentCommand, AgentCommands, ServerDefs, harnessClash } from '@flowbench/agent-acp';
import { z } from 'zod';
import { MEMORY_FLOOR_MB } from './room.js';

export const ENV_PREFIX = 'FLOWBENCH_ENGINE_';

/** P1: the engine answers only this machine unless told otherwise (it trusts the Gateway, not the network). */
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 7431;
/** P2: a lease lasts 30 s; it is renewed every 10 s, so a crashed engine's runs are taken over within 30 s. */
export const DEFAULT_LEASE_MS = 30_000;
/** P3: an agent turn longer than 4 hours is a named failure, not a silent wait. */
export const DEFAULT_TURN_DEADLINE_MS = 4 * 60 * 60 * 1000;
/** P12: any effect but an agent turn (a script with no time limit of its own, a git move) is a named failure after 2 hours. */
export const DEFAULT_EFFECT_DEADLINE_MS = 2 * 60 * 60 * 1000;
/** P5: shutdown has 10 s to close runs, give back leases and close stores. */
export const DEFAULT_SHUTDOWN_MS = 10_000;

const absolute = z.string().refine(isAbsolute, { error: 'must be an absolute path' });
const ms = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

/** A repository's name: path segments that never climb (`org/app`), at most 200 characters. */
const RepoName = z.string().max(200).regex(/^[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/);

/** A variable that holds JSON, proven by `schema`; `what` says what it holds, never the value. */
function jsonVar<T>(schema: z.ZodType<T>, what: string) {
  return z.string().transform((text, ctx): T => {
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch {
      ctx.addIssue({ code: 'custom', message: `is not JSON (it is ${what})` });
      return z.NEVER;
    }
    const r = schema.safeParse(v);
    if (!r.success) {
      ctx.addIssue({ code: 'custom', message: `must be ${what}` });
      return z.NEVER;
    }
    return r.data;
  });
}

/** Repository name → absolute folder of its clone (P6), proven name by name. */
const Repos = jsonVar(z.record(RepoName, absolute), 'a JSON object of repository name to absolute folder');

const Schema = z.object({
  FLOWBENCH_ENGINE_DATA_DIR: absolute,
  FLOWBENCH_ENGINE_HOST: z.string().min(1).default(DEFAULT_HOST),
  FLOWBENCH_ENGINE_PORT: z.coerce.number().int().min(0).max(65_535).default(DEFAULT_PORT),
  FLOWBENCH_ENGINE_TOKEN_FILE: absolute,
  FLOWBENCH_ENGINE_SECRETS_DIR: absolute.optional(),
  FLOWBENCH_ENGINE_REPOS: Repos.default({}),
  FLOWBENCH_ENGINE_REPOS_ROOT: absolute.optional(),
  FLOWBENCH_ENGINE_LEASE_MS: ms(3_000, 600_000).default(DEFAULT_LEASE_MS),
  FLOWBENCH_ENGINE_TURN_DEADLINE_MS: ms(1_000, 7 * 24 * 60 * 60 * 1000).default(DEFAULT_TURN_DEADLINE_MS),
  FLOWBENCH_ENGINE_SHUTDOWN_MS: ms(100, 600_000).default(DEFAULT_SHUTDOWN_MS),
  FLOWBENCH_ENGINE_INSTANCE: z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/).optional(),
  FLOWBENCH_ENGINE_EFFECT_DEADLINE_MS: ms(1_000, 7 * 24 * 60 * 60 * 1000).default(DEFAULT_EFFECT_DEADLINE_MS),
  FLOWBENCH_ENGINE_BASH: z.string().min(1).optional(),
  FLOWBENCH_ENGINE_PYTHON: z.string().min(1).optional(),
  FLOWBENCH_ENGINE_AGENT: jsonVar(AgentCommand, 'a JSON object naming the ACP agent: {"command", "args", "env", "meta", "options", "target", "modelAt"}'),
  FLOWBENCH_ENGINE_AGENTS: jsonVar(AgentCommands, 'a JSON object of harness (a target id such as "codex") to an ACP agent: {"command", "args", "env", "meta", "options"}').default({}),
  /** ADR-0060: below this much available memory (MB), a turn or a script waits before it starts. */
  FLOWBENCH_ENGINE_MEMORY_FLOOR_MB: z.coerce.number().int().min(0).max(1_048_576).default(MEMORY_FLOOR_MB),
  FLOWBENCH_ENGINE_SERVERS: jsonVar(ServerDefs, 'a JSON object of tool server name to {"type": "stdio", "command", …} or {"type": "http", "url", …}').default({}),
});

export interface EngineConfig {
  dataDir: string;
  host: string;
  port: number;
  tokenFile: string;
  secretsDir: string;
  repos: Readonly<Record<string, string>>;
  /** ADR-0044: the repositories folder; each git repository directly in it is a repository by its folder's name, read when a run names it. */
  reposRoot: string | undefined;
  leaseMs: number;
  turnDeadlineMs: number;
  shutdownMs: number;
  effectDeadlineMs: number;
  /** The bash that runs `.sh` scripts (P13): on Windows Git Bash, named, never searched for. */
  bash: string;
  /** The Python that runs `.py` scripts; absent: found on PATH at startup (W19). */
  python: string | undefined;
  /** This process's name in leases. */
  instance: string;
  /** The default ACP agent: it runs a turn whose plan names no harness (A1 in the agent-acp register). */
  agent: AgentCommand;
  /** More ACP agents, by the harness each runs (ADR-0043). */
  agents: AgentCommands;
  /** The tool servers runs may bind, by name. */
  servers: ServerDefs;
  /** ADR-0060: below this much available memory (MB), a step waits before it starts. */
  memoryFloorMb: number;
}

/**
 * The configuration from `env`. `suffix` makes the default instance name unique per start (the
 * composition root passes random bytes; R7 keeps randomness out of this function).
 */
export function engineConfig(env: Readonly<Record<string, string | undefined>>, pid: number, suffix: string, platform: NodeJS.Platform): Result<EngineConfig> {
  const r = readConfig(Schema, env, ENV_PREFIX);
  if (!r.ok) return r;
  const c = r.value;
  // P13: on Windows the first bash on PATH is often WSL, which sees the repository another way
  if (platform === 'win32' && c.FLOWBENCH_ENGINE_BASH === undefined) return fail('invalid', 'The configuration is not valid: FLOWBENCH_ENGINE_BASH: on Windows, name Git Bash (…\\Git\\bin\\bash.exe); the bash on PATH may be WSL.', { problems: [{ name: 'FLOWBENCH_ENGINE_BASH', problem: 'is required on Windows' }] });
  // ADR-0043: one agent per harness, the default's own target among them
  const clash = harnessClash(c.FLOWBENCH_ENGINE_AGENT, c.FLOWBENCH_ENGINE_AGENTS);
  if (clash !== undefined) return fail('invalid', `The configuration is not valid: FLOWBENCH_ENGINE_AGENTS: ${clash}`, { problems: [{ name: 'FLOWBENCH_ENGINE_AGENTS', problem: clash }] });
  return {
    ok: true,
    value: {
      dataDir: c.FLOWBENCH_ENGINE_DATA_DIR,
      host: c.FLOWBENCH_ENGINE_HOST,
      port: c.FLOWBENCH_ENGINE_PORT,
      tokenFile: c.FLOWBENCH_ENGINE_TOKEN_FILE,
      secretsDir: c.FLOWBENCH_ENGINE_SECRETS_DIR ?? join(c.FLOWBENCH_ENGINE_DATA_DIR, 'secrets'),
      repos: c.FLOWBENCH_ENGINE_REPOS,
      reposRoot: c.FLOWBENCH_ENGINE_REPOS_ROOT,
      leaseMs: c.FLOWBENCH_ENGINE_LEASE_MS,
      turnDeadlineMs: c.FLOWBENCH_ENGINE_TURN_DEADLINE_MS,
      shutdownMs: c.FLOWBENCH_ENGINE_SHUTDOWN_MS,
      effectDeadlineMs: c.FLOWBENCH_ENGINE_EFFECT_DEADLINE_MS,
      bash: c.FLOWBENCH_ENGINE_BASH ?? 'bash',
      python: c.FLOWBENCH_ENGINE_PYTHON,
      instance: c.FLOWBENCH_ENGINE_INSTANCE ?? `${hostname()}:${String(pid)}:${suffix}`,
      agent: c.FLOWBENCH_ENGINE_AGENT,
      agents: c.FLOWBENCH_ENGINE_AGENTS,
      servers: c.FLOWBENCH_ENGINE_SERVERS,
      memoryFloorMb: c.FLOWBENCH_ENGINE_MEMORY_FLOOR_MB,
    },
  };
}
