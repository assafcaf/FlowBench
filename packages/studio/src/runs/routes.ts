/**
 * The `/runs…` endpoints under BASE (design §3.4): the repositories a run may start in, and the Run
 * dialog's launch (plan, then dress, commit, preflight and start through the engine service). Runs
 * themselves are read and steered through the Gateway (docs/cutover-spec.md). Local-only like the
 * rest of the studio server (http.ts checks before it gets here); errors are `{ok:false, error}` in
 * plain words.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Launcher } from './launch.js';
import type { Repos } from './repos.js';
import type { RootRepos } from './root-repos.js';
import { RunError } from './common.js';
import type { RunManager } from './manager.js';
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
  /** ADR-0033: passed on by the Gateway. Adding a new folder stays with this machine's own page: the
   *  folder picker opens here, and only someone at this machine can answer it. */
  o: { remote?: boolean; addHow?: string; root?: RootRepos } = {},
): Promise<boolean> {
  if (url !== `${base}/runs` && !url.startsWith(`${base}/runs/`)) return false;
  const rest = url.slice(`${base}/runs`.length); // "/folders…", "/stream", "/launch…"
  const method = req.method ?? 'GET';
  const body = async (): Promise<Record<string, unknown>> => {
    const t = await readBody();
    if (!t.trim()) return {};
    const v = JSON.parse(t) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new RunError(400, 'Send a JSON object.');
    return v as Record<string, unknown>;
  };
  const query = new URL(req.url ?? '', 'http://x').searchParams;
  const project = query.get('project') || undefined;
  try {
    if (method === 'POST') crossSite(req);
    // the Run dialog's launch progress (dress, commit, preflight, start)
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
      const place = o.remote ? undefined : repos?.suggestedPlace(project);
      // how a repo is added where this page cannot add one: this server's own words (its configuration says where repositories come from)
      // ADR-0044: with a repositories folder, the page adds repositories there from anywhere the Gateway lets it
      const into = o.root ? { into: o.root.shown, clones: o.root.clones() } : {};
      const root = o.root;
      // FLOW-76: `git=later` lists the rows with no git asked (the page asks each row's in /folders/state); without it, the full rows, as older pages read them
      const listed = query.get('git') === 'later' ? runs.rows(project) : await runs.folders(project);
      const folders = listed.map((f) => (root && root.shownPath(f.path) !== f.path ? { ...f, shown: root.shownPath(f.path) } : f));
      json(res, 200, { ok: true, folders, ...(repos && !o.remote ? { canAdd: true } : {}), ...(place ? { place } : {}), ...into, ...(o.addHow !== undefined && !o.root ? { addHow: o.addHow } : {}) });
      return true;
    }
    // FLOW-76: one listed folder's git state, so no row of the list waits for another
    if (rest === '/folders/state' && method === 'GET') {
      const folder = query.get('folder') ?? '';
      const st = await runs.state(folder);
      if (st === undefined) throw new RunError(404, `${folder || 'That folder'} is not one of the folders a run may use.`);
      json(res, 200, { ok: true, ...st });
      return true;
    }
    if (o.root && rest === '/folders/create' && method === 'POST') {
      json(res, 200, o.root.create(await body()));
      return true;
    }
    if (o.root && rest === '/folders/clone' && method === 'POST') {
      json(res, 200, o.root.clone(await body()));
      return true;
    }
    if (o.root && rest === '/folders/clone/dismiss' && method === 'POST') {
      json(res, 200, o.root.dismiss(await body()));
      return true;
    }
    // whether this machine's page may add a repo, and where a new one goes (the list itself may come through the Gateway)
    if (rest === '/folders/adding' && method === 'GET' && !o.remote) {
      const place = repos?.suggestedPlace(project);
      json(res, 200, { ok: true, ...(repos ? { canAdd: true } : {}), ...(place ? { place } : {}) });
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
    if (launcher && rest === '/launch/plan' && method === 'POST') {
      json(res, 200, { ok: true, plan: await launcher.plan(await body()) });
      return true;
    }
    if (launcher && rest === '/install' && method === 'POST') {
      json(res, 200, { ok: true, install: await launcher.install(await body()) });
      return true;
    }
    if (launcher && rest === '/launch' && method === 'POST') {
      json(res, 200, await launcher.launch(await body()));
      return true;
    }
    json(res, 404, { ok: false, error: 'Not found.' });
    return true;
  } catch (e) {
    if (e instanceof RunError) {
      const plan = (e as RunError & { plan?: unknown }).plan;
      json(res, e.status, { ok: false, error: e.message, ...(e.output ? { output: e.output } : {}), ...(plan ? { plan } : {}) });
    }
    else if (e instanceof SyntaxError) json(res, 400, { ok: false, error: `Bad request: ${e.message}` });
    else json(res, 500, { ok: false, error: (e as Error).message });
    return true;
  }
}
