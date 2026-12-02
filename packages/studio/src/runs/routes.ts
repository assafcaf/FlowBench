/**
 * The `/runs…` endpoints under BASE (design §3.4). Local-only like the rest of the studio server
 * (http.ts checks before it gets here); errors are `{ok:false, error}` in plain words.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Launcher } from './launch.js';
import type { Repos } from './repos.js';
import { RunError } from './common.js';
import type { RunManager } from './manager.js';
import { TalkError } from './talks.js';
import type { RunEvent } from './types.js';

export const PING_MS = 15_000;

function json(res: ServerResponse, code: number, v: unknown): void {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(v));
}

/**
 * A POST under /runs starts or steers a coding agent, so a page on another site must not be able to
 * send one: the body must be JSON (a cross-site form or `text/plain` fetch cannot send that without a
 * preflight) and the browser must not say the request is cross-site.
 */
export function crossSite(req: IncomingMessage): void {
  const site = String(req.headers['sec-fetch-site'] ?? '').toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') throw new RunError(403, 'Runs can only be changed from the FlowBench app.');
  const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/json') throw new RunError(415, 'Send the request as application/json.');
}

/** Handles `${base}/runs…`; returns false for any other path. */
export async function runsRoute(
  runs: RunManager,
  base: string,
  url: string,
  req: IncomingMessage,
  res: ServerResponse,
  readBody: () => Promise<string>,
  launcher?: Launcher,
  repos?: Repos,
): Promise<boolean> {
  if (url !== `${base}/runs` && !url.startsWith(`${base}/runs/`)) return false;
  const rest = url.slice(`${base}/runs`.length); // "", "/folders", "/stream", "/<rid>", "/<rid>/answer"…
  const method = req.method ?? 'GET';
  const body = async (): Promise<Record<string, unknown>> => {
    const t = await readBody();
    if (!t.trim()) return {};
    const v = JSON.parse(t) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new RunError(400, 'Send a JSON object.');
    return v as Record<string, unknown>;
  };
  const project = new URL(req.url ?? '', 'http://x').searchParams.get('project') || undefined;
  try {
    if (method === 'POST') crossSite(req);
    if (rest === '/stream' && method === 'GET') {
      res.statusCode = 200;
      res.setHeader('content-type', 'text/event-stream; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      res.setHeader('connection', 'keep-alive');
      res.setHeader('x-accel-buffering', 'no');
      res.flushHeaders?.();
      res.write(': connected\n\n');
      const off = runs.subscribe((e: RunEvent) => {
        if (!res.writableEnded) res.write(`data: ${JSON.stringify(e)}\n\n`);
      });
      const ping = setInterval(() => {
        if (!res.writableEnded) res.write(': ping\n\n');
      }, PING_MS);
      const end = () => {
        clearInterval(ping);
        off();
      };
      req.on('close', end);
      res.on('close', end);
      return true;
    }
    if (rest === '/folders' && method === 'GET') {
      await runs.settle();
      const place = repos?.suggestedPlace(project);
      json(res, 200, { ok: true, folders: await runs.folders(project), ...(repos ? { canAdd: true } : {}), ...(place ? { place } : {}) });
      return true;
    }
    // Add a repo (repos.ts): the computer's own folder picker says where; the browser never does.
    if (repos && rest === '/folders/add' && method === 'POST') {
      await body();
      json(res, 200, await repos.addExisting());
      return true;
    }
    if (repos && rest === '/folders/place' && method === 'POST') {
      await body();
      json(res, 200, await repos.pickPlace());
      return true;
    }
    if (repos && rest === '/folders/new' && method === 'POST') {
      json(res, 200, repos.create(await body()));
      return true;
    }
    if (repos && rest === '/folders/remove' && method === 'POST') {
      json(res, 200, repos.remove(String((await body()).folder ?? '')));
      return true;
    }
    if (repos && rest === '/folders/fix' && method === 'POST') {
      const b = await body();
      if (b.action === 'init') {
        json(res, 200, repos.init(String(b.folder ?? '')));
        return true;
      }
      if (launcher) {
        json(res, 200, launcher.fixFolder(b));
        return true;
      }
    }
    if (rest === '' && method === 'GET') {
      json(res, 200, { ok: true, runs: await runs.list(project, new URL(req.url ?? '', 'http://x').searchParams.get('q') ?? undefined) });
      return true;
    }
    if (rest === '' && method === 'POST') {
      const b = await body();
      const inputs = b.inputs && typeof b.inputs === 'object' ? (b.inputs as Record<string, unknown>) : {};
      json(res, 200, { ok: true, rid: await runs.start(String(b.folder ?? ''), String(b.command ?? ''), inputs) });
      return true;
    }
    if (launcher && rest === '/folders/fix' && method === 'POST') {
      json(res, 200, launcher.fixFolder(await body()));
      return true;
    }
    if (launcher && rest === '/launch/plan' && method === 'POST') {
      const b = await body();
      // a finished run whose state was not worked out since the server started is not "open"
      await runs.settle();
      json(res, 200, { ok: true, plan: launcher.plan(b) });
      return true;
    }
    if (launcher && rest === '/launch' && method === 'POST') {
      json(res, 200, await launcher.launch(await body()));
      return true;
    }
    // Talks: /<rid>/talks, /<rid>/talks/<tid>, /<rid>/talks/<tid>/(permission|apply|stop)
    const tm = rest.match(/^\/([^/]+)\/talks(?:\/([0-9a-f]{8})(?:\/(permission|apply|stop))?)?$/);
    if (tm) {
      const rid = decodeURIComponent(tm[1]!);
      const tid = tm[2];
      const act = tm[3];
      const t = runs.talks;
      if (!tid && method === 'GET') json(res, 200, { ok: true, talks: t.list(rid) });
      else if (!tid && method === 'POST') {
        const b = await body();
        json(res, 200, { ok: true, tid: await t.open(rid, b.text, b.about) });
      } else if (tid && !act && method === 'GET') json(res, 200, { ok: true, ...t.get(rid, tid) });
      else if (tid && method === 'POST') {
        const b = await body();
        if (!act) await t.say(rid, tid, b.text);
        else if (act === 'permission') t.permission(rid, tid, b.option);
        else if (act === 'apply') await t.apply(rid, tid, b.action);
        else await t.stop(rid, tid);
        json(res, 200, { ok: true });
      } else json(res, 404, { ok: false, error: 'Not found.' });
      return true;
    }
    const m = rest.match(/^\/([^/]+)(?:\/(file|lines|answer|stop|resume|abandon|message|restart|delete|review))?$/);
    if (!m) {
      json(res, 404, { ok: false, error: 'Not found.' });
      return true;
    }
    const rid = decodeURIComponent(m[1]!);
    const action = m[2];
    if (!action && method === 'GET') {
      json(res, 200, { ok: true, ...(await runs.view(rid)) });
      return true;
    }
    if (action === 'file' && method === 'GET') {
      const path = new URL(req.url ?? '', 'http://x').searchParams.get('path');
      const text = runs.file(rid, path);
      if (typeof text !== 'string') {
        json(res, 200, text); // a folder: {ok, dir: true, files}
        return true;
      }
      res.statusCode = 200;
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      res.end(text);
      return true;
    }
    if (action === 'lines' && method === 'GET') {
      const q = new URL(req.url ?? '', 'http://x').searchParams;
      json(res, 200, { ok: true, ...runs.earlier(rid, q.get('lane') ?? '', Number(q.get('have')) || 0) });
      return true;
    }
    if (action === 'review' && method === 'GET') {
      json(res, 200, { ok: true, review: await runs.review(rid) });
      return true;
    }
    if (action === 'delete' && method === 'GET') {
      json(res, 200, { ok: true, plan: runs.planDelete(rid) });
      return true;
    }
    if (action === 'delete' && method === 'POST') {
      const b = await body();
      json(res, 200, { ok: true, ...(await runs.remove(rid, { branches: b.branches })) });
      return true;
    }
    if (action === 'restart' && method === 'POST') {
      await body();
      json(res, 200, { ok: true, rid: await runs.restart(rid) });
      return true;
    }
    if (method === 'POST' && action) {
      const b = await body();
      if (action === 'message') {
        json(res, 200, { ok: true, sent: await runs.message(rid, b.text, b.now, b.lane) });
        return true;
      }
      if (action === 'answer') await runs.answer(rid, String(b.item ?? ''), String(b.answer ?? ''), typeof b.comment === 'string' ? b.comment : undefined);
      else if (action === 'stop') await runs.stop(rid);
      else if (action === 'resume') await runs.resume(rid);
      else if (action === 'abandon') await runs.abandon(rid, b.reason);
      json(res, 200, { ok: true });
      return true;
    }
    json(res, 404, { ok: false, error: 'Not found.' });
    return true;
  } catch (e) {
    if (e instanceof TalkError) json(res, e.status, { ok: false, error: e.message });
    else if (e instanceof RunError) {
      const plan = (e as RunError & { plan?: unknown }).plan;
      json(res, e.status, { ok: false, error: e.message, ...(e.output ? { output: e.output } : {}), ...(plan ? { plan } : {}) });
    }
    else if (e instanceof SyntaxError) json(res, 400, { ok: false, error: `Bad request: ${e.message}` });
    else json(res, 500, { ok: false, error: (e as Error).message });
    return true;
  }
}
