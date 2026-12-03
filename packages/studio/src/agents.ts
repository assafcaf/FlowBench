/**
 * The coding agents the panel can run, each through the Agent Client Protocol (ACP) over stdio.
 * This is the only file that knows agent-specific things: how to start each one, how it signs
 * in, how to install it, and (for Claude) extra session options. Everything else speaks ACP.
 *
 * Versions checked 2026-11-29 on Windows x64 + Node 22:
 *   claude  @agentclientprotocol/claude-agent-acp 0.113.0 (a dependency of this package)
 *   codex   @zed-industries/codex-acp 0.16.0 (ships a win32-x64 binary; install globally)
 *   gemini  @google/gemini-cli 0.71.1, flag --acp (install globally)
 *   pi      pi-acp 0.0.35 + @earendil-works/pi-coding-agent 1.7.0 (install globally; 2026-12-01)
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { piTools } from '@flowbench/core';
import type { AgentDef } from '@flowbench/schema';

export type AgentId = 'claude' | 'codex' | 'gemini' | 'pi';

/** One agent of a workflow, as a run step starts it. */
export interface StepAgent {
  /** Its name in the harness (`.claude/agents/<name>.md`, `.flowbench/agents/<name>.md`). */
  name: string;
  /** The folder it works in. */
  cwd: string;
  /** Its definition, for a harness with no agent files of its own (`roleFile`): the text of `.flowbench/agents/<name>.md` and where it is. */
  role?: { text: string; path: string };
  /** Its Library definition in the run's workflow (its tools, workspace). */
  def?: AgentDef;
}

/** How a run's agent step starts: the process (default `launch()`), session `_meta`, extra environment. */
export interface StepStart {
  launch?: AgentLaunch | null;
  meta?: Record<string, unknown>;
  env?: Record<string, string>;
}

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
  /** One agent step of a run the app's engine drives: the session runs as that agent of the
   *  dressed harness, its definition being the harness's own system prompt, never a message of
   *  ours. Agents without it cannot run workflows. */
  step?: (a: StepAgent) => StepStart;
  /** The harness has no agent files of its own: `step` gets the agent's definition (`role`) from the
   *  exec layer the compiler emits for it (`.flowbench/agents/`), so the workflow must target it. */
  roleFile?: boolean;
  /** The workflow's target id that emits this agent's harness files (core `TargetId`). */
  target?: string;
  /** It takes no MCP servers in a session, so a step that needs a tool cannot run on it. */
  noMcp?: boolean;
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

/**
 * FLOWBENCH_AGENT_ACP names another ACP agent process for Claude's slot, as JSON
 * `{"command": "...", "args": ["..."]}` (the new engine's FLOWBENCH_ENGINE_AGENT, same shape).
 * The UI end-to-end tests start the testkit's mock agent this way. A value that is not that shape
 * is refused loudly at the first launch, never ignored.
 */
export function agentOverride(raw: string | undefined): AgentLaunch | null {
  if (raw === undefined || raw === '') return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new Error('FLOWBENCH_AGENT_ACP is not JSON: it must be {"command": "...", "args": ["..."]}.');
  }
  const o = v as { command?: unknown; args?: unknown };
  if (!v || typeof v !== 'object' || typeof o.command !== 'string' || !o.command || (o.args !== undefined && (!Array.isArray(o.args) || o.args.some((a) => typeof a !== 'string'))))
    throw new Error('FLOWBENCH_AGENT_ACP must be {"command": "...", "args": ["..."]}.');
  return { command: o.command, args: (o.args as string[] | undefined) ?? [] };
}

function claudeLaunch(): AgentLaunch | null {
  const override = agentOverride(process.env.FLOWBENCH_AGENT_ACP);
  if (override) return override;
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
    step: (a) => ({ meta: { claudeCode: { options: { settingSources: ['project'], agent: a.name } } } }),
    target: 'claude',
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
    // A step: the agent's definition is Codex's own developer instructions (`-c developer_instructions`,
    // Codex config), its folder is trusted so the harness's `.codex/` rules and hooks load, and
    // FLOWBENCH_AGENT scopes those hooks to it. Started through node, never a shell, so the text
    // reaches Codex as one argument.
    step: (a) => {
      const entry = npmBin('codex-acp', '@zed-industries/codex-acp', 'bin/codex-acp.js');
      if (!entry) return { launch: null };
      const args = [entry, '-c', `developer_instructions=${tomlString(a.role?.text ?? '')}`];
      args.push('-c', `projects={ ${tomlString(a.cwd)} = { trust_level = "trusted" } }`);
      return { launch: { command: process.execPath, args }, env: { FLOWBENCH_AGENT: a.name } };
    },
    roleFile: true,
    target: 'codex',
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
  {
    id: 'pi',
    name: 'Pi',
    vendor: 'Earendil',
    subscription: 'the model providers you set up in Pi (an API key or a provider sign-in)',
    login: 'pi   (then type /login, or set a provider\'s API key)',
    apiKeyEnv: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY'],
    install: 'npm install -g pi-acp@0.0.35 @earendil-works/pi-coding-agent@1.7.0',
    launch: () => {
      const p = onPath('pi-acp');
      return p && onPath('pi') ? { command: 'pi-acp', args: [], shell: win } : null;
    },
    // A step: pi-acp starts `pi --mode rpc`; PI_ACP_PI_COMMAND points it at a launcher that adds the
    // agent's definition as Pi's own system prompt (`--append-system-prompt <file>`), its tools
    // (`--tools`) and trust in the folder (`-a`, so the harness's `.pi/` guard loads). FLOWBENCH_AGENT
    // scopes the guard's hooks to it.
    step: (a) => {
      const entry = npmBin('pi-acp', 'pi-acp', 'dist/index.js');
      const pi = winCmd(onPath('pi'));
      if (!entry || !pi) return { launch: null };
      const args = ['-a', ...(a.role ? ['--append-system-prompt', a.role.path] : []), ...(a.def && piTools(a.def) ? ['--tools', piTools(a.def)] : [])];
      return { launch: { command: process.execPath, args: [entry] }, env: { FLOWBENCH_AGENT: a.name, PI_ACP_PI_COMMAND: launcher(pi, args) } };
    },
    roleFile: true,
    target: 'pi',
    // Pi has no MCP: pi-acp takes the servers of session/new and gives them to nobody
    noMcp: true,
  },
];

/** On Windows, npm's `.cmd` shim beside an extensionless one (`where` can list the sh shim first). */
const winCmd = (p: string | null): string | null => (p && win && !/\.\w+$/.test(p) && existsSync(`${p}.cmd`) ? `${p}.cmd` : p);

/** A TOML basic string (JSON's escapes are TOML's). */
export const tomlString = (s: string): string => JSON.stringify(s);

/**
 * The JS entry of a globally installed npm command, so it starts through node with its arguments
 * as given (a Windows `.cmd` shim would go through cmd.exe, which breaks a multi-line argument):
 * the symlink's target (Unix), else `node_modules/<pkg>/<rel>` beside the shim (Windows npm).
 */
export function npmBin(cmd: string, pkg: string, rel: string): string | null {
  const p = onPath(cmd);
  if (!p) return null;
  try {
    const real = realpathSync(p);
    if (/\.[cm]?js$/.test(real)) return real;
  } catch {
    /* not there after all */
  }
  for (const c of [join(dirname(p), 'node_modules', pkg, rel), join(dirname(p), '..', 'lib', 'node_modules', pkg, rel)]) if (existsSync(c)) return c;
  return null;
}

/** A small script that starts `cmd` with `args` before the caller's own (content-addressed, in the temp folder). */
export function launcher(cmd: string, args: string[]): string {
  const q = (x: string) => (win ? `"${x.replace(/"/g, '""')}"` : `'${x.replace(/'/g, `'\\''`)}'`);
  const body = win ? `@echo off\r\n${[cmd, ...args].map(q).join(' ')} %*\r\n` : `#!/bin/sh\nexec ${[cmd, ...args].map(q).join(' ')} "$@"\n`;
  const dir = join(tmpdir(), 'flowbench-launch');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${createHash('sha256').update(body).digest('hex').slice(0, 16)}${win ? '.cmd' : '.sh'}`);
  if (!existsSync(file)) writeFileSync(file, body, { mode: 0o755 });
  return file;
}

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
  /** It can run a workflow's agent steps; without it, the Assistant only. */
  runs: boolean;
  /** Runs need the workflow to target it (its harness files): the target's id. */
  target?: string;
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
    runs: !!a.step,
    ...(a.target ? { target: a.target } : {}),
  }));
}
