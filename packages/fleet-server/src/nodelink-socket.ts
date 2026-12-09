/**
 * The node link's transport, Fleet's side (FLOW-6, ADR-0059): a `ws` WebSocket on Fleet's own port,
 * reached by an HTTP upgrade. Every upgrade is answered here, in the door's order (`http.ts`'s
 * header comment, FL5 as amended by ADR-0059):
 *
 * 1. the path is `NODE_LINK_PATH`, the second open entry point: the upgrade must name
 *    `node-link/2.x` in `CONTRACT_HEADER` (400 `incompatible` otherwise, naming `node-link/2.0`);
 *    then the WebSocket opens and the handshake (`nodelink.ts`) is the credential: no token is read;
 * 2. any other path: no known token is 401 (`noToken`), known path or not. That includes `/livez`
 *    and `/readyz`: a plain GET there needs no token, but an upgrade never reaches the probes;
 * 3. with a known token, the contract for that client (400 `incompatible`), then 404 (`nothingAt`):
 *    no route takes an upgrade.
 *
 * A refused upgrade is written to the raw socket by `refuseUpgrade`: the status the caller gives
 * (never looked up from the error's code), the headers `service-node`'s `send()` writes, the
 * contract it is in, and the `ServiceError` body. Every upgrade's socket is given an error listener
 * first (`guard`): a peer that resets it is destroyed quietly, and Fleet keeps serving.
 *
 * Once open, each text frame is JSON through `linkStep`; a binary frame, a frame that is not JSON,
 * or one over `NODE_LINK_FRAME_BYTES` is refused and the link closed. A link must be welcomed within
 * the handshake's time, or it is closed. One link per machine: a newer one closes the older with
 * code 4000. What a step records (the hello on welcome, each heartbeat) is written to the store;
 * status is derived from it on read (`livenessOf`), so a dropped link changes nothing here.
 *
 * This file is not one `check:standard` scans as a request door (REQUEST_DOORS): the shapes it
 * reads strictly are marked commands in `node-link.ts`, and the contract tests prove it.
 */
import { STATUS_CODES, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { SigningKey } from '@flowbench/fleet';
import { CONTRACT_HEADER, FLEET_API_CONTRACT, FLEET_API_SERVICE, HTTP_STATUS, NODE_LINK_CONTRACT, NODE_LINK_PATH, NODE_LINK_SERVICE } from '@flowbench/contracts';
import { header } from '@flowbench/service-node';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { clientOf, type Tokens } from './auth.js';
import { contractProblem, noToken, nothingAt, type Refusal } from './http.js';
import { LINK_START, linkStep, type LinkRecord, type LinkState } from './nodelink.js';
import type { FleetStore } from './store.js';

/** FL17: the largest frame a node may send until FLOW-7 carries work over the link. */
export const NODE_LINK_FRAME_BYTES = 64 * 1024;
/** FL13: how long a link has to be welcomed. */
export const DEFAULT_HANDSHAKE_MS = 10_000;

/** Close codes: a newer link for the same machine, a handshake too late, a refusal, Fleet's own fault. */
export const CLOSE = { replaced: 4000, late: 4001, refused: 1008, fault: 1011 } as const;

export interface NodeLinkOptions {
  store: FleetStore;
  key: SigningKey;
  tokens: Tokens;
  /** The clock, in ms since the epoch. */
  now: () => number;
  handshakeMs: number;
  report: (what: string, error: unknown) => void;
  /** Told of each record after it is kept: a seam for what waits on a link (tests, R8). */
  kept?: (r: LinkRecord) => void;
}

export interface NodeLinks {
  /** The handler for the HTTP server's `upgrade` event. */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** Ends every open link at once. */
  close(): void;
}

/** Answers a refused upgrade on the raw socket, as the door would answer the request, and ends it. */
export function refuseUpgrade(socket: Duplex, contract: string, r: Refusal): void {
  guard(socket);
  const body = JSON.stringify(r.error);
  const head = [
    `HTTP/1.1 ${String(r.status)} ${STATUS_CODES[r.status] ?? ''}`,
    'content-type: application/json; charset=utf-8',
    `content-length: ${String(Buffer.byteLength(body))}`,
    'cache-control: no-store',
    `${CONTRACT_HEADER}: ${contract}`,
    'connection: close',
  ];
  socket.once('finish', () => socket.destroy());
  socket.end(`${head.join('\r\n')}\r\n\r\n${body}`);
}

export function nodeLinks(o: NodeLinkOptions): NodeLinks {
  const wss = new WebSocketServer({ noServer: true, maxPayload: NODE_LINK_FRAME_BYTES });
  const open = new Set<WebSocket>();
  /** The one link each machine has. */
  const links = new Map<string, WebSocket>();

  const keep = (r: LinkRecord, ws: WebSocket): void => {
    if (r.kind === 'heartbeat') {
      o.store.heartbeat(r.machine, r.heartbeat, o.now());
      o.kept?.(r);
      return;
    }
    o.store.linked(r.machine, r.hello, o.now());
    const older = links.get(r.machine);
    links.set(r.machine, ws);
    if (older !== undefined && older !== ws) older.close(CLOSE.replaced, 'A newer link for this machine opened.');
    o.kept?.(r);
  };

  const serve = (ws: WebSocket): void => {
    open.add(ws);
    let state: LinkState = LINK_START;
    const late = setTimeout(() => {
      ws.close(CLOSE.late, 'The handshake did not finish in time.');
    }, o.handshakeMs);
    ws.on('message', (data: RawData, binary: boolean) => {
      const step = linkStep(state, binary ? null : parse(data), { key: o.key, machine: (id) => o.store.machine(id) });
      state = step.state;
      try {
        if (step.record !== undefined) keep(step.record, ws);
      } catch (e) {
        o.report('node link: keeping what the node said', e);
        ws.close(CLOSE.fault, 'Fleet could not keep what this link said.');
        return;
      }
      for (const m of step.send) ws.send(JSON.stringify(m));
      if (state.kind === 'linked') clearTimeout(late);
      if (step.close) ws.close(CLOSE.refused, 'refused');
    });
    // an oversize frame is closed by ws itself (1009) and reported here; nothing else to do
    ws.on('error', () => undefined);
    ws.on('close', () => {
      clearTimeout(late);
      open.delete(ws);
      if (state.kind === 'linked' && links.get(state.machine) === ws) links.delete(state.machine);
    });
  };

  return {
    upgrade(req, socket, head) {
      // node:http drops its own error listener on an upgrade, and ws adds one only in handleUpgrade
      guard(socket);
      const path = new URL(req.url ?? '/', 'http://fleet').pathname;
      const method = req.method ?? 'GET';
      // 1. the open link path: its contract, then the handshake is the credential
      if (path === NODE_LINK_PATH) {
        const problem = contractProblem(header(req, CONTRACT_HEADER), NODE_LINK_SERVICE, NODE_LINK_CONTRACT, 'node');
        if (problem !== undefined) {
          refuseUpgrade(socket, NODE_LINK_CONTRACT, { status: HTTP_STATUS.incompatible, error: problem });
          return;
        }
        wss.handleUpgrade(req, socket, head, serve);
        return;
      }
      // 2. any other path: the token, as at the door's step 4
      const client = clientOf(o.tokens, req);
      if (client === undefined) {
        refuseUpgrade(socket, FLEET_API_CONTRACT, noToken());
        return;
      }
      // 3. the contract for that client (step 5), then nothing takes an upgrade (step 6)
      const problem = contractProblem(header(req, CONTRACT_HEADER), FLEET_API_SERVICE, FLEET_API_CONTRACT, client);
      refuseUpgrade(socket, FLEET_API_CONTRACT, problem !== undefined ? { status: HTTP_STATUS.incompatible, error: problem } : nothingAt(method, path));
    },
    close() {
      for (const ws of open) ws.terminate();
      wss.close();
    },
  };
}

/** The upgrade sockets already given an error listener. */
const guarded = new WeakSet<Duplex>();

/**
 * Gives an upgrade's raw socket an error listener, once: a peer that resets it (ECONNRESET) is not
 * Fleet's fault, so the socket is destroyed and nothing is reported. Without one, the error would be
 * uncaught and end Fleet's process.
 */
function guard(socket: Duplex): void {
  if (guarded.has(socket)) return;
  guarded.add(socket);
  socket.on('error', () => socket.destroy());
}

/**
 * A text frame's JSON, or the text itself when it is not JSON (which `linkStep` then refuses). The
 * server keeps `ws`'s default `binaryType`, `nodebuffer`, so a frame is always one Buffer.
 */
function parse(data: RawData): unknown {
  const text = (data as Buffer).toString('utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
