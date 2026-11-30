/**
 * Talks to the agent panel's local server (packages/studio, mounted on the Vite dev server):
 * GET /status tells whether it is there, POST /turn streams one turn as NDJSON events.
 */
import type { WorkflowFile } from '@flowbench/schema';
import type { Attachment } from './attach';

export const BASE = '/__flowbench/claude';

export interface SessionKey {
  agent: string;
  model?: string;
  cwd: string;
  instructions: string;
}

export interface PermissionOptionView {
  optionId: string;
  name: string;
  kind: string;
}

export type StudioEvent =
  | { type: 'session'; id: string; agent: string; model?: string; cwd: string; instructions: string; resumed: boolean }
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; ok: boolean; did?: string; error?: string; errors?: number; warnings?: number; valid?: boolean; kind?: string }
  | { type: 'doc'; doc: WorkflowFile }
  | { type: 'permission'; id: string; title: string; kind?: string; options: PermissionOptionView[]; detail?: string; folder?: string }
  | { type: 'permission-done'; id: string; optionId?: string }
  | { type: 'usage'; costUsd?: number; used?: number; size?: number }
  | { type: 'notice'; text: string }
  | { type: 'done'; ok: boolean; error?: string; costUsd?: number; stopReason?: string };

export interface TurnRequest {
  message: string;
  doc: WorkflowFile;
  /** The agent session to continue, with what it was opened with (the server checks it still matches). */
  resume?: { sessionId: string; key: SessionKey };
  context?: { workflow?: string; selection?: { kind: 'step' | 'connection'; id: string } | null };
  attachments?: Attachment[];
  /** ask: read-only (the server refuses edit tools); edit: the person pressed Edit (a draft). */
  mode: 'ask' | 'edit';
}

export interface ClaudeStatus {
  available: boolean;
  /** Folders the agent reads without asking (FLOWBENCH_READ_DIRS, where runs start). */
  readDirs: string[];
  /** Folders the person said the Assistant may always read (it asks before reading anywhere else). */
  allowedDirs?: string[];
  /** The agent the panel runs (settings page), e.g. "Claude Code". */
  agentName?: string;
  model?: string | null;
}

/** Whether the local server answers (npm run dev; not a static build), what it runs and may read. */
export async function claudeStatus(fetchFn: typeof fetch = fetch): Promise<ClaudeStatus> {
  try {
    const r = await fetchFn(`${BASE}/status`);
    if (!r.ok) return { available: false, readDirs: [] };
    const j = (await r.json()) as { ok?: boolean; readDirs?: string[]; allowedDirs?: string[]; agentName?: string; model?: string | null };
    return { available: j.ok === true, readDirs: Array.isArray(j.readDirs) ? j.readDirs : [], allowedDirs: Array.isArray(j.allowedDirs) ? j.allowedDirs : [], ...(j.agentName ? { agentName: j.agentName } : {}), model: j.model ?? null };
  } catch {
    return { available: false, readDirs: [] };
  }
}

/** Stop letting the Assistant read a folder without asking; resolves with the folders left. */
export async function forgetReadDir(dir: string, fetchFn: typeof fetch = fetch): Promise<string[]> {
  const r = await fetchFn(`${BASE}/read-dirs/forget`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir }) });
  const j = (await r.json()) as { ok?: boolean; allowedDirs?: string[]; error?: string };
  if (!j.ok) throw new Error(j.error ?? 'Not changed.');
  return j.allowedDirs ?? [];
}

/** Answer a permission question from the agent (undefined = cancel). */
export async function answerPermission(id: string, optionId: string | undefined, fetchFn: typeof fetch = fetch): Promise<void> {
  await fetchFn(`${BASE}/permission`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, optionId: optionId ?? null }) });
}

/** Split NDJSON chunks into events; keeps a partial last line for the next chunk. */
export function ndjsonSplitter(onEvent: (e: StudioEvent) => void): { push: (chunk: string) => void; end: () => void } {
  let buf = '';
  const line = (l: string) => {
    const t = l.trim();
    if (t) onEvent(JSON.parse(t) as StudioEvent);
  };
  return {
    push: (chunk) => {
      buf += chunk;
      const parts = buf.split('\n');
      buf = parts.pop() ?? '';
      for (const p of parts) line(p);
    },
    end: () => {
      line(buf);
      buf = '';
    },
  };
}

/** Runs one turn, calling onEvent for each event; resolves when the stream ends. */
export async function runTurn(req: TurnRequest, onEvent: (e: StudioEvent) => void, signal?: AbortSignal, fetchFn: typeof fetch = fetch): Promise<void> {
  const r = await fetchFn(`${BASE}/turn`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(req),
    ...(signal ? { signal } : {}),
  });
  if (!r.ok || !r.body) {
    let msg = `The Claude server answered ${r.status}.`;
    try {
      msg = ((await r.json()) as { error?: string }).error ?? msg;
    } catch {
      /* keep the status line */
    }
    throw new Error(msg);
  }
  const split = ndjsonSplitter(onEvent);
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    split.push(value);
  }
  split.end();
}
