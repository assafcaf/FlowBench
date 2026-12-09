/**
 * The node link's transport, the node's side (FLOW-6, ADR-0066): a `ws` WebSocket to the pinned
 * Fleet, on Fleet's own port at `NODE_LINK_PATH`, naming `node-link/2.0` in `CONTRACT_HEADER`.
 * `http:` is dialled as `ws:`, `https:` as `wss:`; TLS is Node's own, checked against the system's
 * certificate authorities (FlowBench issues no certificates, US-5).
 *
 * Each connection runs the handshake through `nodeStep` (`link.ts`). Once linked it sends a
 * heartbeat at once and then every `NODE_HEARTBEAT_SECONDS`: no slot is in use until FLOW-7 runs
 * work, and the machine's free CPU, memory and disk. A link that drops is dialled again with a
 * capped backoff (1 s doubling to 30 s, with jitter), reset once a link is welcomed. A refusal
 * (Fleet refused this machine, or Fleet is not the one pinned) ends the run: retrying cannot help.
 *
 * This file is not one `check:standard` scans as a request door (REQUEST_DOORS): `FleetToNode`, which
 * it reads strictly, is marked a command in `node-link.ts`, and the contract tests prove it.
 */
import { promises as fs } from 'node:fs';
import { cpus, freemem } from 'node:os';
import type { SigningKey } from '@flowbench/fleet';
import { CONTRACT_HEADER, NODE_HEARTBEAT_SECONDS, NODE_LINK_CONTRACT, NODE_LINK_PATH, type NodeHeartbeat } from '@flowbench/contracts';
import { WebSocket } from 'ws';
import type { FleetPin } from './identity.js';
import { nodeStep, openLink, type NodeInfo, type NodeLinkState } from './link.js';

/** What a heartbeat says of the machine; a value it cannot tell is left out. */
export type MachineStats = Pick<NodeHeartbeat, 'cpuFree' | 'memoryFreeMb' | 'diskFreeMb'>;

/** The largest frame the node takes from Fleet until FLOW-7 carries work (FL17). */
export const LINK_FRAME_BYTES = 64 * 1024;
export const BACKOFF = { firstMs: 1000, maxMs: 30_000 } as const;

export interface NodeRunDeps {
  identity: SigningKey;
  pin: FleetPin;
  info: NodeInfo;
  /** What each heartbeat says of the machine. */
  stats: () => Promise<MachineStats>;
  /** Between heartbeats (default `NODE_HEARTBEAT_SECONDS`). */
  heartbeatMs?: number;
  /** The backoff between dials (default 1 s to 30 s). */
  backoff?: { firstMs: number; maxMs: number };
  /** In [0, 1), for the jitter (default `Math.random`). */
  random?: () => number;
  log: (line: string) => void;
  /** Ends the run: the link is closed and no other is dialled. */
  signal?: AbortSignal;
}

/** How a run ended: stopped by its signal, or refused (by Fleet, or of Fleet). */
export type NodeRunEnd = { kind: 'stopped' } | { kind: 'refused'; reason: string };

/** The link URL for the Fleet at `url`: `http:` becomes `ws:`, `https:` becomes `wss:`. */
export function linkUrlOf(url: string): string {
  const u = new URL(url);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${u.href.replace(/\/+$/u, '')}${NODE_LINK_PATH}`;
}

/** The wait before dial number `attempt` (from 0): doubling from `firstMs`, at most `maxMs`, times a jitter in [0.5, 1). */
export function backoffMs(attempt: number, b: { firstMs: number; maxMs: number }, random: () => number): number {
  return Math.round(Math.min(b.maxMs, b.firstMs * 2 ** attempt) * (0.5 + random() / 2));
}

/** Links this machine to its pinned Fleet, and keeps it linked until `signal` or a refusal. */
export async function runNode(d: NodeRunDeps): Promise<NodeRunEnd> {
  const stopped = (): boolean => d.signal?.aborted === true;
  let attempt = 0;
  while (!stopped()) {
    const r = await connectOnce(d);
    if (r.kind === 'refused') return r;
    if (stopped()) break;
    if (r.linked) attempt = 0;
    const wait = backoffMs(attempt, d.backoff ?? BACKOFF, d.random ?? Math.random);
    attempt += 1;
    d.log(`The link to Fleet is down (${r.why}); trying again in ${(wait / 1000).toFixed(1)} s.`);
    await sleep(wait, d.signal);
  }
  return { kind: 'stopped' };
}

type Dropped = { kind: 'dropped'; linked: boolean; why: string };

function connectOnce(d: NodeRunDeps): Promise<Dropped | { kind: 'refused'; reason: string }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(linkUrlOf(d.pin.url), { headers: { [CONTRACT_HEADER]: NODE_LINK_CONTRACT }, maxPayload: LINK_FRAME_BYTES, handshakeTimeout: 10_000 });
    // a fresh nonce for each connection (ADR-0065)
    const opened = openLink(d.identity, d.info);
    let state: NodeLinkState = opened.state;
    let linked = false;
    let refusal: string | undefined;
    let why: string | undefined;
    let beat: ReturnType<typeof setInterval> | undefined;
    const stop = (): void => {
      ws.terminate();
    };
    d.signal?.addEventListener('abort', stop, { once: true });

    const heartbeat = async (): Promise<void> => {
      let stats: MachineStats = {};
      try {
        stats = await d.stats();
      } catch {
        // a heartbeat without the machine's figures still says it is alive
      }
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'heartbeat', slotsUsed: 0, ...stats } satisfies NodeHeartbeat));
    };

    ws.on('open', () => {
      ws.send(JSON.stringify(opened.hello));
    });
    ws.on('message', (data) => {
      // the client keeps `ws`'s default `binaryType`, `nodebuffer`: a frame is one Buffer
      const s = nodeStep(state, parse((data as Buffer).toString('utf8')), d.identity, d.pin);
      state = s.state;
      for (const m of s.send) ws.send(JSON.stringify(m));
      if (s.state.kind === 'linked' && !linked) {
        linked = true;
        d.log(`Linked to Fleet at ${d.pin.url} as machine ${s.state.machine}.`);
        void heartbeat();
        beat = setInterval(() => void heartbeat(), d.heartbeatMs ?? NODE_HEARTBEAT_SECONDS * 1000);
      }
      if (s.close) {
        if (s.state.kind === 'refused') refusal = s.state.reason;
        ws.close();
      }
    });
    ws.on('unexpected-response', (req, res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => {
        if (text.length < 2000) text += c;
      });
      res.on('end', () => {
        why = `Fleet answered ${String(res.statusCode)}: ${messageOf(text)}`;
        req.destroy();
        ws.terminate();
      });
    });
    ws.on('error', (e) => {
      why ??= e.message;
    });
    ws.on('close', (code, reason) => {
      clearInterval(beat);
      d.signal?.removeEventListener('abort', stop);
      if (refusal !== undefined) resolve({ kind: 'refused', reason: refusal });
      else resolve({ kind: 'dropped', linked, why: why ?? `closed ${String(code)}${reason.length > 0 ? `: ${String(reason)}` : ''}` });
    });
  });
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** Fleet's words in a refused upgrade, read tolerantly. */
function messageOf(text: string): string {
  const m: unknown = parse(text);
  return typeof m === 'object' && m !== null && 'message' in m && typeof m.message === 'string' ? m.message : 'no reason given';
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

const MIB = 1024 * 1024;
const cpuTimes = (): { idle: number; total: number } =>
  cpus().reduce((a, c) => ({ idle: a.idle + c.times.idle, total: a.total + c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq }), { idle: 0, total: 0 });

/**
 * The machine's figures for each heartbeat: the idle share of the CPU between two heartbeats (from
 * `os.cpus()`, which Windows has too, unlike the load average), free memory, and the free disk of
 * the data folder (`statfs`).
 */
export function machineStats(dataDir: string): () => Promise<MachineStats> {
  let last = cpuTimes();
  return async () => {
    const at = cpuTimes();
    const total = at.total - last.total;
    const cpuFree = total > 0 ? Math.min(1, Math.max(0, (at.idle - last.idle) / total)) : undefined;
    last = at;
    let diskFreeMb: number | undefined;
    try {
      const s = await fs.statfs(dataDir);
      diskFreeMb = Math.floor((s.bavail * s.bsize) / MIB);
    } catch {
      diskFreeMb = undefined;
    }
    return { ...(cpuFree !== undefined ? { cpuFree } : {}), memoryFreeMb: Math.floor(freemem() / MIB), ...(diskFreeMb !== undefined ? { diskFreeMb } : {}) };
  };
}
