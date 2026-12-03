/**
 * Find a workflow by describing a use case (docs/search.md), the server half:
 *
 *   POST /__flowbench/claude/find     body {query, candidates: Digest[]} → {picks, none?, costUsd?}
 *        the agent's rerank: one tool-less turn of the configured agent over the candidates only
 *
 * The ranking itself is @flowbench/core's (search/); the agent only reorders and explains what
 * the words already found, and parseRerank drops any pick that is not a candidate.
 */
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseRerank, rerankPrompt, RERANK_MAX, type Digest, type RerankResult } from '@flowbench/core';
import { runAcpTurn } from './acp.js';
import type { AgentSpec } from './agents.js';
import { crossSite } from './runs/routes.js';
import { RunError } from './runs/common.js';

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

/** Handles `${base}/find`; returns false for any other path. Every project's workflows are the Registry's catalog now (MCP reads it through the Gateway). */
export async function findRoute(base: string, url: string, req: IncomingMessage, res: ServerResponse, body: () => Promise<string>, o: { ask: Ask; agentName: () => string }): Promise<boolean> {
  if (url !== `${base}/find`) return false;
  try {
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
