/**
 * The HTTP side of the agent panel, as a connect-style middleware (Vite's dev server, or any
 * node http server):
 *
 *   GET  /__flowbench/claude/status   → {ok, version, readDirs, allowedDirs, agent, model}
 *   POST /__flowbench/claude/read-dirs/forget  body {dir}  stop letting the Assistant read a folder without asking
 *   GET  /__flowbench/claude/agents   → {agents: AgentStatus[], config}
 *   GET  /__flowbench/claude/config   → PanelConfig;  PUT body PanelConfig → saved
 *   POST /__flowbench/claude/agents/test  body {agent}  → start it, open a session, list models
 *   POST /__flowbench/claude/turn     body TurnRequest → NDJSON, one StudioEvent per line
 *   POST /__flowbench/claude/permission  body {id, optionId | null}  answers a `permission` event
 *   *    /__flowbench/claude/mcp/<token>  the flowbench tools for the running turn (MCP over HTTP)
 *   GET/PUT/POST /__flowbench/claude/chats…  saved chats (chats.ts)
 *   GET/POST /__flowbench/claude/runs…  repositories and the Run dialog's launch (runs/routes.ts)
 *   GET/PUT  /__flowbench/claude/catalog  every project's workflows, for MCP search (find.ts)
 *   POST     /__flowbench/claude/find     the agent's rerank of a workflow search (find.ts)
 *
 * Closing the turn request stops the turn. Only requests from this machine are served: the
 * server spends the person's agent usage, so it must never answer the network.
 */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { probeAgent } from './acp.js';
import { agentOf, agentStatus } from './agents.js';
import { ChatError, chatStore, validKey, type ChatStore } from './chats.js';
import { configStore, type ConfigStore } from './config.js';
import { readDirsFrom } from './paths.js';
import { createLauncher, type EngineReader, type EngineStart, type Launcher } from './runs/launch.js';
import { createRunManager, type RunManager } from './runs/manager.js';
import { createRepos, type Repos } from './runs/repos.js';
import { runsRoute } from './runs/routes.js';
import { runTurn, type StudioEvent, type TurnOptions, type TurnRequest } from './session.js';
import { serveMcp } from './tools-mcp.js';
import { agentAsk, catalogStore, findRoute, type Ask, type CatalogStore } from './find.js';

export const BASE = '/__flowbench/claude';
export const STUDIO_VERSION = '0.2.0';
const MAX_BODY = 64 * 1024 * 1024;
/** Caps per attachment: text after the browser has read it, images as base64. */
export const MAX_TEXT_ATTACHMENT = 256 * 1024;
export const MAX_IMAGE_ATTACHMENT = 7 * 1024 * 1024;
/** Any other file (a PDF, a large document), as base64: saved for the agent to Read. */
export const MAX_FILE_ATTACHMENT = 28 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const REPO_DIR = fileURLToPath(new URL('../../../', import.meta.url));

type Next = (err?: unknown) => void;

export interface HandlerOptions {
  /** Folders runs start in, which the Assistant reads without asking; default FLOWBENCH_READ_DIRS.
   *  The Assistant asks before reading anywhere else (folders always allowed live in the config). */
  readDirs?: string[];
  /** Where saved chats live; default the repository's .flowbench/chat. */
  chats?: ChatStore;
  /** Agent settings; default the repository's .flowbench/config.json. */
  config?: ConfigStore;
  /** For tests: replaces runTurn / probeAgent. */
  run?: (req: TurnRequest, o: TurnOptions) => Promise<void>;
  probe?: typeof probeAgent;
  /** The folders runs start in and the launch's preflight; default FLOWBENCH_READ_DIRS, fb.sh through bash. */
  runs?: RunManager;
  /** "Run this workflow" (design-2 §1.3); default one over `runs`. */
  launcher?: Launcher;
  /** The engine's start through the Gateway (docs/cutover-spec.md); unset: no run can start, and the Run dialog says so. */
  start?: EngineStart;
  /** What continuing a run reads through the Gateway (docs/runs-update.md); unset: a run cannot continue, and the dialog says so. */
  engine?: EngineReader;
  /** Add a repo from the Run dialog; default the computer's folder picker and config.json. */
  repos?: Repos;
  /** The workflows of every project, as the app last sent them; default .flowbench/catalog.json. */
  catalog?: CatalogStore;
  /** For tests: replaces the agent turn of a search rerank. */
  ask?: Ask;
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
  if (x.kind === 'file') return typeof x.data === 'string' && x.data.length <= MAX_FILE_ATTACHMENT && /^[A-Za-z0-9+/=]*$/.test(x.data);
  if (x.kind === 'image') return IMAGE_TYPES.includes(x.mediaType as string) && typeof x.data === 'string' && x.data.length <= MAX_IMAGE_ATTACHMENT && /^[A-Za-z0-9+/=]*$/.test(x.data);
  return false;
}

function validResume(r: unknown): boolean {
  if (r === undefined) return true;
  const x = r as { sessionId?: unknown; key?: Record<string, unknown> };
  return typeof x?.sessionId === 'string' && !!x.key && typeof x.key.agent === 'string' && typeof x.key.cwd === 'string' && typeof x.key.instructions === 'string';
}

export function validRequest(v: unknown): v is TurnRequest {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.message === 'string' &&
    r.message.trim() !== '' &&
    !!r.doc &&
    typeof r.doc === 'object' &&
    validResume(r.resume) &&
    (r.mode === undefined || r.mode === 'ask' || r.mode === 'edit') &&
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
  const probe = opts.probe ?? probeAgent;
  const readDirs = opts.readDirs ?? readDirsFrom(process.env.FLOWBENCH_READ_DIRS);
  const chats = opts.chats ?? chatStore(REPO_DIR);
  const config = opts.config ?? configStore(REPO_DIR);
  const runs =
    opts.runs ??
    createRunManager({
      readDirs,
      recents: config,
      repos: config,
      agent: () => {
        const c = config.load();
        const model = c.models[c.agent];
        return { agent: agentOf(c.agent)!, ...(model ? { model } : {}) };
      },
    });
  const launcher = opts.launcher ?? createLauncher(runs, { ...(opts.start ? { start: opts.start } : {}), ...(opts.engine ? { engine: opts.engine } : {}) });
  const repos = opts.repos ?? createRepos(runs);
  const catalog = opts.catalog ?? catalogStore(REPO_DIR);
  const who = () => {
    const c = config.load();
    const model = c.models[c.agent];
    return { agent: agentOf(c.agent)!, ...(model ? { model } : {}) };
  };
  const ask = opts.ask ?? agentAsk(who);
  /** Permission questions waiting for the person, by id. */
  const waiting = new Map<string, (optionId: string | undefined) => void>();

  return async (req: IncomingMessage, res: ServerResponse, next: Next): Promise<void> => {
    const url = (req.url ?? '').split('?')[0]!;
    if (!url.startsWith(BASE)) return next();
    if (!isLocal(req)) return json(res, 403, { ok: false, error: 'The agent panel only answers this machine.' });

    if (url.startsWith(`${BASE}/mcp/`)) {
      const token = url.slice(`${BASE}/mcp/`.length);
      let body: unknown;
      if (req.method === 'POST') {
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return json(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null });
        }
      }
      return serveMcp(token, req, res, body);
    }
    if (url === `${BASE}/status` && req.method === 'GET') {
      const c = config.load();
      return json(res, 200, { ok: true, version: STUDIO_VERSION, readDirs, allowedDirs: config.readDirs(), agent: c.agent, agentName: agentOf(c.agent)?.name, model: c.models[c.agent] ?? null });
    }
    if (url.startsWith(`${BASE}/chats`)) return chatsRoute(chats, url, req, res);
    if (url === `${BASE}/agents` && req.method === 'GET') return json(res, 200, { ok: true, agents: agentStatus(), config: config.load() });
    if (url === `${BASE}/config`) {
      if (req.method === 'GET') return json(res, 200, { ok: true, config: config.load() });
      if (req.method === 'PUT') {
        try {
          return json(res, 200, { ok: true, config: config.save(JSON.parse(await readBody(req))) });
        } catch (e) {
          return json(res, 400, { ok: false, error: (e as Error).message });
        }
      }
    }
    if (url === `${BASE}/agents/test` && req.method === 'POST') {
      let id = '';
      try {
        id = String((JSON.parse(await readBody(req)) as { agent?: unknown }).agent ?? '');
      } catch {
        /* falls through to unknown agent */
      }
      const agent = agentOf(id);
      if (!agent) return json(res, 400, { ok: false, error: `Unknown agent "${id}".` });
      return json(res, 200, await probe(agent, readDirs[0] ?? REPO_DIR));
    }
    if (url === `${BASE}/read-dirs/forget` && req.method === 'POST') {
      try {
        const dir = (JSON.parse(await readBody(req)) as { dir?: unknown }).dir;
        if (typeof dir !== 'string' || !dir) return json(res, 400, { ok: false, error: 'Give {dir}.' });
        config.forgetRead(dir);
        return json(res, 200, { ok: true, allowedDirs: config.readDirs() });
      } catch (e) {
        return json(res, 400, { ok: false, error: (e as Error).message });
      }
    }
    if (url === `${BASE}/permission` && req.method === 'POST') {
      try {
        const b = JSON.parse(await readBody(req)) as { id?: unknown; optionId?: unknown };
        const resolve = waiting.get(String(b.id));
        if (!resolve) return json(res, 404, { ok: false, error: 'That question is no longer open.' });
        waiting.delete(String(b.id));
        resolve(typeof b.optionId === 'string' ? b.optionId : undefined);
        return json(res, 200, { ok: true });
      } catch (e) {
        return json(res, 400, { ok: false, error: (e as Error).message });
      }
    }
    if (await runsRoute(runs, BASE, url, req, res, () => readBody(req), launcher, repos)) return;
    if (await findRoute(BASE, url, req, res, () => readBody(req), { catalog, ask, agentName: () => who().agent.name })) return;
    if (url !== `${BASE}/turn` || req.method !== 'POST') return json(res, 404, { ok: false, error: 'Not found.' });

    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch (e) {
      return json(res, 400, { ok: false, error: `Bad request: ${(e as Error).message}` });
    }
    if (!validRequest(body)) return json(res, 400, { ok: false, error: `Send {message, doc, resume?, context?, attachments?}. Attachments: text up to ${MAX_TEXT_ATTACHMENT / 1024} KB, png/jpeg/gif/webp images up to 5 MB, other files up to 20 MB, at most 20.` });

    res.statusCode = 200;
    res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-accel-buffering', 'no');
    res.flushHeaders?.();
    const stop = new AbortController();
    const mine = new Set<string>();
    res.on('close', () => {
      stop.abort();
      for (const id of mine) waiting.get(id)?.(undefined);
    });
    const emit = (e: StudioEvent) => {
      if (!res.writableEnded) res.write(JSON.stringify(e) + '\n');
    };
    const cfg = config.load();
    const agent = agentOf(cfg.agent)!;
    const model = cfg.models[cfg.agent];
    // The address this request reached the server on (Vite may listen on ::1 only, as "localhost").
    const port = req.socket.localPort;
    const local = (req.socket.localAddress ?? '127.0.0.1').replace(/^::ffff:/, '');
    const host = local.includes(':') ? `[${local}]` : local;
    await run(body, {
      emit,
      signal: stop.signal,
      agent,
      ...(model ? { model } : {}),
      readDirs,
      readAccess: { allowed: () => config.readDirs(), remember: (dir) => config.allowRead(dir) },
      mcpBase: `http://${host}:${port}${BASE}/mcp`,
      askPermission: (id) =>
        new Promise((resolve) => {
          mine.add(id);
          waiting.set(id, (o) => {
            mine.delete(id);
            resolve(o);
          });
        }),
      turnId: randomBytes(4).toString('hex'),
    });
    res.end();
  };
}
