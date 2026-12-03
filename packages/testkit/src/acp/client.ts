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
  /** What `write: "outputs"` puts in each file. */
  text?: string;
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
  /** Shell commands the agent runs itself (its Bash tool), in its folder; the first that fails ends the turn without its outputs. */
  run?: string[];
}

export interface MockScript {
  record?: string;
  /** `times`: how many sessions the rule may serve, counted across agent processes; then later rules match. */
  rules?: Array<{ match: string; times?: number; turns: MockTurn[] }>;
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
  /** Called with each session update as it arrives: a test waits on this signal, never on time (R8). */
  onUpdate: (u: AcpConn['updates'][number]) => void;
  /** Answer the agent's permission requests (default: allow). */
  onPermission: (params: unknown) => { outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } };
  exited: Promise<number | null>;
  close(): void;
}

export function connect(launch: { command: string; args: string[]; env?: Record<string, string> }, cwd = process.cwd()): AcpConn {
  const proc = spawn(launch.command, launch.args, { cwd, env: { ...process.env, ...launch.env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const { stdin, stdout } = proc;
  const waiting = new Map<number | string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let n = 0;
  const send = (m: object): void => {
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  };
  const exited = new Promise<number | null>((resolve) => {
    proc.on('exit', (code) => {
      resolve(code);
    });
  });
  const conn: AcpConn = {
    proc,
    updates: [],
    onUpdate: () => undefined,
    onPermission: () => ({ outcome: { outcome: 'selected', optionId: 'allow' } }),
    request: (method, params) =>
      new Promise((resolve, reject) => {
        const id = ++n;
        waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
        send({ id, method, params });
      }),
    notify: (method, params) => {
      send({ method, params });
    },
    exited,
    close: () => {
      stdin.end();
      proc.kill();
    },
  };
  void exited.then((code) => {
    for (const w of waiting.values()) w.reject(new Error(`agent exited (${String(code)})`));
    waiting.clear();
  });
  createInterface({ input: stdout }).on('line', (line) => {
    const m = rpcMessage(line);
    if (m.method === 'session/update') {
      const u = sessionUpdate(m.params);
      conn.updates.push(u);
      conn.onUpdate(u);
    }
    else if (m.method === 'session/request_permission' && m.id !== undefined) send({ id: m.id, result: conn.onPermission(m.params) });
    else if (m.id !== undefined) {
      const w = waiting.get(m.id);
      if (!w) return; // an answer to nothing this client asked: not ours to settle
      waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error.message));
      else w.resolve(m.result);
    }
  });
  return conn;
}

/** One JSON-RPC message from the agent; a line that is not one fails loudly (R4, R6). */
interface RpcMessage {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message: string };
}
function rpcMessage(line: string): RpcMessage {
  const v: unknown = JSON.parse(line);
  if (!isRecord(v)) throw new Error(`the agent wrote a line that is not a JSON-RPC message: ${line.slice(0, 80)}`);
  const out: RpcMessage = {};
  if (typeof v['id'] === 'number' || typeof v['id'] === 'string') out.id = v['id'];
  if (typeof v['method'] === 'string') out.method = v['method'];
  if ('params' in v) out.params = v['params'];
  if ('result' in v) out.result = v['result'];
  const err = v['error'];
  if (isRecord(err)) out.error = { message: typeof err['message'] === 'string' ? err['message'] : JSON.stringify(err) };
  return out;
}
function sessionUpdate(p: unknown): AcpConn['updates'][number] {
  if (!isRecord(p) || typeof p['sessionId'] !== 'string' || !isRecord(p['update'])) throw new Error(`a session/update without a session or an update: ${JSON.stringify(p).slice(0, 80)}`);
  return { sessionId: p['sessionId'], update: p['update'] };
}
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Read the mock agent's transcript (one JSON object per line). A transcript not written yet is empty. */
export async function transcript(path: string): Promise<Array<Record<string, unknown>>> {
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(path, 'utf8').catch((e: unknown) => {
    if (isRecord(e) && e['code'] === 'ENOENT') return '';
    throw e;
  });
  return text
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => {
      const v: unknown = JSON.parse(l);
      if (!isRecord(v)) throw new Error(`a transcript line is not an object: ${l.slice(0, 80)}`);
      return v;
    });
}
