/**
 * The HTTP side of the agent panel, as a connect-style middleware (Vite's dev server, or any
 * node http server):
 *
 *   GET  /__flowbench/claude/status   → {ok, version, readDirs, agent, model}
 *   GET  /__flowbench/claude/agents   → {agents: AgentStatus[], config}
 *   GET  /__flowbench/claude/config   → PanelConfig;  PUT body PanelConfig → saved
 *   POST /__flowbench/claude/agents/test  body {agent}  → start it, open a session, list models
 *   GET/POST /__flowbench/claude/runs…  repositories and the Run dialog's launch (runs/routes.ts)
 *   POST     /__flowbench/claude/find     the agent's rerank of a workflow search (find.ts)
 *
 * The editor's Assistant is the Assistant service, through the Gateway (docs/assistant-spec.md):
 * its turns, questions, saved conversations and read grants are no longer served here. Only
 * requests from this machine are served: the server spends the person's agent usage, so it must
 * never answer the network. The one exception is the Run dialog's routes passed on by the Gateway
 * (ADR-0033): a request that carries a launch grant signed with this server's launch key, made for
 * exactly that request, for the person this server acts as. That is how the Run dialog works where
 * the page and this server are not on one machine's loopback (containers, a server).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { LAUNCH_GRANT_HEADER, LAUNCH_ROUTES } from '@flowbench/contracts';
import { checkLaunchGrant } from '@flowbench/service-node';
import { probeAgent } from './acp.js';
import { agentOf, agentStatus } from './agents.js';
import { configStore, type ConfigStore } from './config.js';
import { readDirsFrom } from './paths.js';
import { createLauncher, type EngineReader, type EngineStart, type Launcher } from './runs/launch.js';
import { createRunManager, type RunManager } from './runs/manager.js';
import { createRepos, type Repos } from './runs/repos.js';
import { runsRoute } from './runs/routes.js';
import { agentAsk, findRoute, type Ask } from './find.js';

export const BASE = '/__flowbench/claude';
export const STUDIO_VERSION = '0.2.0';
const MAX_BODY = 64 * 1024 * 1024;
const REPO_DIR = fileURLToPath(new URL('../../../', import.meta.url));

type Next = (err?: unknown) => void;

export interface HandlerOptions {
  /** Folders runs start in, which the Assistant reads without asking; default FLOWBENCH_READ_DIRS.
   *  The Assistant asks before reading anywhere else (folders always allowed live in the config). */
  readDirs?: string[];
  /** Agent settings; default `.flowbench/config.json` under FLOWBENCH_STUDIO_DIR, else the repository. */
  config?: ConfigStore;
  /** For tests: replaces probeAgent. */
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
  /** For tests: replaces the agent turn of a search rerank. */
  ask?: Ask;
  /** ADR-0033: take the Run dialog's routes from the Gateway, with a launch grant. Unset: only this machine is served. */
  grants?: LaunchGrants;
}

/** What checking a launch grant needs: the key shared with the Gateway, and who this server acts as. */
export interface LaunchGrants {
  /** The launch key (read from its file on use). */
  key: () => Promise<string>;
  /** The person this server starts runs as (its own session's). */
  person: () => Promise<string>;
  now?: () => number;
}

/** The routes the Gateway may pass on, under `${BASE}/runs` (gateway/1.2 `LAUNCH_ROUTES`). */
const passed = (method: string, route: string): boolean => (method === 'GET' || method === 'POST') && LAUNCH_ROUTES[method].includes(route);

/**
 * ADR-0033: undefined when the request may be served as the Gateway's; else why not. The grant
 * must be signed with the launch key, made for this method and path, still alive, and name the
 * person this server acts as.
 */
async function grantProblem(req: IncomingMessage, grants: LaunchGrants | undefined): Promise<string | undefined> {
  const grant = req.headers[LAUNCH_GRANT_HEADER];
  if (typeof grant !== 'string' || grants === undefined) return 'The agent panel only answers this machine.';
  const method = req.method ?? 'GET';
  const path = (req.url ?? '').slice(BASE.length);
  const route = path.split('?')[0]!;
  if (!route.startsWith('/runs/') || !passed(method, route.slice('/runs'.length))) return 'A launch grant reaches only the Run dialog.';
  const c = checkLaunchGrant(await grants.key(), grant, { method, path }, (grants.now ?? Date.now)());
  if (!c.ok) return c.why;
  const me = await grants.person();
  if (c.person !== me) return `This server prepares runs for ${me} only.`;
  return undefined;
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

export function claudeMiddleware(opts: HandlerOptions = {}) {
  const probe = opts.probe ?? probeAgent;
  const readDirs = opts.readDirs ?? readDirsFrom(process.env.FLOWBENCH_READ_DIRS);
  // FLOWBENCH_STUDIO_DIR: where the settings live when the checkout is not writable (a container keeps them on its data volume)
  const config = opts.config ?? configStore(process.env.FLOWBENCH_STUDIO_DIR ?? REPO_DIR);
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
  const who = () => {
    const c = config.load();
    const model = c.models[c.agent];
    return { agent: agentOf(c.agent)!, ...(model ? { model } : {}) };
  };
  const ask = opts.ask ?? agentAsk(who);

  return async (req: IncomingMessage, res: ServerResponse, next: Next): Promise<void> => {
    const url = (req.url ?? '').split('?')[0]!;
    if (!url.startsWith(BASE)) return next();
    const local = isLocal(req);
    // whether the page may add a repo here: off this machine it may not, and saying so reveals nothing
    if (!local && url === `${BASE}/runs/folders/adding` && req.method === 'GET') return json(res, 200, { ok: true });
    if (!local) {
      let problem: string | undefined;
      try {
        problem = await grantProblem(req, opts.grants);
      } catch (e) {
        return json(res, 503, { ok: false, error: `The launch grant could not be checked: ${(e as Error).message}` });
      }
      if (problem !== undefined) return json(res, 403, { ok: false, error: problem });
      // only the Run dialog's routes get here (grantProblem)
      await runsRoute(runs, BASE, url, req, res, () => readBody(req), launcher, repos, { remote: true });
      return;
    }

    if (url === `${BASE}/status` && req.method === 'GET') {
      const c = config.load();
      return json(res, 200, { ok: true, version: STUDIO_VERSION, readDirs, agent: c.agent, agentName: agentOf(c.agent)?.name, model: c.models[c.agent] ?? null });
    }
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
    if (await runsRoute(runs, BASE, url, req, res, () => readBody(req), launcher, repos)) return;
    if (await findRoute(BASE, url, req, res, () => readBody(req), { ask, agentName: () => who().agent.name })) return;
    return json(res, 404, { ok: false, error: 'Not found.' });
  };
}
