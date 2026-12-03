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
 * never answer the network.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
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
  /** Agent settings; default the repository's .flowbench/config.json. */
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
  const who = () => {
    const c = config.load();
    const model = c.models[c.agent];
    return { agent: agentOf(c.agent)!, ...(model ? { model } : {}) };
  };
  const ask = opts.ask ?? agentAsk(who);

  return async (req: IncomingMessage, res: ServerResponse, next: Next): Promise<void> => {
    const url = (req.url ?? '').split('?')[0]!;
    if (!url.startsWith(BASE)) return next();
    if (!isLocal(req)) return json(res, 403, { ok: false, error: 'The agent panel only answers this machine.' });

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
