/** The settings page's calls to the local server: which agents exist here, the choice, a test. */
import { BASE } from './client';

export type AgentId = 'claude' | 'codex' | 'gemini';

export interface AgentStatus {
  id: AgentId;
  name: string;
  vendor: string;
  subscription: string;
  installed: boolean;
  install: string;
  login: string;
  /** API-key variables set in the server's environment (names only). */
  apiKeys: string[];
}

export interface PanelConfig {
  agent: AgentId;
  models: Partial<Record<AgentId, string>>;
}

export interface ModelChoice {
  value: string;
  name: string;
  description?: string;
}

export type TestResult =
  | { ok: true; version?: string; models: { id: string; current: string; options: ModelChoice[] } | null; authMethods: string[] }
  | { ok: false; error: string };

async function call<T>(path: string, init?: RequestInit, fetchFn: typeof fetch = fetch): Promise<T> {
  const r = await fetchFn(`${BASE}${path}`, init);
  const j = (await r.json()) as T & { ok?: boolean; error?: string };
  if (!r.ok) throw new Error(j.error ?? `The local server answered ${r.status}.`);
  return j;
}
const put = (body: unknown): RequestInit => ({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const loadAgents = (f?: typeof fetch) => call<{ agents: AgentStatus[]; config: PanelConfig }>('/agents', undefined, f);
export const saveConfig = (c: PanelConfig, f?: typeof fetch) => call<{ config: PanelConfig }>('/config', put(c), f).then((r) => r.config);
export const testAgent = (agent: AgentId, f?: typeof fetch) => call<TestResult>('/agents/test', post({ agent }), f);

const MODELS_KEY = 'flowbench.agent-models';
/** Model lists from earlier tests, so the picker is filled without starting the agent again. */
export function cachedModels(): Partial<Record<AgentId, ModelChoice[]>> {
  try {
    return JSON.parse(localStorage.getItem(MODELS_KEY) ?? '{}') as Partial<Record<AgentId, ModelChoice[]>>;
  } catch {
    return {};
  }
}
export function cacheModels(agent: AgentId, models: ModelChoice[]): void {
  try {
    localStorage.setItem(MODELS_KEY, JSON.stringify({ ...cachedModels(), [agent]: models }));
  } catch {
    /* a convenience */
  }
}
