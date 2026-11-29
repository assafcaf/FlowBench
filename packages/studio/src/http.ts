/**
 * The HTTP side of the Claude panel, as a connect-style middleware (Vite's dev server, or any
 * node http server):
 *
 *   GET  /__flowbench/claude/status  → {"ok": true, "version": "0.1.0"}
 *   POST /__flowbench/claude/turn    body TurnRequest → NDJSON, one StudioEvent per line
 *   GET  /__flowbench/claude/chats?key=<workflow>          → {current, list}  saved chats
 *   GET  /__flowbench/claude/chats?key=<workflow>&id=<id>  → {chat}
 *   PUT  /__flowbench/claude/chats   body {key, chat, previousKey?}  save, make current
 *   POST /__flowbench/claude/chats/current  body {key, id | null}    reopen one, or none
 *
 * Closing the request stops the turn. Only requests from this machine are served: the server
 * spends the person's Claude usage, so it must never answer the network.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { ChatError, chatStore, validKey, type ChatStore } from './chats.js';
import { readDirsFrom } from './paths.js';
import { runTurn, type StudioEvent, type TurnOptions, type TurnRequest } from './session.js';

export const BASE = '/__flowbench/claude';
export const STUDIO_VERSION = '0.1.0';
const MAX_BODY = 24 * 1024 * 1024;
/** Caps per attachment: text after the browser has read it, images as base64. */
export const MAX_TEXT_ATTACHMENT = 256 * 1024;
export const MAX_IMAGE_ATTACHMENT = 7 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

type Next = (err?: unknown) => void;

export interface HandlerOptions {
  model?: string;
  /** Folders Claude may read; default FLOWBENCH_READ_DIRS. */
  readDirs?: string[];
  /** Where saved chats live; default the repository's .flowbench/chat. */
  chats?: ChatStore;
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

function validAttachment(a: unknown): boolean {
  if (!a || typeof a !== 'object') return false;
  const x = a as Record<string, unknown>;
  if (typeof x.name !== 'string' || !x.name) return false;
  if (x.kind === 'text') return typeof x.text === 'string' && x.text.length <= MAX_TEXT_ATTACHMENT;
  if (x.kind === 'image') return IMAGE_TYPES.includes(x.mediaType as string) && typeof x.data === 'string' && x.data.length <= MAX_IMAGE_ATTACHMENT && /^[A-Za-z0-9+/=]*$/.test(x.data);
  return false;
}

export function validRequest(v: unknown): v is TurnRequest {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.message === 'string' &&
    r.message.trim() !== '' &&
    !!r.doc &&
    typeof r.doc === 'object' &&
    (r.sessionId === undefined || typeof r.sessionId === 'string') &&
    (r.attachments === undefined || (Array.isArray(r.attachments) && r.attachments.length <= 20 && r.attachments.every(validAttachment)))
  );
}

async function chatsRoute(chats: ChatStore, url: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    if (url === `${BASE}/chats` && req.method === 'GET') {
      const q = new URL(req.url ?? '', 'http://x').searchParams;
      const key = q.get('key');
      if (!validKey(key)) return json(res, 400, { ok: false, error: 'Give ?key=<workflow>.' });
      const id = q.get('id');
      if (id) return json(res, 200, { ok: true, chat: chats.get(key, id) });
      return json(res, 200, { ok: true, ...chats.load(key) });
    }
    const body = JSON.parse((await readBody(req)) || '{}') as Record<string, unknown>;
    if (url === `${BASE}/chats` && req.method === 'PUT') {
      chats.save(String(body.key), body.chat as never, typeof body.previousKey === 'string' ? body.previousKey : undefined);
      return json(res, 200, { ok: true });
    }
    if (url === `${BASE}/chats/current` && req.method === 'POST') {
      chats.setCurrent(String(body.key), typeof body.id === 'string' ? body.id : null);
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { ok: false, error: 'Not found.' });
  } catch (e) {
    return json(res, e instanceof ChatError || e instanceof SyntaxError ? 400 : 500, { ok: false, error: (e as Error).message });
  }
}

export function claudeMiddleware(opts: HandlerOptions = {}) {
  const run = opts.run ?? runTurn;
  const readDirs = opts.readDirs ?? readDirsFrom(process.env.FLOWBENCH_READ_DIRS);
  const chats = opts.chats ?? chatStore(fileURLToPath(new URL('../../../', import.meta.url)));
  return async (req: IncomingMessage, res: ServerResponse, next: Next): Promise<void> => {
    const url = (req.url ?? '').split('?')[0]!;
    if (!url.startsWith(BASE)) return next();
    if (!isLocal(req)) return json(res, 403, { ok: false, error: 'The Claude panel only answers this machine.' });
    if (url === `${BASE}/status` && req.method === 'GET') return json(res, 200, { ok: true, version: STUDIO_VERSION, readDirs });
    if (url.startsWith(`${BASE}/chats`)) return chatsRoute(chats, url, req, res);
    if (url !== `${BASE}/turn` || req.method !== 'POST') return json(res, 404, { ok: false, error: 'Not found.' });

    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch (e) {
      return json(res, 400, { ok: false, error: `Bad request: ${(e as Error).message}` });
    }
    if (!validRequest(body)) return json(res, 400, { ok: false, error: `Send {message, doc, sessionId?, context?, attachments?}. Attachments: text up to ${MAX_TEXT_ATTACHMENT / 1024} KB, png/jpeg/gif/webp images up to 5 MB, at most 20.` });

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
    await run(body, { emit, signal: stop.signal, readDirs, ...(opts.model ? { model: opts.model } : {}) });
    res.end();
  };
}
