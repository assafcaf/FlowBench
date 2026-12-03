/**
 * The port a turn runs through (ADR: the Assistant's agents are configured ACP programs). The
 * Assistant decides everything about a conversation; a `TurnRunner` only talks to the agent: it
 * starts it, gives it the prompt, reports what it does as `Update`s and asks the person through
 * `ask`. `acp.ts` is the one implementation; tests pass in fakes that speak the same port.
 */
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
  | { kind: 'tool'; call: string; title: string; status: ToolEvent['status']; toolKind?: string; parent?: string; error?: string }
  | { kind: 'plan'; entries: PlanEvent['entries'] }
  | { kind: 'notice'; text: string };

/** A question to the person, as the agent asks it. */
export interface Ask {
  title: string;
  detail?: string;
  options: Array<{ id: string; label: string; kind?: string }>;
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
  signal: AbortSignal;
  report: (u: Update) => void;
  /** Ask the person; resolves with an option id, or null when no option was chosen. */
  ask: (q: Ask) => Promise<string | null>;
}

export interface TurnEnd {
  stopReason: string;
  tokens?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  model?: string;
}

/** Runs one turn to its end; rejects with an Error that says why when it cannot. */
export type TurnRunner = (c: TurnCall) => Promise<TurnEnd>;
