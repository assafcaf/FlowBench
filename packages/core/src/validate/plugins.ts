/**
 * Plugins: F22 (a server can be reached), F23 (no credential in the file), T8 (targets that
 * do not carry plugins yet). A plugin says how to reach a system (Jira, GitHub…), never with
 * what key: credentials are named as `${NAME}` and set where the coding agent runs, or the
 * server signs the user in itself (OAuth, `/mcp` in Claude Code). Patterns: n8n credentials
 * (kept apart from workflows), GitHub Actions `${{ secrets.X }}`, Claude Code `.mcp.json` env
 * expansion.
 */
import type { McpServerDef, PluginDef } from '@flowbench/schema';
import { resolveTargets } from '../compile/targets/config.js';
import type { Ctx } from './context.js';

/** A `${NAME}` or `${NAME:-default}` reference, as Claude Code expands it in `.mcp.json`. */
const REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
/** Header or env names that carry a credential. */
const SECRET_KEY = /token|secret|passw|api[_-]?key|apikey|auth|credential|private[_-]?key|cookie|session/i;
/** What may stand beside a reference in a credential value ("Bearer ${X}"). */
const SCHEME = /^\s*(bearer|basic|token)?\s*$/i;
/** Shapes of real credentials, wherever they appear. */
const TOKEN_SHAPES: RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bglpat-[A-Za-z0-9_-]{16,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bATATT[A-Za-z0-9_=-]{20,}/,
  /\blin_api_[A-Za-z0-9]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /:\/\/[^/\s:@]+:[^/\s@]+@/, // user:password@host
  /[?&](token|api_?key|key|secret|password|access_token)=(?!\$\{)[^&\s]+/i,
];

/** Environment variables a plugin reads (the `${NAME}`s in its servers), in order of use. */
export function pluginEnv(p: PluginDef): string[] {
  const out: string[] = [];
  for (const v of serverValues(p.servers)) for (const m of v.value.matchAll(REF)) if (m[1] !== 'CLAUDE_PROJECT_DIR' && !out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

/** How a plugin's servers sign in: oauth (remote, no credential named), env (named variables), none (local, nothing named). */
export function pluginAuth(p: PluginDef): 'oauth' | 'env' | 'none' {
  if (pluginEnv(p).length) return 'env';
  return p.servers.some((s) => s.transport !== 'stdio') ? 'oauth' : 'none';
}

interface Val {
  server: McpServerDef;
  si: number;
  field: string;
  key?: string;
  value: string;
}

function serverValues(servers: McpServerDef[]): Val[] {
  const out: Val[] = [];
  servers.forEach((server, si) => {
    const v = (field: string, value: string | undefined, key?: string) => value !== undefined && out.push({ server, si, field, key, value });
    v('url', server.url);
    v('command', server.command);
    (server.args ?? []).forEach((a, j) => v(`args/${j}`, a));
    for (const [k, x] of Object.entries(server.headers ?? {})) v(`headers/${k}`, x, k);
    for (const [k, x] of Object.entries(server.env ?? {})) v(`env/${k}`, x, k);
  });
  return out;
}

const envName = (key: string) => key.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'TOKEN';

export function checkPlugins(ctx: Ctx): void {
  (ctx.file.library.plugins ?? []).forEach((p, pi) => {
    const at = (tail: string) => ({ entity: { kind: 'plugin' as const, name: p.name }, pointer: `/library/plugins/${pi}${tail}` });
    if (!p.servers.length) ctx.report('F22', at('/servers'), `Plugin "${p.name}" has no server, so it gives agents nothing. Add the MCP server it connects to.`);
    p.servers.forEach((s, si) => {
      const sat = (f: string) => at(`/servers/${si}/${f}`);
      const who = p.servers.length > 1 ? `Server "${s.name}" of plugin "${p.name}"` : `Plugin "${p.name}"`;
      if (s.transport === 'stdio') {
        if (!s.command?.trim()) ctx.report('F22', sat('command'), `${who} runs locally but has no command. Set the program to start, e.g. "npx".`);
        if (s.url !== undefined || s.headers !== undefined) ctx.report('F22', sat('url'), `${who} runs locally, so its address and headers are not used. Remove them, or make it a remote server.`);
      } else {
        if (!s.url?.trim()) ctx.report('F22', sat('url'), `${who} is a remote server with no address. Set its URL, e.g. https://mcp.example.com/mcp.`);
        else if (!/^(https?:\/\/|\$\{)/.test(s.url)) ctx.report('F22', sat('url'), `${who} has the address "${s.url}", which is not a web address. Start it with https://.`);
        if (s.command !== undefined || s.args !== undefined || s.env !== undefined) ctx.report('F22', sat('command'), `${who} is remote, so its command, arguments and environment are not used. Remove them, or make it a local server.`);
      }
    });
    for (const v of serverValues(p.servers)) {
      const where = v.key ? `${v.field.startsWith('headers') ? 'header' : 'variable'} "${v.key}"` : v.field.replace(/\/\d+$/, '');
      const shaped = TOKEN_SHAPES.some((re) => re.test(v.value));
      const literal = v.key && SECRET_KEY.test(v.key) && !SCHEME.test(v.value.replace(REF, (m, _n, d) => (d ? m : '')));
      if (!shaped && !literal) continue;
      const name = v.key ? envName(v.key === 'Authorization' ? `${p.name}_token` : v.key) : `${p.name.toUpperCase().replace(/-/g, '_')}_TOKEN`;
      const scheme = /^\s*(bearer|basic|token)\s/i.exec(v.value)?.[1];
      ctx.report(
        'F23',
        at(`/servers/${v.si}/${v.field}`),
        `Plugin "${p.name}" holds a credential in its ${where}. Workflows never store credentials: write \`${scheme ? scheme + ' ' : ''}\${${name}}\` instead and set ${name} where the agent runs${p.servers[v.si]!.transport === 'stdio' ? '' : ', or remove it to sign in with OAuth'}.`,
      );
    }
  });
  checkPluginTargets(ctx);
}

/** T8: only Claude Code gets plugins in this version. */
function checkPluginTargets(ctx: Ctx): void {
  const used = new Set<string>();
  for (const { g } of ctx.workflows()) for (const s of g.steps) if (s.kind === 'agent') used.add(s.agent);
  const agents = ctx.file.library.agents.map((a, i) => ({ a, i })).filter(({ a }) => used.has(a.name) && a.plugins?.length);
  if (!agents.length) return;
  for (const t of resolveTargets(ctx.file, ctx.targetIds)) {
    if (t.id === 'claude') continue;
    const on = t.id === 'codex' ? 'Codex' : 'Pi';
    for (const { a, i } of agents)
      ctx.report('T8', { entity: { kind: 'agent', name: a.name }, pointer: `/library/agents/${i}/plugins` }, `Agent "${a.name}" uses ${a.plugins!.map((x) => `"${x}"`).join(', ')}, which ${on} does not get in this version: there it runs without those tools. Accept it, or leave ${on} out of the targets.`);
  }
}
