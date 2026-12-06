/**
 * Which ACP agent the app starts for agent steps. By default the testkit's mock agent (a real
 * process speaking ACP, driven by a behaviour script, no model, no network, no cost), so a run is
 * deterministic. FB_UI_AGENT=real uses the real Claude Code agent instead: only the scenarios that
 * say they can run on a real agent run then, and they assert only what a model cannot change.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

/** One turn of the mock agent (packages/testkit/src/acp/mock-agent.mjs documents each key). */
export interface MockTurn {
  say?: string;
  write?: 'outputs' | false | readonly { path: string; text: string }[];
  /** What `write: "outputs"` puts in each file. */
  text?: string;
  ask?: string;
  stop?: 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled';
  usage?: { inputTokens: number; outputTokens: number };
  context?: { used: number; size: number };
  permission?: string;
  delayMs?: number;
  hang?: boolean;
  crash?: number;
  error?: string;
  tool?: string;
}

/** What the mock agent does: the first rule whose `match` (a regular expression) finds the session's first prompt plays its turns. */
export interface MockScript {
  /** `times`: how many sessions the rule may serve (across agent processes); then later rules match. */
  rules?: readonly { match: string; times?: number; turns: readonly MockTurn[] }[];
  default?: readonly MockTurn[];
}

export type AgentKind = 'mock' | 'real';

/** The agent the suite runs with, from FB_UI_AGENT (mock unless it says real). */
export function agentKind(env: Readonly<Record<string, string | undefined>> = process.env): AgentKind {
  const v = env['FB_UI_AGENT'];
  if (v === undefined || v === '' || v === 'mock') return 'mock';
  if (v === 'real') return 'real';
  throw new Error(`FB_UI_AGENT must be mock or real, not ${v}.`);
}

/** The ACP command of an agent: a program and its arguments. */
export interface AgentCommand {
  command: string;
  args: string[];
}

/** The mock agent's command, from the testkit package export. */
export function mockAgentCommand(): AgentCommand {
  const entry = createRequire(import.meta.url).resolve('@flowbench/testkit/mock-agent');
  return { command: process.execPath, args: [entry] };
}

/** One entry of the mock agent's record: a session, a prompt, a write, a permission, a cancel. */
export interface MockRecord {
  kind: 'session' | 'prompt' | 'wrote' | 'permission' | 'cancelled';
  sessionId: string;
  n?: number;
  cwd?: string | null;
  /** A new session's additional allowed folders, as the engine asked for them. */
  dirs?: string[];
  prompt?: string;
  files?: string[];
}

function isRecord(v: unknown): v is MockRecord {
  return typeof v === 'object' && v !== null && 'kind' in v && typeof v.kind === 'string' && 'sessionId' in v && typeof v.sessionId === 'string';
}

/** The mock agent's behaviour file and its record, in `dir`. */
export class MockAgent {
  readonly scriptPath: string;
  readonly recordPath: string;

  constructor(dir: string, script: MockScript) {
    this.scriptPath = join(dir, 'mock-agent.json');
    this.recordPath = join(dir, 'mock-agent.jsonl');
    writeFileSync(this.scriptPath, JSON.stringify({ ...script, record: this.recordPath }, null, 2));
  }

  /** Everything the mock agent was sent and did so far, in order. */
  records(): MockRecord[] {
    if (!existsSync(this.recordPath)) return [];
    return readFileSync(this.recordPath, 'utf8')
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l): unknown => JSON.parse(l))
      .filter(isRecord);
  }

  /** Every folder an agent session was shown: its cwd and its additional folders. */
  shownFolders(): string[] {
    return this.records().flatMap((r) => (r.kind === 'session' ? [...(r.cwd ? [r.cwd] : []), ...(r.dirs ?? [])] : []));
  }

  /** The prompts sent, each with the session's number of the prompt. */
  prompts(): { sessionId: string; n: number; prompt: string }[] {
    return this.records().flatMap((r) => (r.kind === 'prompt' && typeof r.prompt === 'string' ? [{ sessionId: r.sessionId, n: r.n ?? 0, prompt: r.prompt }] : []));
  }
}
