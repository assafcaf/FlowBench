/**
 * The Assistant's configuration (docs/assistant-spec.md AS-C): read from the environment under
 * `FLOWBENCH_ASSISTANT_`, proven before anything opens. A problem is named by variable, never by
 * value (SE2).
 *
 * What a conversation gets is configuration, never code (D4): the agent (any ACP program,
 * `AgentCommand`), the tool servers by name (`ServerDefs`), and the **profiles**: for each kind of
 * conversation, what it is for, the instructions its agent is given and the servers it binds.
 */
import { isAbsolute } from 'node:path';
import { AgentCommand, ServerDefs } from '@flowbench/agent-acp';
import { ProfileName, fail, readConfig, type Result } from '@flowbench/contracts';
import { z } from 'zod';
import { PARAMS } from './servers.js';

export const ENV_PREFIX = 'FLOWBENCH_ASSISTANT_';

/** AA1: the Assistant answers only this machine unless told otherwise (it trusts the Gateway, not the network). */
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 7432;
/** AA2: turns at once, across every conversation. Each is an agent process. */
export const DEFAULT_MAX_TURNS = 8;
/** AA3: a turn longer than an hour is stopped, saying so. */
export const DEFAULT_TURN_DEADLINE_MS = 60 * 60 * 1000;
/** AA4: a question the person does not answer in 30 minutes is closed with no option. */
export const DEFAULT_QUESTION_DEADLINE_MS = 30 * 60 * 1000;
/** AA5: shutdown has 10 s to stop turns, end streams and close the store. */
export const DEFAULT_SHUTDOWN_MS = 10_000;

const absolute = z.string().refine(isAbsolute, { error: 'must be an absolute path' });
const ms = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

/**
 * One kind of conversation. `instructions`: a file the agent is told at the start of each new
 * session, either as the first words of its first prompt (`via: "prompt"`) or through the agent's
 * own `_meta` (`via: "meta"`: `{instructions}` in `AgentCommand.meta` is filled with its text).
 * `servers`: the tool servers its turns bind, by name. `needsRef`: a conversation of it must say
 * what it is about.
 */
export const Profile = z.strictObject({
  description: z.string().min(1).max(500),
  instructions: absolute.optional(),
  via: z.enum(['prompt', 'meta']).default('prompt'),
  servers: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).max(32).default([]),
  needsRef: z.boolean().default(false),
});
export type Profile = z.infer<typeof Profile>;
export const Profiles = z.record(ProfileName, Profile).refine((p) => Object.keys(p).length > 0 && Object.keys(p).length <= 100, { error: 'must name 1 to 100 profiles' });
export type Profiles = z.infer<typeof Profiles>;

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

const Schema = z.object({
  FLOWBENCH_ASSISTANT_DATA_DIR: absolute,
  FLOWBENCH_ASSISTANT_HOST: z.string().min(1).default(DEFAULT_HOST),
  FLOWBENCH_ASSISTANT_PORT: z.coerce.number().int().min(0).max(65_535).default(DEFAULT_PORT),
  FLOWBENCH_ASSISTANT_TOKEN_FILE: absolute,
  FLOWBENCH_ASSISTANT_AGENT: jsonVar(AgentCommand, 'a JSON object naming the ACP agent: {"command", "args", "env", "meta"}'),
  FLOWBENCH_ASSISTANT_SERVERS: jsonVar(ServerDefs, 'a JSON object of tool server name to {"type": "stdio", "command", …} or {"type": "http", "url", …}').default({}),
  FLOWBENCH_ASSISTANT_PROFILES: jsonVar(Profiles, 'a JSON object of profile name to {"description", "instructions", "via", "servers", "needsRef"}'),
  FLOWBENCH_ASSISTANT_MAX_TURNS: z.coerce.number().int().min(1).max(256).default(DEFAULT_MAX_TURNS),
  FLOWBENCH_ASSISTANT_TURN_DEADLINE_MS: ms(1_000, 24 * 60 * 60 * 1000).default(DEFAULT_TURN_DEADLINE_MS),
  FLOWBENCH_ASSISTANT_QUESTION_DEADLINE_MS: ms(1_000, 24 * 60 * 60 * 1000).default(DEFAULT_QUESTION_DEADLINE_MS),
  FLOWBENCH_ASSISTANT_SHUTDOWN_MS: ms(100, 600_000).default(DEFAULT_SHUTDOWN_MS),
});

export interface AssistantConfig {
  dataDir: string;
  host: string;
  port: number;
  tokenFile: string;
  agent: AgentCommand;
  servers: ServerDefs;
  profiles: Profiles;
  maxTurns: number;
  turnDeadlineMs: number;
  questionDeadlineMs: number;
  shutdownMs: number;
}

/** Every `{name}` placeholder in the strings of a JSON value. */
function placeholders(v: unknown, out: Set<string>, depth = 0): Set<string> {
  // the value came from JSON.parse of a bounded variable; 64 levels is far past any agent's _meta
  if (depth > 64) return out;
  if (typeof v === 'string') for (const m of v.matchAll(/\{([A-Za-z]+)\}/g)) out.add(m[1] ?? '');
  else if (Array.isArray(v)) for (const x of v) placeholders(x, out, depth + 1);
  else if (typeof v === 'object' && v !== null) for (const x of Object.values(v)) placeholders(x, out, depth + 1);
  return out;
}

export function assistantConfig(env: Readonly<Record<string, string | undefined>>): Result<AssistantConfig> {
  const r = readConfig(Schema, env, ENV_PREFIX);
  if (!r.ok) return r;
  const c = r.value;
  const problems: Array<{ name: string; problem: string }> = [];
  const agent = c.FLOWBENCH_ASSISTANT_AGENT;
  const meta = placeholders(agent.meta, new Set());
  // AS-C3: the instructions go only through _meta; anywhere else they would be filled with nothing
  if (placeholders([agent.command, ...agent.args, ...Object.values(agent.env)], new Set()).has('instructions')) problems.push({ name: 'FLOWBENCH_ASSISTANT_AGENT', problem: 'names {instructions} in its command, args or env; it may appear only in meta' });
  // AS-C4: a tool server is filled only with what a turn has; a misspelt param is refused now, not at the first turn
  for (const [name, d] of Object.entries(c.FLOWBENCH_ASSISTANT_SERVERS)) {
    const text = JSON.stringify(d);
    for (const m of text.matchAll(/\{param:([A-Za-z0-9_.-]+)\}/g)) {
      const p = m[1] ?? '';
      if (!(PARAMS as readonly string[]).includes(p)) problems.push({ name: 'FLOWBENCH_ASSISTANT_SERVERS', problem: `server "${name}" names {param:${p}}; a turn fills only ${PARAMS.map((x) => `{param:${x}}`).join(', ')}` });
    }
  }
  for (const [name, p] of Object.entries(c.FLOWBENCH_ASSISTANT_PROFILES)) {
    for (const s of p.servers) if (!Object.hasOwn(c.FLOWBENCH_ASSISTANT_SERVERS, s)) problems.push({ name: 'FLOWBENCH_ASSISTANT_PROFILES', problem: `profile "${name}" binds the tool server "${s}", which FLOWBENCH_ASSISTANT_SERVERS does not name` });
    // AS-C2: instructions told through _meta need a place there, or they would be dropped without a word
    if (p.via === 'meta' && p.instructions !== undefined && !meta.has('instructions')) problems.push({ name: 'FLOWBENCH_ASSISTANT_PROFILES', problem: `profile "${name}" gives its instructions through the agent's _meta, and FLOWBENCH_ASSISTANT_AGENT's meta has no {instructions}` });
  }
  if (problems.length > 0) return fail('invalid', `The configuration is not valid: ${problems.map((p) => `${p.name}: ${p.problem}`).join('; ')}.`, { problems });
  return {
    ok: true,
    value: {
      dataDir: c.FLOWBENCH_ASSISTANT_DATA_DIR,
      host: c.FLOWBENCH_ASSISTANT_HOST,
      port: c.FLOWBENCH_ASSISTANT_PORT,
      tokenFile: c.FLOWBENCH_ASSISTANT_TOKEN_FILE,
      agent: c.FLOWBENCH_ASSISTANT_AGENT,
      servers: c.FLOWBENCH_ASSISTANT_SERVERS,
      profiles: c.FLOWBENCH_ASSISTANT_PROFILES,
      maxTurns: c.FLOWBENCH_ASSISTANT_MAX_TURNS,
      turnDeadlineMs: c.FLOWBENCH_ASSISTANT_TURN_DEADLINE_MS,
      questionDeadlineMs: c.FLOWBENCH_ASSISTANT_QUESTION_DEADLINE_MS,
      shutdownMs: c.FLOWBENCH_ASSISTANT_SHUTDOWN_MS,
    },
  };
}
