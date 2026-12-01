/**
 * Find a workflow by describing a use case (docs/search.md), the server half:
 *
 *   GET  /__flowbench/claude/catalog  → {projects: [{id, name, version?, doc}], at}
 *        every project's workflows as the app last sent them, so MCP clients search the same ones
 *   PUT  /__flowbench/claude/catalog  body {projects, fresh?}  the app sends it when a project changes;
 *        a `fresh` list (a browser with empty storage: the untouched sample) never replaces one the server has (409)
 *   POST /__flowbench/claude/find     body {query, candidates: Digest[]} → {picks, none?, costUsd?}
 *        the agent's rerank: one tool-less turn of the configured agent over the candidates only
 *
 * The ranking itself is @flowbench/core's (search/); the agent only reorders and explains what
 * the words already found, and parseRerank drops any pick that is not a candidate.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseRerank, rerankPrompt, RERANK_MAX, type Digest, type RerankResult } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { runAcpTurn } from './acp.js';
import type { AgentSpec } from './agents.js';
import { crossSite } from './runs/routes.js';
import { RunError } from './runs/common.js';

export interface CatalogProject {
  id: string;
  name: string;
  /** The saved version this doc is (what Run runs); absent when the project has none yet. */
  version?: number;
  doc: WorkflowFile;
}
export interface Catalog {
  at: string | null;
  projects: CatalogProject[];
}

export interface CatalogStore {
  load: () => Catalog;
  save: (projects: CatalogProject[]) => Catalog;
}

const MAX_PROJECTS = 200;

/** The catalogue in `<root>/.flowbench/catalog.json` (written whole, atomically). */
export function catalogStore(root: string): CatalogStore {
  const file = join(root, '.flowbench', 'catalog.json');
  let cache: Catalog | undefined;
  return {
    load() {
      if (cache) return cache;
      try {
        const c = JSON.parse(readFileSync(file, 'utf8')) as Catalog;
        cache = Array.isArray(c.projects) ? c : { at: null, projects: [] };
      } catch {
        cache = { at: null, projects: [] };
      }
      return cache;
    },
    save(projects) {
      cache = { at: new Date().toISOString(), projects };
      try {
        mkdirSync(join(root, '.flowbench'), { recursive: true });
        writeFileSync(`${file}.tmp`, JSON.stringify(cache));
        renameSync(`${file}.tmp`, file);
      } catch {
        /* kept in memory; the app sends it again on the next change */
      }
      return cache;
    },
  };
}

/** A project as the app sends it: an id, a name and a workflow file with workflows. */
export function validProjects(v: unknown): v is CatalogProject[] {
  return (
    Array.isArray(v) &&
    v.length <= MAX_PROJECTS &&
    v.every((p) => {
      const x = p as Record<string, unknown>;
      const doc = x?.doc as Record<string, unknown> | undefined;
      return typeof x?.id === 'string' && typeof x.name === 'string' && (x.version === undefined || typeof x.version === 'number') && !!doc && Array.isArray(doc.workflows) && !!doc.library && !!doc.harness;
    })
  );
}

const validDigest = (d: unknown): d is Digest => {
  const x = d as Record<string, unknown>;
  return !!x && typeof x.key === 'string' && typeof x.name === 'string' && typeof x.description === 'string' && Array.isArray(x.steps) && Array.isArray(x.traits) && Array.isArray(x.inputs);
};

/** Runs the prompt through an agent with no tools and no files; resolves with its words. */
export type Ask = (prompt: string, signal: AbortSignal) => Promise<{ text: string; costUsd?: number }>;

export const FIND_INSTRUCTIONS = 'You rank workflows for a person who described a use case. You never use tools and never read files: everything you need is in the message. Answer with the JSON asked for, nothing else.';
export const FIND_TIMEOUT_MS = 120_000;

function emptyDir(): string {
  const d = join(tmpdir(), 'flowbench-find');
  mkdirSync(d, { recursive: true });
  return d;
}

/** The configured agent, one turn, every permission refused (it should ask for none). */
export function agentAsk(who: () => { agent: AgentSpec; model?: string }): Ask {
  return async (prompt, signal) => {
    const { agent, model } = who();
    let text = '';
    let cost: number | undefined;
    let error: string | undefined;
    await runAcpTurn({
      agent,
      ...(model ? { model } : {}),
      cwd: emptyDir(),
      readDirs: [],
      instructions: FIND_INSTRUCTIONS,
      prompt: [{ type: 'text', text: prompt }],
      permissions: 'ask',
      askPermission: async () => undefined,
      signal,
      emit: (e) => {
        if (e.type === 'text' && !('parent' in e && e.parent)) text += e.text;
        if (e.type === 'done') {
          if (!e.ok) error = e.error ?? 'The agent stopped.';
          if (typeof e.costUsd === 'number') cost = e.costUsd;
        }
      },
    });
    if (error) throw new Error(error);
    return { text, ...(cost !== undefined ? { costUsd: cost } : {}) };
  };
}

function json(res: ServerResponse, code: number, v: unknown): void {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(v));
}

/** Handles `${base}/catalog` and `${base}/find`; returns false for any other path. */
export async function findRoute(base: string, url: string, req: IncomingMessage, res: ServerResponse, body: () => Promise<string>, o: { catalog: CatalogStore; ask: Ask; agentName: () => string }): Promise<boolean> {
  if (url !== `${base}/catalog` && url !== `${base}/find`) return false;
  try {
    if (url === `${base}/catalog`) {
      if (req.method === 'GET') return json(res, 200, { ok: true, ...o.catalog.load() }), true;
      if (req.method !== 'PUT') return json(res, 405, { ok: false, error: 'GET or PUT.' }), true;
      crossSite(req);
      const b = JSON.parse((await body()) || '{}') as { projects?: unknown; fresh?: unknown };
      if (!validProjects(b.projects)) return json(res, 400, { ok: false, error: `Send {projects: [{id, name, version?, doc}]}, at most ${MAX_PROJECTS}.` }), true;
      // A browser with empty storage sends its sample (fresh): it never replaces a list someone made.
      const had = o.catalog.load();
      if (b.fresh === true && had.projects.length) return json(res, 409, { ok: false, kept: true, at: had.at, projects: had.projects.length, error: 'This browser has only the sample project; the server keeps the list it already has.' }), true;
      const c = o.catalog.save(b.projects);
      return json(res, 200, { ok: true, at: c.at, projects: c.projects.length }), true;
    }
    if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'POST.' }), true;
    crossSite(req);
    const b = JSON.parse((await body()) || '{}') as { query?: unknown; candidates?: unknown };
    const query = typeof b.query === 'string' ? b.query.trim() : '';
    const cands = Array.isArray(b.candidates) ? b.candidates.filter(validDigest).slice(0, RERANK_MAX) : [];
    if (!query || query.length > 2000) return json(res, 400, { ok: false, error: 'Describe the use case (up to 2000 characters).' }), true;
    if (!cands.length) return json(res, 400, { ok: false, error: 'Send the candidate workflows.' }), true;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), FIND_TIMEOUT_MS);
    res.on('close', () => !res.writableEnded && stop.abort());
    try {
      const { text, costUsd } = await o.ask(rerankPrompt(query, cands), stop.signal);
      const r: RerankResult = parseRerank(text, cands.map((c) => c.key));
      return json(res, 200, { ok: true, ...r, agent: o.agentName(), ...(costUsd !== undefined ? { costUsd } : {}) }), true;
    } catch (e) {
      return json(res, 502, { ok: false, error: stop.signal.aborted ? 'The agent took too long.' : (e as Error).message }), true;
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    const code = e instanceof RunError ? e.status : e instanceof SyntaxError ? 400 : 500;
    return json(res, code, { ok: false, error: (e as Error).message }), true;
  }
}
