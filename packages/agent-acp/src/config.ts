/**
 * How the engine starts an agent and the tool servers a run binds, as configuration: nothing here
 * knows one agent from another (harness-agnostic). An `AgentCommand` names the ACP agent's
 * program, arguments, environment, session `_meta` and session config options; `{agent}`,
 * `{cwd}`, `{roleFile}` and `{role}` (that file's text) in any of its strings are filled for each
 * turn, as written or, with `|json`, as a JSON string (`{role|json}`). The engine may serve
 * several, one per harness (`AgentCommands`, ADR-0043). A tool server (`ServerDef`) is an MCP server by name;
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
   * Session config options (ACP `session/set_config_option`) set on every session, by option id,
   * e.g. Codex's approval preset `{"mode": "auto"}`. An option the agent does not offer, or a value
   * it does not list, fails the turn naming it.
   */
  options: z.record(z.string().min(1), z.string().min(1)).optional(),
  /**
   * The compile target whose harness files this agent reads (a core `TargetId`: `claude` for
   * `.claude/agents/`, `codex` or `pi` for the exec layer in `.flowbench/agents/`). Unnamed, it is
   * `claude` (`harnessOf`). The Run dialog checks the workflow compiles for it (ADR-0034).
   */
  target: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'a target id is a lowercase word such as "claude", "codex" or "pi"').optional(),
  /**
   * Where in a session update this agent reports the model that answered, as a JSON path, e.g.
   * claude-agent-acp's `["_meta", "_claude/model"]` on its usage updates (ADR-0051, AC15). Declared
   * here, never known to the engine by the harness's name (ADR-0026). Absent: ACP's own session
   * model state is the model.
   */
  modelAt: z.array(z.string().min(1)).min(1).max(8).optional(),
});
export type AgentCommand = z.infer<typeof AgentCommand>;

/** The target an agent without one reads: Claude Code's `.claude/agents/`. */
export const DEFAULT_TARGET = 'claude';

/** The compile target whose harness files this agent reads. */
export const harnessOf = (a: Pick<AgentCommand, 'target'>): string => a.target ?? DEFAULT_TARGET;

const TARGET_ID = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * More agents an engine serves, by the harness each one runs (a compile target id, ADR-0043). A
 * run plan names the harness of each agent step; the engine starts that one. An entry's own
 * `target`, when given, must be its key.
 */
export const AgentCommands = z
  .record(z.string().regex(TARGET_ID, 'a target id is a lowercase word such as "codex" or "pi"'), AgentCommand)
  .superRefine((m, ctx) => {
    for (const [k, a] of Object.entries(m)) if (a.target !== undefined && a.target !== k) ctx.addIssue({ code: 'custom', path: [k, 'target'], message: `names the target "${a.target}" under the key "${k}"; leave it out or make them the same` });
  });
export type AgentCommands = z.infer<typeof AgentCommands>;

/**
 * Every agent an engine serves, by harness: the default agent under its own target, then the
 * others. Two for one harness is an error naming it.
 */
export function agentsByHarness(main: AgentCommand, more: AgentCommands): ReadonlyMap<string, AgentCommand> {
  const clash = harnessClash(main, more);
  if (clash !== undefined) throw new Error(clash);
  return new Map<string, AgentCommand>([[harnessOf(main), main], ...Object.entries(more).map(([k, a]): [string, AgentCommand] => [k, { ...a, target: k }])]);
}

/** Why `main` and `more` cannot run together (two agents for one harness), or undefined when they can. */
export function harnessClash(main: AgentCommand, more: AgentCommands): string | undefined {
  // a record's keys are distinct, so the only clash is the default agent's own target among them
  const k = harnessOf(main);
  return Object.hasOwn(more, k) ? `Two agents run the "${k}" harness: FLOWBENCH_ENGINE_AGENT's target and FLOWBENCH_ENGINE_AGENTS's "${k}". Keep one.` : undefined;
}

/** One MCP server a run may bind, by the name the bindings use. */
export const ServerDef = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('stdio'), command: nonEmpty, args: z.array(z.string()).default([]), env: z.record(nonEmpty, z.string()).default({}) }),
  z.strictObject({ type: z.literal('http'), url: z.url(), headers: z.record(nonEmpty, z.string()).default({}) }),
]);
export type ServerDef = z.infer<typeof ServerDef>;

export const ServerDefs = z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), ServerDef);
export type ServerDefs = z.infer<typeof ServerDefs>;

/** What fills the placeholders of one turn. `role` is read only when a string names it (`usesRole`). */
export interface TurnVars {
  agent: string;
  cwd: string;
  roleFile: string;
  role?: string;
}

const VAR = /\{(agent|cwd|roleFile|role)(\|json)?\}/g;

/** Fill `{agent}`, `{cwd}`, `{roleFile}` and `{role}`, each as written or with `|json` as a JSON string, in a string. */
export function fillVars(s: string, v: TurnVars): string {
  return s.replace(VAR, (_m, k: keyof TurnVars, asJson: string | undefined) => {
    const x = v[k];
    if (x === undefined) throw new Error(`{${k}} has no value in this turn.`);
    return asJson === undefined ? x : JSON.stringify(x);
  });
}

/** Whether any string of the agent's configuration names `{role}` (so the turn reads the role file). */
export function usesRole(a: AgentCommand): boolean {
  const has = (x: string): boolean => /\{role(\|json)?\}/.test(x);
  const inJson = (j: Json): boolean => (typeof j === 'string' ? has(j) : Array.isArray(j) ? j.some(inJson) : typeof j === 'object' && j !== null ? Object.values(j).some(inJson) : false);
  return has(a.command) || a.args.some(has) || Object.values(a.env).some(has) || (a.meta !== undefined && Object.values(a.meta).some(inJson)) || Object.values(a.options ?? {}).some(has);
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

/**
 * Why a run's bindings cannot be served by this engine, one sentence each: a bound server the
 * engine has no definition for, or a `${NAME}` its definition reads that the engine's environment
 * leaves unset or empty (what `serversFor` would fail a turn on). Checked when a run starts, so a
 * step that needs a tool never finds out mid-run, after the steps before it did their work.
 */
export function bindingGaps(defs: ServerDefs, bindings: ReadonlyArray<{ capability: string; servers: readonly string[] }>, env: Readonly<Record<string, string | undefined>>): string[] {
  const out: string[] = [];
  for (const b of bindings)
    for (const server of b.servers) {
      const d = defs[server];
      if (d === undefined) {
        out.push(`The ${b.capability} this run binds is the tool server "${server}", and this engine has none by that name. Add it to FLOWBENCH_ENGINE_SERVERS.`);
        continue;
      }
      const unset = new Set<string>();
      for (const v of Object.values(d.type === 'http' ? d.headers : d.env)) for (const m of v.matchAll(ENV_REF)) if ((env[m[1] as string] ?? '') === '') unset.add(m[1] as string);
      if (unset.size > 0) out.push(`The tool server "${server}" (the run's ${b.capability}) needs ${[...unset].join(', ')}, and the engine's environment has ${unset.size > 1 ? 'none of them' : 'none'}. Set ${unset.size > 1 ? 'them' : 'it'} where the engine starts (in Docker: FLOWBENCH_TOOLS_ENV).`);
    }
  return out;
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
