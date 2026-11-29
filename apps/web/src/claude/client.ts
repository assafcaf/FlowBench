/**
 * Talks to the Claude panel's local server (packages/studio, mounted on the Vite dev server):
 * GET /status tells whether it is there, POST /turn streams one turn as NDJSON events.
 */
import type { WorkflowFile } from '@flowbench/schema';
import type { Attachment } from './attach';

export const BASE = '/__flowbench/claude';

export type StudioEvent =
  | { type: 'session'; id: string }
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; ok: boolean; did?: string; error?: string; errors?: number; warnings?: number; valid?: boolean }
  | { type: 'doc'; doc: WorkflowFile }
  | { type: 'done'; ok: boolean; error?: string; costUsd?: number; turns?: number };

export interface TurnRequest {
  message: string;
  doc: WorkflowFile;
  sessionId?: string;
  context?: { workflow?: string; selection?: { kind: 'step' | 'connection'; id: string } | null };
  attachments?: Attachment[];
}

export interface ClaudeStatus {
  available: boolean;
  /** Folders Claude may read on this machine (FLOWBENCH_READ_DIRS). */
  readDirs: string[];
}

/** Whether the local server answers (npm run dev; not a static build) and what it may read. */
export async function claudeStatus(fetchFn: typeof fetch = fetch): Promise<ClaudeStatus> {
  try {
    const r = await fetchFn(`${BASE}/status`);
    if (!r.ok) return { available: false, readDirs: [] };
    const j = (await r.json()) as { ok?: boolean; readDirs?: string[] };
    return { available: j.ok === true, readDirs: Array.isArray(j.readDirs) ? j.readDirs : [] };
  } catch {
    return { available: false, readDirs: [] };
  }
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
