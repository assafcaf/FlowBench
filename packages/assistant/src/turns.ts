/**
 * The port a turn runs through (ADR: the Assistant's agents are configured ACP programs). The
 * Assistant decides everything about a conversation; a `TurnRunner` only talks to the agent: it
 * starts it, gives it the prompt, reports what it does as `Update`s and asks the person through
 * `ask`. `acp.ts` is the one implementation; tests pass in fakes that speak the same port.
 */
import type { Json } from '@flowbench/agent-acp';
import type { AssistantEvent } from '@flowbench/contracts';

/** A block of the person's message as the agent gets it. */
export type PromptBlock = { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string; name: string };

/** One tool server a turn binds, its placeholders filled for this turn. */
export type BoundServer =
  | { type: 'stdio'; name: string; command: string; args: string[]; env: Record<string, string> }
  | { type: 'http'; name: string; url: string; headers: Record<string, string> };

type ToolEvent = Extract<AssistantEvent, { type: 'tool' }>;
type PlanEvent = Extract<AssistantEvent, { type: 'plan' }>;

/** What the agent did, as the runner reports it, in order. */
export type Update =
  | { kind: 'session'; session: string; resumed: boolean }
  /** A piece of what the agent says (`thought`: its reasoning), as it streams. */
  | { kind: 'say'; text: string; thought: boolean; parent?: string }
  /** `server`/`tool`: the bound tool server and its tool, when the call is one of theirs; `result`: its text answer once it ended. */
  | { kind: 'tool'; call: string; title: string; status: ToolEvent['status']; toolKind?: string; parent?: string; error?: string; server?: string; tool?: string; result?: string }
  | { kind: 'plan'; entries: PlanEvent['entries'] }
  | { kind: 'notice'; text: string };

/**
 * The agent asks before it acts: what it wants to do, as the runner read it from the request. The
 * Assistant decides what happens (its profile's permissions): allowed at once, refused, or asked of
 * the person, with the agent's options or its own. The answer is one of `options`' ids, or null.
 */
export interface Ask {
  title: string;
  detail?: string;
  options: Array<{ id: string; label: string; kind?: string }>;
  /** The tool's kind, as the agent names it (`read`, `search`, `edit`, `execute`, …). */
  toolKind?: string;
  /** The files or folders the call names (its locations and path arguments), as given. */
  paths: string[];
  /** The bound tool server and its tool, when the call is one of theirs. */
  server?: string;
  tool?: string;
}

export interface TurnCall {
  conversation: string;
  turn: string;
  /** The conversation's own folder: the agent's working folder, where attached files are saved. */
  cwd: string;
  prompt: PromptBlock[];
  /** The agent session to continue; absent for the conversation's first turn. */
  session: string | undefined;
  /** The profile's instructions, and how the agent is told them. */
  instructions: { text: string; via: 'prompt' | 'meta' } | undefined;
  servers: BoundServer[];
  /** The profile's `_meta`, merged over the agent's own for this session. */
  meta?: Record<string, Json>;
  /** The model the person chose (AS17): the session is set to it when the agent offers it. */
  model?: string;
  signal: AbortSignal;
  report: (u: Update) => void;
  /** Ask the person; resolves with an option id, or null when no option was chosen. */
  ask: (q: Ask) => Promise<string | null>;
}

export interface TurnEnd {
  stopReason: string;
  tokens?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  model?: string;
  /** The agent's name for itself (ACP `agentInfo.title`, else `name`). */
  agent?: string;
}

/** Runs one turn to its end; rejects with an Error that says why when it cannot. */
export type TurnRunner = (c: TurnCall) => Promise<TurnEnd>;

/** What checking the agent found (`AgentCheck` without its time): a failure is an answer, never a throw. */
export type CheckFound =
  | { ok: true; name: string; version?: string; models: { current: string; options: Array<{ value: string; name: string; description?: string }> } | null; signIn: string[] }
  | { ok: false; error: string };
/** Starts the configured agent, opens a session, closes it (AS18). */
export type AgentChecker = () => Promise<CheckFound>;
