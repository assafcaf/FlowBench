/** The settings page's calls to the local server: which agents exist here, the choice, a test. */
import { KEYS, readJson, writeJson } from '../storage';
import { BASE, call as serverCall, send } from '../server/http';

export type AgentId = 'claude' | 'codex' | 'gemini' | 'pi';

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
  /** It can run a workflow's agent steps (else the Assistant only). */
  runs?: boolean;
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

/** A test answers `ok: false` as data, so only the HTTP status says the call failed. */
const call = <T>(path: string, init?: RequestInit, fetchFn: typeof fetch = fetch): Promise<T> =>
  serverCall<T>(`${BASE}${path}`, init, fetchFn, { ok: 'ignore', failed: (status) => `The local server answered ${status}.` });
const put = (body: unknown): RequestInit => send('PUT', body);
const post = (body: unknown): RequestInit => send('POST', body);

export const loadAgents = (f?: typeof fetch) => call<{ agents: AgentStatus[]; config: PanelConfig }>('/agents', undefined, f);
export const saveConfig = (c: PanelConfig, f?: typeof fetch) => call<{ config: PanelConfig }>('/config', put(c), f).then((r) => r.config);
export const testAgent = (agent: AgentId, f?: typeof fetch) => call<TestResult>('/agents/test', post({ agent }), f);

/** Model lists from earlier tests, so the picker is filled without starting the agent again. */
export const cachedModels = (): Partial<Record<AgentId, ModelChoice[]>> => readJson<Partial<Record<AgentId, ModelChoice[]>>>(KEYS.agentModels, {});
export const cacheModels = (agent: AgentId, models: ModelChoice[]): void => writeJson(KEYS.agentModels, { ...cachedModels(), [agent]: models });
