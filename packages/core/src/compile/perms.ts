/** Permissions and plugin config every target starts from: the allow / ask / deny rules (Claude
 *  Code's settings.json shape), the Claude settings fragment and `.mcp.json`. */
import type { FileEntry, PermissionSet } from '@flowbench/schema';
import { LineWriter } from '../text/index.js';
import { BRANCH_ALLOW, FB_ALLOW, HARNESS_DENY, MERGE_ALLOW } from './fbsh.js';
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
  // Scripts run only through `fb.sh check|script <name>` (manifest names), so the fb.sh rule
  // covers them; no rule lets an agent run a script file, or anything else, directly.
  push(p.allow, FB_ALLOW, O.compiler('permissions'));
  for (const r of HARNESS_DENY) push(p.deny, r, O.compiler('permissions'));
  if (m.usedAgents.some((a) => a.workspace === 'worktree')) {
    push(p.allow, BRANCH_ALLOW, O.compiler('worktree'));
    push(p.allow, MERGE_ALLOW, O.compiler('worktree'));
  }
  for (const a of m.usedAgents) {
    const ps: PermissionSet = a.permissions ?? {};
    for (const r of ps.allow ?? []) push(p.allow, m.sub(r), O.ent('agent', a.name, 'permissions'));
    for (const r of ps.ask ?? []) push(p.ask, m.sub(r), O.ent('agent', a.name, 'permissions'));
    for (const r of ps.deny ?? []) push(p.deny, m.sub(r), O.ent('agent', a.name, 'permissions'));
    if (a.workspace === 'worktree') p.worktree = true;
  }
  return p;
}

export function emitSettings(m: Model, p: Perms): FileEntry {
  const list = (xs: Perms['allow']) => (xs.length ? xs.map((x) => tag(x.rule, x.o)) : undefined);
  const value = {
    permissions: { allow: list(p.allow), ask: list(p.ask), deny: list(p.deny) },
    worktree: p.worktree ? tag({ baseRef: 'head' }, O.compiler('worktree')) : undefined,
    // The harness's own servers are approved with it: no "use this .mcp.json server?" prompt.
    enabledMcpjsonServers: m.usedPlugins.length ? m.usedPlugins.flatMap((x) => x.servers.map((s) => tag(s.name, O.ent('plugin', x.name, 'servers')))) : undefined,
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
