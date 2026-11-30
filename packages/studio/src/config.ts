/**
 * The panel's agent settings: which agent, and which model per agent. Saved on this machine in
 * `<repo>/.flowbench/config.json` (gitignored). Holds no keys or tokens, ever.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AGENTS, type AgentId } from './agents.js';

export interface PanelConfig {
  agent: AgentId;
  /** Model value per agent, from the agent's own list; absent = the agent's default. */
  models: Partial<Record<AgentId, string>>;
}

export const DEFAULT_CONFIG: PanelConfig = { agent: 'claude', models: {} };

/** Recent repos per project, newest first (design-2 §1.4). */
export const MAX_RECENT = 5;

/** The file's other keys (today `runs` and `assistant`), which `save` keeps. */
function readRaw(file: string): Record<string, unknown> {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeRaw(file: string, v: Record<string, unknown>): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(v, null, 2) + '\n');
  renameSync(tmp, file);
}

const recentOf = (raw: Record<string, unknown>): Record<string, string[]> => {
  const r = (raw.runs as { recent?: unknown } | undefined)?.recent;
  if (!r || typeof r !== 'object' || Array.isArray(r)) return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(r)) if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT);
  return out;
};

const runsOf = (raw: Record<string, unknown>): Record<string, unknown> =>
  raw.runs && typeof raw.runs === 'object' && !Array.isArray(raw.runs) ? (raw.runs as Record<string, unknown>) : {};
const reposOf = (raw: Record<string, unknown>): string[] => {
  const r = runsOf(raw).repos;
  return Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string' && !!x) : [];
};
const assistantOf = (raw: Record<string, unknown>): Record<string, unknown> =>
  raw.assistant && typeof raw.assistant === 'object' && !Array.isArray(raw.assistant) ? (raw.assistant as Record<string, unknown>) : {};
const readDirsOf = (raw: Record<string, unknown>): string[] => {
  const d = assistantOf(raw).readDirs;
  return Array.isArray(d) ? d.filter((x): x is string => typeof x === 'string' && !!x) : [];
};

export function configStore(root: string, env: NodeJS.ProcessEnv = process.env) {
  const file = join(root, '.flowbench', 'config.json');
  const fallback = (): PanelConfig => ({
    ...DEFAULT_CONFIG,
    models: env.FLOWBENCH_CLAUDE_MODEL ? { claude: env.FLOWBENCH_CLAUDE_MODEL } : {},
  });
  return {
    file,
    load(): PanelConfig {
      if (!existsSync(file)) return fallback();
      try {
        const v = JSON.parse(readFileSync(file, 'utf8')) as Partial<PanelConfig>;
        const agent = AGENTS.some((a) => a.id === v.agent) ? (v.agent as AgentId) : DEFAULT_CONFIG.agent;
        const models: PanelConfig['models'] = {};
        for (const a of AGENTS) {
          const m = v.models?.[a.id];
          if (typeof m === 'string' && m) models[a.id] = m;
        }
        return { agent, models: { ...fallback().models, ...models } };
      } catch {
        return fallback();
      }
    },
    save(v: unknown): PanelConfig {
      const x = (v ?? {}) as Partial<PanelConfig>;
      if (!AGENTS.some((a) => a.id === x.agent)) throw new Error(`Unknown agent "${String(x.agent)}". Pick one of ${AGENTS.map((a) => a.id).join(', ')}.`);
      const models: PanelConfig['models'] = {};
      for (const a of AGENTS) {
        const m = x.models?.[a.id];
        if (typeof m === 'string' && /^[\w.:/@[\]-]{1,120}$/.test(m)) models[a.id] = m;
      }
      const cfg: PanelConfig = { agent: x.agent as AgentId, models };
      const raw = readRaw(file);
      writeRaw(file, { ...cfg, ...(raw.runs !== undefined ? { runs: raw.runs } : {}), ...(raw.assistant !== undefined ? { assistant: raw.assistant } : {}) });
      return cfg;
    },
    /** Folders the person told the Assistant it may always read (`assistant.readDirs`). */
    readDirs(): string[] {
      return readDirsOf(readRaw(file));
    },
    /** Adds a folder to `assistant.readDirs` (once), keeping every other key. */
    allowRead(dir: string): void {
      const raw = readRaw(file);
      const dirs = readDirsOf(raw);
      if (!dirs.includes(dir)) writeRaw(file, { ...raw, assistant: { ...assistantOf(raw), readDirs: [...dirs, dir] } });
    },
    /** Removes a folder from `assistant.readDirs`. */
    forgetRead(dir: string): void {
      const raw = readRaw(file);
      writeRaw(file, { ...raw, assistant: { ...assistantOf(raw), readDirs: readDirsOf(raw).filter((d) => d !== dir) } });
    },
    /** `runs.recent[project]`, newest first. */
    recent(project: string): string[] {
      return recentOf(readRaw(file))[project] ?? [];
    },
    /** Puts `path` first in `runs.recent[project]` (at most MAX_RECENT), keeping every other key. */
    addRecent(project: string, path: string): void {
      const raw = readRaw(file);
      const recent = recentOf(raw);
      recent[project] = [path, ...(recent[project] ?? []).filter((p) => p !== path)].slice(0, MAX_RECENT);
      writeRaw(file, { ...raw, runs: { ...runsOf(raw), recent } });
    },
    /** Repos added in the Run dialog (`runs.repos`): runs may start there, like FLOWBENCH_READ_DIRS. */
    repos(): string[] {
      return reposOf(readRaw(file));
    },
    /** Adds a repo to `runs.repos` (once), keeping every other key. */
    addRepo(path: string): void {
      const raw = readRaw(file);
      const repos = reposOf(raw);
      if (!repos.includes(path)) writeRaw(file, { ...raw, runs: { ...runsOf(raw), repos: [...repos, path] } });
    },
    /** Takes a repo off `runs.repos`; its folder is left as it is. */
    removeRepo(path: string): void {
      const raw = readRaw(file);
      writeRaw(file, { ...raw, runs: { ...runsOf(raw), repos: reposOf(raw).filter((p) => p !== path) } });
    },
  };
}

export type ConfigStore = ReturnType<typeof configStore>;
