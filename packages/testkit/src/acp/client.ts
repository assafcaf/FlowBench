/**
 * Drive the mock ACP agent (or any ACP agent) from a test with nothing in between: spawn it,
 * speak JSON-RPC over its stdio, collect its session updates and the permission requests it
 * makes. Deliberately small: worker contract tests use it to set up what a real agent worker
 * will see, and the testkit's own tests use it to prove the mock speaks the protocol.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export const MOCK_AGENT = fileURLToPath(new URL('./mock-agent.mjs', import.meta.url));

/** One turn of the mock agent's behaviour script (see mock-agent.mjs). */
export interface MockTurn {
  say?: string;
  write?: 'outputs' | false | Array<{ path: string; text?: string }>;
  ask?: string;
  stop?: 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled';
  usage?: { inputTokens: number; outputTokens: number; cachedReadTokens?: number; cachedWriteTokens?: number };
  context?: { used: number; size: number };
  permission?: string;
  delayMs?: number;
  hang?: boolean;
  crash?: number;
  error?: string;
  tool?: string;
}

export interface MockScript {
  record?: string;
  rules?: Array<{ match: string; turns: MockTurn[] }>;
  default?: MockTurn[];
}

/** Write a behaviour script to a fresh folder; returns its path and where the transcript goes. */
export function mockScript(s: MockScript, dir = mkdtempSync(join(tmpdir(), 'fb-mock-'))): { path: string; record: string; dir: string } {
  const record = s.record ?? join(dir, 'transcript.jsonl');
  const path = join(dir, 'script.json');
  writeFileSync(path, JSON.stringify({ ...s, record }, null, 2));
  return { path, record, dir };
}

/** How to start the mock agent as an ACP agent launch (command + args + env). */
export function mockLaunch(scriptPath: string): { command: string; args: string[]; env: Record<string, string> } {
  return { command: process.execPath, args: [MOCK_AGENT], env: { FB_MOCK_SCRIPT: scriptPath } };
}

export interface AcpConn {
  proc: ChildProcess;
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  notify(method: string, params?: unknown): void;
  updates: Array<{ sessionId: string; update: Record<string, unknown> }>;
  /** Answer the agent's permission requests (default: allow). */
  onPermission: (params: unknown) => { outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } };
  exited: Promise<number | null>;
  close(): void;
}

export function connect(launch: { command: string; args: string[]; env?: Record<string, string> }, cwd = process.cwd()): AcpConn {
  const proc = spawn(launch.command, launch.args, { cwd, env: { ...process.env, ...launch.env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map<number | string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let n = 0;
  const send = (m: object) => proc.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const exited = new Promise<number | null>((resolve) => proc.on('exit', (code) => resolve(code)));
  const conn: AcpConn = {
    proc,
    updates: [],
    onPermission: () => ({ outcome: { outcome: 'selected', optionId: 'allow' } }),
    request: (method, params) =>
      new Promise((resolve, reject) => {
        const id = ++n;
        waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
        send({ id, method, params });
      }),
    notify: (method, params) => send({ method, params }),
    exited,
    close: () => {
      proc.stdin!.end();
      proc.kill();
    },
  };
  void exited.then((code) => {
    for (const w of waiting.values()) w.reject(new Error(`agent exited (${code})`));
    waiting.clear();
  });
  createInterface({ input: proc.stdout! }).on('line', (line) => {
    let m: { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { message: string } };
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.method === 'session/update') conn.updates.push(m.params as AcpConn['updates'][number]);
    else if (m.method === 'session/request_permission' && m.id !== undefined) send({ id: m.id, result: conn.onPermission(m.params) });
    else if (m.id !== undefined && waiting.has(m.id)) {
      const w = waiting.get(m.id)!;
      waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error.message));
      else w.resolve(m.result);
    }
  });
  return conn;
}

/** Read the mock agent's transcript (one JSON per line). */
export async function transcript(path: string): Promise<Array<Record<string, unknown>>> {
  const { readFile } = await import('node:fs/promises');
  try {
    return (await readFile(path, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  } catch {
    return [];
  }
}
