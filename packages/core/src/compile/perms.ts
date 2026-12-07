/** Permissions and plugin config every target starts from: the allow / ask / deny rules (Claude
 *  Code's settings.json shape), the Claude settings fragment and `.mcp.json`. */
import type { FileEntry, PermissionSet } from '@flowbench/schema';
import { LineWriter } from '../text/index.js';
import { HARNESS_DENY } from './fbsh.js';
import { entryOf, tag, writeJson } from './files.js';
import { O, type Model } from './model.js';
import { scriptFile } from './paths.js';
import { HOOK_RUNNER, HOOK_RUNNER_PATH } from './hookrunner.js';

/* ──────────────── permissions ──────────────── */

export interface Perms {
  allow: Array<{ rule: string; o: ReturnType<typeof O.compiler> }>;
  ask: Array<{ rule: string; o: ReturnType<typeof O.compiler> }>;
  deny: Array<{ rule: string; o: ReturnType<typeof O.compiler> }>;
  worktree: boolean;
}

export function permissionsOf(m: Model): Perms {
  const p: Perms = { allow: [], ask: [], deny: [], worktree: false };
  const push = (list: Perms['allow'], rule: string, o: Perms['allow'][number]['o']) => {
    if (!list.some((x) => x.rule === rule)) list.push({ rule, o });
  };
  // The platform grants nothing (ADR-0042): the engine runs scripts, checks, commits and merges
  // itself, so no agent needs fb.sh or git for the platform's sake. Its one rule of its own keeps
  // agents off the harness files the engine runs, which no workflow asks an agent to edit.
  for (const r of HARNESS_DENY) push(p.deny, r, O.compiler('permissions'));
  for (const a of m.usedAgents) {
    const ps: PermissionSet = a.permissions ?? {};
    for (const r of ps.allow ?? []) push(p.allow, m.sub(r), O.ent('agent', a.name, 'permissions'));
    for (const r of ps.ask ?? []) push(p.ask, m.sub(r), O.ent('agent', a.name, 'permissions'));
    for (const r of ps.deny ?? []) push(p.deny, m.sub(r), O.ent('agent', a.name, 'permissions'));
    if (a.workspace === 'worktree') p.worktree = true;
  }
  return p;
}

/* ──────────────── hooks ──────────────── */

const RUNNER = `node "$CLAUDE_PROJECT_DIR/${HOOK_RUNNER_PATH}"`;

/** The SessionStart hook that records which agent the session runs as (`claude-hook.mjs session`):
 *  a subagent's hook input names the subagent, never the agent that started it, but it carries the
 *  same session id (proven by tests/docker/harnesses.ts), so this record is how an agent's hooks
 *  cover the subagents it starts. */
export const SESSION_RECORDER = `${RUNNER} session`;

/** One agent's hook as a settings.json command: `claude-hook.mjs` runs the script for that agent's
 *  calls and for the calls of every subagent it starts, and lets every other call through.
 *
 *  Why settings.json and not the agent's frontmatter (QA P15-5, proven by tests/docker/harnesses.ts):
 *  Claude Code runs frontmatter hooks of a project agent only after a person accepts the folder's
 *  workspace trust dialog, which no engine run can do, so they never ran. Hooks in the project's
 *  settings.json always run, in every session and subagent of the folder; the runner parses each
 *  input (compile/hookrunner.ts) and decides whose call it is. Names are slugs and script paths are
 *  the compiler's own, so the single quotes need no escaping. */
export function hookCommand(agent: string, runtime: string, script: string): string {
  // `|| exit 2`: a runner that cannot start (no node) blocks; any other exit but 2 would let the call through
  return `${RUNNER} run '${agent}' '${runtime}' '${script}' || exit 2`;
}

const RUN_RE = /^node "\$CLAUDE_PROJECT_DIR\/\.flowbench\/bin\/claude-hook\.mjs" run '([a-z0-9-]+)' '([^']+)' '([^']+)' \|\| exit 2$/;

/** The agent, runtime and script of a settings.json hook command `hookCommand` wrote; undefined for
 *  any other command (a hook of the repo's own, or the session recorder). */
export function hookOf(command: string): { agent: string; runtime: string; script: string } | undefined {
  const m = RUN_RE.exec(command);
  return m?.[1] !== undefined && m[2] !== undefined && m[3] !== undefined ? { agent: m[1], runtime: m[2], script: m[3] } : undefined;
}

/** The agent a settings.json hook command runs for (see `hookOf`). */
export const hookAgent = (command: string): string | undefined => hookOf(command)?.agent;

/** The hook runner every compiled Claude hook calls, when an agent has hooks. */
export function emitHookRunner(m: Model): FileEntry | undefined {
  if (!m.usedAgents.some((a) => (a.hooks ?? []).some((h) => m.scripts.has(h.script)))) return undefined;
  return entryOf(`payload/${HOOK_RUNNER_PATH.slice(1)}`, new LineWriter().add(HOOK_RUNNER, O.compiler('hooks')));
}

/** Every used agent's hooks, in settings.json's shape: event → [{matcher?, hooks: [command]}]. */
export function hooksOf(m: Model): Record<string, unknown[]> | undefined {
  const out: Record<string, unknown[]> = {};
  for (const a of m.usedAgents)
    for (const h of a.hooks ?? []) {
      const s = m.scripts.get(h.script);
      if (!s) continue;
      const entry = { ...(h.matcher ? { matcher: h.matcher } : {}), hooks: [{ type: 'command', command: hookCommand(m.agentName(a.name), s.runtime, scriptFile(s)) }] };
      (out[h.event] ??= []).push(tag(entry, O.ent('agent', a.name, 'hooks')));
    }
  if (!Object.keys(out).length) return undefined;
  (out['SessionStart'] ??= []).unshift(tag({ hooks: [{ type: 'command', command: SESSION_RECORDER }] }, O.compiler('hooks')));
  return out;
}

export function emitSettings(m: Model, p: Perms, servers: 'harness' | 'engine' = 'harness'): FileEntry {
  const list = (xs: Perms['allow']) => (xs.length ? xs.map((x) => tag(x.rule, x.o)) : undefined);
  const value = {
    permissions: { allow: list(p.allow), ask: list(p.ask), deny: list(p.deny) },
    hooks: hooksOf(m),
    worktree: p.worktree ? tag({ baseRef: 'head' }, O.compiler('worktree')) : undefined,
    // The harness's own servers are approved with it: no "use this .mcp.json server?" prompt.
    enabledMcpjsonServers: servers === 'harness' && m.usedPlugins.length ? m.usedPlugins.flatMap((x) => x.servers.map((s) => tag(s.name, O.ent('plugin', x.name, 'servers')))) : undefined,
  };
  return entryOf('payload/settings.json', writeJson(new LineWriter(), value, O.compiler('settings')));
}

/* ──────────────── plugins ──────────────── */

/** `.mcp.json` (json-merge): the used plugins' MCP servers in Claude Code's shape. Credentials
 *  stay `${NAME}` references, expanded by Claude Code from the environment it runs in. */
export function emitMcp(m: Model): FileEntry | undefined {
  if (!m.usedPlugins.length) return undefined;
  const servers: Record<string, unknown> = {};
  for (const p of m.usedPlugins)
    for (const s of p.servers) {
      if (servers[s.name]) continue;
      const v =
        s.transport === 'stdio'
          ? { type: 'stdio', command: s.command, args: s.args?.length ? s.args : undefined, env: s.env && Object.keys(s.env).length ? s.env : undefined }
          : { type: s.transport, url: s.url, headers: s.headers && Object.keys(s.headers).length ? s.headers : undefined };
      servers[s.name] = tag(v, O.ent('plugin', p.name, 'servers'));
    }
  return entryOf('payload/mcp.json', writeJson(new LineWriter(), { mcpServers: servers }, O.compiler('mcp')));
}
