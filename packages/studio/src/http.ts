/**
 * The HTTP side of the Claude panel, as a connect-style middleware (Vite's dev server, or any
 * node http server):
 *
 *   GET  /__flowbench/claude/status  → {"ok": true, "version": "0.1.0"}
 *   POST /__flowbench/claude/turn    body TurnRequest → NDJSON, one StudioEvent per line
 *
 * Closing the request stops the turn. Only requests from this machine are served: the server
 * spends the person's Claude usage, so it must never answer the network.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { runTurn, type StudioEvent, type TurnOptions, type TurnRequest } from './session.js';

export const BASE = '/__flowbench/claude';
export const STUDIO_VERSION = '0.1.0';
const MAX_BODY = 8 * 1024 * 1024;

type Next = (err?: unknown) => void;

export interface HandlerOptions {
  model?: string;
  /** For tests: replaces runTurn. */
  run?: (req: TurnRequest, o: TurnOptions) => Promise<void>;
}

const isLocal = (req: IncomingMessage): boolean => {
  const a = req.socket.remoteAddress ?? '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) reject(new Error('The request is too large.'));
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res: ServerResponse, code: number, v: unknown): void {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(v));
}

export function validRequest(v: unknown): v is TurnRequest {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return typeof r.message === 'string' && r.message.trim() !== '' && !!r.doc && typeof r.doc === 'object' && (r.sessionId === undefined || typeof r.sessionId === 'string');
}

export function claudeMiddleware(opts: HandlerOptions = {}) {
  const run = opts.run ?? runTurn;
  return async (req: IncomingMessage, res: ServerResponse, next: Next): Promise<void> => {
    const url = (req.url ?? '').split('?')[0]!;
    if (!url.startsWith(BASE)) return next();
    if (!isLocal(req)) return json(res, 403, { ok: false, error: 'The Claude panel only answers this machine.' });
    if (url === `${BASE}/status` && req.method === 'GET') return json(res, 200, { ok: true, version: STUDIO_VERSION });
    if (url !== `${BASE}/turn` || req.method !== 'POST') return json(res, 404, { ok: false, error: 'Not found.' });

    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch (e) {
      return json(res, 400, { ok: false, error: `Bad request: ${(e as Error).message}` });
    }
    if (!validRequest(body)) return json(res, 400, { ok: false, error: 'Send {message, doc, sessionId?, context?}.' });

    res.statusCode = 200;
    res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-accel-buffering', 'no');
    res.flushHeaders?.();
    const stop = new AbortController();
    res.on('close', () => stop.abort());
    const emit = (e: StudioEvent) => {
      if (!res.writableEnded) res.write(JSON.stringify(e) + '\n');
    };
    await run(body, { emit, signal: stop.signal, ...(opts.model ? { model: opts.model } : {}) });
    res.end();
  };
}
