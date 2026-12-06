/** Permissions and plugin config every target starts from: the allow / ask / deny rules (Claude
 *  Code's settings.json shape), the Claude settings fragment and `.mcp.json`. */
import type { FileEntry, PermissionSet } from '@flowbench/schema';
import { LineWriter } from '../text/index.js';
import { HARNESS_DENY } from './fbsh.js';
import { entryOf, tag, writeJson } from './files.js';
import { O, type Model } from './model.js';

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

export function emitSettings(m: Model, p: Perms, servers: 'harness' | 'engine' = 'harness'): FileEntry {
  const list = (xs: Perms['allow']) => (xs.length ? xs.map((x) => tag(x.rule, x.o)) : undefined);
  const value = {
    permissions: { allow: list(p.allow), ask: list(p.ask), deny: list(p.deny) },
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
