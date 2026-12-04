/**
 * How the engine starts an agent and the tool servers a run binds, as configuration: nothing here
 * knows one agent from another (harness-agnostic). An `AgentCommand` names the ACP agent's
 * program, arguments, environment and session `_meta`; `{agent}`, `{cwd}` and `{roleFile}` in any
 * of its strings are filled for each turn. A tool server (`ServerDef`) is an MCP server by name;
 * `{param:<name>}` in its environment or headers is filled, for one call only, from the secrets the
 * turn names (ADR-0023), never written anywhere; `${NAME}` there is filled from the engine's own
 * environment (ADR-0040), and that variable is then kept out of every agent's environment, as is
 * every `FLOWBENCH_*` variable (`agentEnv`).
 */
import { z } from 'zod';

const nonEmpty = z.string().min(1);

/** A JSON value, bounded in depth by the JSON it was parsed from. */
export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
const json: z.ZodType<Json> = z.lazy(() => z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(json), z.record(z.string(), json)]));

/** The ACP agent the engine starts for every turn (A1: one per engine, until runs name their harness). */
export const AgentCommand = z.strictObject({
  /** The program: an absolute path, or a name on `PATH`. */
  command: nonEmpty,
  args: z.array(z.string()).default([]),
  /** Added to the agent's environment. */
  env: z.record(nonEmpty, z.string()).default({}),
  /** `_meta` for session/new and session/resume (how this agent is told which agent definition to run as). */
  meta: z.record(z.string(), json).optional(),
  /**
   * The compile target whose harness files this agent reads (a core `TargetId`: `claude` for
   * `.claude/agents/`, `codex` or `pi` for the exec layer in `.flowbench/agents/`). Unnamed, it is
   * `claude` (`harnessOf`). The Run dialog checks the workflow compiles for it (ADR-0034).
   */
  target: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'a target id is a lowercase word such as "claude", "codex" or "pi"').optional(),
});
export type AgentCommand = z.infer<typeof AgentCommand>;

/** The target an agent without one reads: Claude Code's `.claude/agents/`. */
export const DEFAULT_TARGET = 'claude';

/** The compile target whose harness files this agent reads. */
export const harnessOf = (a: Pick<AgentCommand, 'target'>): string => a.target ?? DEFAULT_TARGET;

/** One MCP server a run may bind, by the name the bindings use. */
export const ServerDef = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('stdio'), command: nonEmpty, args: z.array(z.string()).default([]), env: z.record(nonEmpty, z.string()).default({}) }),
  z.strictObject({ type: z.literal('http'), url: z.url(), headers: z.record(nonEmpty, z.string()).default({}) }),
]);
export type ServerDef = z.infer<typeof ServerDef>;

export const ServerDefs = z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), ServerDef);
export type ServerDefs = z.infer<typeof ServerDefs>;

/** What fills the placeholders of one turn. */
export interface TurnVars {
  agent: string;
  cwd: string;
  roleFile: string;
}

const VAR = /\{(agent|cwd|roleFile)\}/g;

/** Fill `{agent}`, `{cwd}` and `{roleFile}` in a string. */
export function fillVars(s: string, v: TurnVars): string {
  return s.replace(VAR, (_m, k: keyof TurnVars) => v[k]);
}

/** The same, in every string of a JSON value. */
export function fillJson(j: Json, v: TurnVars): Json {
  if (typeof j === 'string') return fillVars(j, v);
  if (Array.isArray(j)) return j.map((x) => fillJson(x, v));
  if (typeof j === 'object' && j !== null) return Object.fromEntries(Object.entries(j).map(([k, x]) => [k, fillJson(x, v)]));
  return j;
}

const PARAM = /\{param:([A-Za-z0-9_.-]+)\}/g;

const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
/** The engine's own variables: its configuration (the tool servers' definitions among them). */
export const ENGINE_ENV_PREFIX = 'FLOWBENCH_';

/**
 * Fill `${NAME}` from the engine's environment `env` (a tool server's token, kept in the engine's
 * environment and out of its definition). A name with no value, or an empty one, is an error
 * naming the variable and the server, never a value.
 */
export function fillEnv(s: string, env: Readonly<Record<string, string | undefined>>, server: string): string {
  return s.replace(ENV_REF, (_m, name: string) => {
    const v = env[name];
    if (v === undefined || v === '') throw new Error(`The tool server "${server}" needs the variable ${name}, and the engine's environment has none. Set it where the engine starts (in Docker: FLOWBENCH_TOOLS_ENV).`);
    return v;
  });
}

/** Every variable a server's headers or environment name as `${NAME}`. */
export function envRefsOf(defs: ServerDefs): Set<string> {
  const out = new Set<string>();
  for (const d of Object.values(defs)) for (const v of Object.values(d.type === 'http' ? d.headers : d.env)) for (const m of v.matchAll(ENV_REF)) out.add(m[1] as string);
  return out;
}

/**
 * The environment an agent inherits from the engine's: everything but the engine's own variables
 * (`FLOWBENCH_*`, which hold its configuration, the tool servers' definitions among them) and the
 * variables the tool servers name as `${NAME}` (their tokens): an agent reaches a tool through its
 * server, never through the server's credentials.
 */
export function agentEnv(machine: Readonly<Record<string, string | undefined>>, defs: ServerDefs): Record<string, string> {
  const secret = envRefsOf(defs);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(machine)) if (v !== undefined && !k.toUpperCase().startsWith(ENGINE_ENV_PREFIX) && !secret.has(k)) out[k] = v;
  return out;
}

/**
 * Fill `{param:<name>}` from `values`; a placeholder whose name has no value is left as it is when
 * `strict` is false, and is an error naming it when true (a server that would start without its token).
 */
export function fillParams(s: string, values: ReadonlyMap<string, string>, strict: boolean): string {
  return s.replace(PARAM, (m, name: string) => {
    const v = values.get(name);
    if (v !== undefined) return v;
    if (strict) throw new Error(`A tool server needs the secret param "${name}", and this step names no secret for it.`);
    return m;
  });
}
