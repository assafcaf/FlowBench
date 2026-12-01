/**
 * The coding agents the panel can run, each through the Agent Client Protocol (ACP) over stdio.
 * This is the only file that knows agent-specific things: how to start each one, how it signs
 * in, how to install it, and (for Claude) extra session options. Everything else speaks ACP.
 *
 * Versions checked 2026-11-29 on Windows x64 + Node 22:
 *   claude  @agentclientprotocol/claude-agent-acp 0.113.0 (a dependency of this package)
 *   codex   @zed-industries/codex-acp 0.16.0 (ships a win32-x64 binary; install globally)
 *   gemini  @google/gemini-cli 0.71.1, flag --acp (install globally)
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

export type AgentId = 'claude' | 'codex' | 'gemini';

export interface AgentLaunch {
  command: string;
  args: string[];
  /** Start through the shell (Windows .cmd shims on PATH). */
  shell?: boolean;
}

export interface AgentSpec {
  id: AgentId;
  name: string;
  /** Who provides it and which subscription signs it in. */
  vendor: string;
  subscription: string;
  /** Run in a terminal to sign in with a subscription. */
  login: string;
  /** Environment variables that hold an API key instead (never stored by FlowBench). */
  apiKeyEnv: string[];
  install: string;
  /** How to start it, or null when it is not installed on this machine. */
  launch: () => AgentLaunch | null;
  /** Agent-specific `_meta` for session/new and session/resume (limits the agent's own tools). */
  sessionMeta?: (o: { readDirs: string[]; read?: boolean }) => Record<string, unknown>;
  /** `_meta` for a workflow run's orchestrator session (the harness's own settings, agents and
   *  skills apply). Only agents that can run a FlowBench orchestrator have it. */
  runMeta?: () => Record<string, unknown>;
  /** `_meta` for one agent step of a run the app's engine drives: the session runs as that agent
   *  of the dressed harness (its role, tools and model), with the harness's settings. */
  stepMeta?: (agent: string) => Record<string, unknown>;
  /** Environment for the agent processes of a run (its steps, a talk beside it): so they get only
   *  the tools the workflow gives them, never the person's own connectors or account servers. */
  runEnv?: Record<string, string>;
}

const require = createRequire(import.meta.url);
const win = process.platform === 'win32';

const found = new Map<string, { at: number; path: string | null }>();
/** Lookups are cached for a minute: the settings page asks for every agent on each load, and
 *  `where` can be slow on machines with a long PATH (Windows CI). */
export const PATH_CACHE_MS = 60_000;

/** The full path of a command on PATH, or null. */
export function onPath(cmd: string, now = Date.now()): string | null {
  const hit = found.get(cmd);
  if (hit && now - hit.at < PATH_CACHE_MS) return hit.path;
  const r = spawnSync(win ? 'where' : 'which', [cmd], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  const path = r.status === 0 ? (r.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? null) : null;
  found.set(cmd, { at: now, path });
  return path;
}

function claudeLaunch(): AgentLaunch | null {
  try {
    const pkg = require.resolve('@agentclientprotocol/claude-agent-acp/package.json');
    const entry = join(dirname(pkg), 'dist', 'index.js');
    return existsSync(entry) ? { command: process.execPath, args: [entry] } : null;
  } catch {
    return null;
  }
}

export const AGENTS: AgentSpec[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    vendor: 'Anthropic',
    subscription: 'Claude Pro or Max (claude.ai), or an Anthropic API key',
    login: 'claude   (then type /login)',
    apiKeyEnv: ['ANTHROPIC_API_KEY'],
    install: 'Included with FlowBench (npm install). Sign in once with the claude command.',
    launch: claudeLaunch,
    // Claude Code's own tools: none, or read-only ones when it may read (folders open, or the panel,
    // which asks before reading outside them). It loads none of the person's Claude Code settings,
    // hooks or plugins.
    sessionMeta: ({ readDirs, read }) => ({
      claudeCode: { options: { tools: read || readDirs.length ? ['Read', 'Glob', 'Grep'] : [], settingSources: [] } },
    }),
    // A run: the dressed folder's .claude/settings.json, agents and skills, with Claude Code's own
    // tools (claude-agent-acp forwards _meta.claudeCode.options to the SDK; `tools` absent = preset).
    runMeta: () => ({ claudeCode: { options: { settingSources: ['project'] } } }),
    // An agent step the engine starts: the main thread runs as that agent (`.claude/agents/<agent>.md`).
    stepMeta: (agent) => ({ claudeCode: { options: { settingSources: ['project'], agent } } }),
    // Claude Code also loads the MCP connectors of the signed-in claude.ai account (Atlassian,
    // Google Drive…): a run's agents must not reach those, only the servers the workflow binds.
    runEnv: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' },
  },
  {
    id: 'codex',
    name: 'Codex',
    vendor: 'OpenAI',
    subscription: 'ChatGPT Plus, Pro, Business or Enterprise, or an OpenAI API key',
    login: 'codex login',
    apiKeyEnv: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
    install: 'npm install -g @zed-industries/codex-acp@0.16.0 @openai/codex',
    launch: () => {
      const p = onPath('codex-acp');
      return p ? { command: 'codex-acp', args: [], shell: win } : null;
    },
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    vendor: 'Google',
    subscription: 'a Google account (Gemini Code Assist), or a Gemini API key',
    login: 'gemini   (then choose "Login with Google")',
    apiKeyEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    install: 'npm install -g @google/gemini-cli@0.71.1',
    launch: () => {
      const p = onPath('gemini');
      return p ? { command: 'gemini', args: ['--acp'], shell: win } : null;
    },
  },
];

export const agentOf = (id: string): AgentSpec | undefined => AGENTS.find((a) => a.id === id);

export interface AgentStatus {
  id: AgentId;
  name: string;
  vendor: string;
  subscription: string;
  installed: boolean;
  install: string;
  login: string;
  /** API-key variables found in the server's environment (names only). */
  apiKeys: string[];
}

export function agentStatus(env: NodeJS.ProcessEnv = process.env): AgentStatus[] {
  return AGENTS.map((a) => ({
    id: a.id,
    name: a.name,
    vendor: a.vendor,
    subscription: a.subscription,
    installed: a.launch() !== null,
    install: a.install,
    login: a.login,
    apiKeys: a.apiKeyEnv.filter((k) => !!env[k]),
  }));
}
