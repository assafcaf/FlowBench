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
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n');
      renameSync(tmp, file);
      return cfg;
    },
  };
}

export type ConfigStore = ReturnType<typeof configStore>;
