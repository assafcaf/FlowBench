/** What the local server streams to the panel for one turn (NDJSON, one event per line). */
import type { Tokens, WorkflowFile } from '@flowbench/schema';

export interface PermissionOptionView {
  optionId: string;
  name: string;
  kind: string;
}

export type StudioEvent =
  /** The agent session this turn runs in, and what it was started with (the resume guard). */
  | { type: 'session'; id: string; agent: string; model?: string; cwd: string; instructions: string; resumed: boolean }
  /** `parent`: the Agent call whose subagent said it (claude-agent-acp's parentToolUseId); absent = the session's own agent. */
  | { type: 'text'; text: string; parent?: string }
  /** The agent's reasoning, when its harness streams it (ACP agent_thought_chunk). */
  | { type: 'thought'; text: string; parent?: string }
  /** The agent's own plan, whole, each time it changes (ACP plan). */
  | { type: 'plan'; entries: Array<{ text: string; state: 'pending' | 'running' | 'done' }> }
  | { type: 'tool'; id: string; name: string; ok: boolean; parent?: string; did?: string; error?: string; errors?: number; warnings?: number; valid?: boolean; kind?: string; tool?: string; running?: boolean; paths?: string[] }
  | { type: 'doc'; doc: WorkflowFile }
  /** The agent asks before a tool runs; answer with POST /permission. */
  | { type: 'permission'; id: string; title: string; kind?: string; options: PermissionOptionView[]; detail?: string; folder?: string }
  | { type: 'permission-done'; id: string; optionId?: string }
  | { type: 'usage'; costUsd?: number; used?: number; size?: number }
  | { type: 'notice'; text: string }
  /** Every tool call as it goes (runs read it for who works inside a step; the panel ignores it). `parent`: the Agent call whose subagent made it. */
  | { type: 'call'; id: string; parent?: string; title: string; status: 'running' | 'completed' | 'failed'; agent?: { type?: string; name?: string; description?: string; prompt?: string; background?: boolean }; output?: string; report?: string }
  | { type: 'done'; ok: boolean; error?: string; costUsd?: number; stopReason?: string; tokens?: Tokens };
