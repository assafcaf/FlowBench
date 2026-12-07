/**
 * Needs: an agent step asks for a kind of outside tool ("tracker"), never a vendor; each repo
 * picks the Library plugin that fills it. Patterns: Kubernetes storage classes (a claim names a
 * class, each cluster maps it), Dapr components (an app calls "pubsub", each environment picks
 * Kafka or Redis), Terraform providers (modules require, the root configures).
 *
 * The pick is a repo setting: `use_<need>=<plugin>` in `.flowbench/config.env`, written by
 * dress like any per-repo value. The engine gives the picked plugin's MCP servers to the
 * stations that need it, in their own ACP session (`session/new` `mcpServers`): no words of ours
 * reach the agent, and any ACP agent takes them.
 */
import { needKey } from '@flowbench/contracts';
import type { McpServerDef, PluginDef, Slug, Step, StepNeed, WorkflowFile } from '@flowbench/schema';
import { must } from '../fault.js';
import { stepNames } from '../graph/names.js';

export interface Need {
  capability: Slug;
  optional: boolean;
}

/** A step's needs, normalised (agent steps only; repeats dropped, required wins). */
export function needsOf(s: Step): Need[] {
  if (s.kind !== 'agent') return [];
  const out: Need[] = [];
  for (const n of s.needs ?? []) {
    const x = needOf(n);
    const had = out.find((o) => o.capability === x.capability);
    if (had) had.optional &&= x.optional;
    else out.push(x);
  }
  return out;
}

export function needOf(n: StepNeed): Need {
  return typeof n === 'string' ? { capability: n, optional: false } : { capability: n.capability, optional: !!n.optional };
}

/** The repo setting that holds a need's pick: `use_tracker` (one definition, in contracts). */
export { needKey };

/** The Library plugins that can fill a need, in Library order. */
export function providersOf(file: Pick<WorkflowFile, 'library'>, capability: string): PluginDef[] {
  return (file.library.plugins ?? []).filter((p) => p.provides?.includes(capability));
}

/** A need across the file: its setting, the plugins a repo can pick, the stations that need it. */
export interface NeedInfo {
  capability: Slug;
  key: string;
  choices: Slug[];
  /** Every station that needs it marks it optional. */
  optional: boolean;
  steps: Array<{ workflow: Slug; step: Slug; name: string; optional: boolean }>;
}

/** Every need in the file, in the order first met. */
export function needsIn(file: Pick<WorkflowFile, 'library' | 'workflows'>): NeedInfo[] {
  const by = new Map<string, NeedInfo>();
  const seen = new Set<string>();
  const names = stepNames(file);
  for (const wf of file.workflows) {
    if (seen.has(wf.id)) continue;
    seen.add(wf.id);
    const shown = names.get(wf.id);
    for (const s of wf.steps)
      for (const n of needsOf(s)) {
        let x = by.get(n.capability);
        if (!x) {
          x = { capability: n.capability, key: needKey(n.capability), choices: providersOf(file, n.capability).map((p) => p.name), optional: true, steps: [] };
          by.set(n.capability, x);
        }
        x.optional &&= n.optional;
        x.steps.push({ workflow: wf.id, step: s.id, name: must(shown?.get(s.id), `the name of block "${s.id}"`), optional: n.optional });
      }
  }
  return [...by.values()];
}

/**
 * The name a need's server goes by in a station's session: the need itself ("tracker"), then
 * "tracker-2"… for a plugin with more than one server. So an agent's tools read
 * `mcp__tracker__…` whichever plugin the repo picks, and its tool list allows exactly the pick.
 */
export function needServerName(capability: string, i = 0): string {
  return i ? `${capability}-${i + 1}` : capability;
}

/** The tool patterns an agent with a tool list needs for a need: one per server the largest choice has. */
export function needToolPatterns(file: Pick<WorkflowFile, 'library'>, capability: string): string[] {
  const n = Math.max(1, ...providersOf(file, capability).map((p) => p.servers.length));
  return Array.from({ length: n }, (_, i) => `mcp__${needServerName(capability, i)}__*`);
}

/** A run's pin for one need: the servers of the plugin the repo picked (engine/1 `Binding`). */
export interface NeedBinding {
  capability: Slug;
  /** The picked plugin's server names, in its order; the engine names them `needServerName(capability, i)` in a session. */
  servers: string[];
  /** The Library plugin picked for it (P17-1): the engine keeps it per project and repository. */
  plugin?: string;
}

/** What a repo's picks bind for a run of the file, and the needs that cannot be bound. */
export interface RunBindings {
  bindings: NeedBinding[];
  /** Needs some step requires that the repo has not picked: the run cannot start. */
  missing: NeedInfo[];
  /** Picks that name no plugin providing the need, or one with no server. */
  wrong: Array<{ need: Slug; key: string; value: string; choices: Slug[] }>;
}

/**
 * The capability bindings a run of `file` starts with in a repo (engine/1 `StartRun.bindings`),
 * read from the repo's settings (`setting(key)`: its config.env value): every need of every
 * workflow the repo picked a plugin for is bound to that plugin's servers. An optional need left
 * unpicked is left out; a required one is `missing`. Generic: any capability, any plugin.
 */
export function runBindings(file: Pick<WorkflowFile, 'library' | 'workflows'>, setting: (key: string) => string | undefined): RunBindings {
  const out: RunBindings = { bindings: [], missing: [], wrong: [] };
  for (const n of needsIn(file)) {
    const v = (setting(n.key) ?? '').trim();
    if (!v) {
      if (!n.optional) out.missing.push(n);
      continue;
    }
    const plugin = providersOf(file, n.capability).find((p) => p.name === v);
    if (!plugin || plugin.servers.length === 0) {
      out.wrong.push({ need: n.capability, key: n.key, value: v, choices: n.choices });
      continue;
    }
    out.bindings.push({ capability: n.capability, servers: plugin.servers.map((x) => x.name), plugin: plugin.name });
  }
  return out;
}

/** What a station gets in a repo: the picked plugins' servers, and the needs left open or picked wrong. */
export interface StepTools {
  /** `as`: the name the server goes by in the station's session (needServerName). */
  servers: Array<{ need: Slug; plugin: PluginDef; server: McpServerDef; as: string }>;
  /** Required needs the repo has not picked (the station must not start). */
  missing: Need[];
  /** Optional needs the repo has not picked (the station runs without them). */
  skipped: Need[];
  /** Picks that name no plugin providing the need. */
  wrong: Array<{ need: Slug; value: string; choices: Slug[] }>;
}

/**
 * The servers a station gets from its needs, given how the repo reads its settings
 * (`setting(key)`: the config.env value, undefined or '' when unset).
 */
export function stepTools(file: Pick<WorkflowFile, 'library'>, step: Step, setting: (key: string) => string | undefined): StepTools {
  const out: StepTools = { servers: [], missing: [], skipped: [], wrong: [] };
  for (const n of needsOf(step)) {
    const v = (setting(needKey(n.capability)) ?? '').trim();
    const choices = providersOf(file, n.capability);
    if (!v) {
      (n.optional ? out.skipped : out.missing).push(n);
      continue;
    }
    const plugin = choices.find((p) => p.name === v);
    if (!plugin) {
      out.wrong.push({ need: n.capability, value: v, choices: choices.map((p) => p.name) });
      continue;
    }
    plugin.servers.forEach((server, i) => out.servers.push({ need: n.capability, plugin, server, as: needServerName(n.capability, i) }));
  }
  return out;
}

/** "jira, linear or github-issues". */
export function orList(xs: string[]): string {
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}`;
}

/**
 * A plugin the repo already points at, to preselect (never to apply unasked): a server in the
 * repo's own `.mcp.json` with the same address, package or name as one choice's, else a git
 * remote whose host names one choice (github.com → a plugin named or served "github…"). Only when
 * exactly one choice matches.
 */
export function needHint(choices: PluginDef[], repo: { mcpJson?: string; remotes?: string[] }): Slug | undefined {
  const theirs: Array<{ name: string; url?: string; cmd?: string }> = [];
  try {
    const servers = (JSON.parse(repo.mcpJson ?? '{}') as { mcpServers?: Record<string, { url?: unknown; command?: unknown; args?: unknown }> }).mcpServers ?? {};
    for (const [name, s] of Object.entries(servers)) {
      const host = typeof s.url === 'string' ? hostOf(s.url) : undefined;
      theirs.push({ name, ...(host === undefined ? {} : { url: host }), ...(typeof s.command === 'string' ? { cmd: [s.command, ...(Array.isArray(s.args) ? s.args.map((x: unknown) => (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean' ? String(x) : '')) : [])].join(' ') } : {}) });
    }
  } catch {
    /* not JSON: no hint from it */
  }
  const one = (hit: (p: PluginDef) => boolean) => {
    const m = choices.filter(hit);
    return m.length === 1 ? must(m[0], 'm[0]').name : undefined;
  };
  const byMcp = one((p) =>
    p.servers.some((s) =>
      theirs.some((t) => t.name === s.name || (!!s.url && !!t.url && hostOf(s.url) === t.url) || (!!s.command && !!t.cmd && t.cmd === [s.command, ...(s.args ?? [])].join(' '))),
    ),
  );
  if (byMcp) return byMcp;
  const hosts = (repo.remotes ?? []).map((r) => /^[\w+.-]+:\/\/(?:[^@/]+@)?([^/:]+)|^[^@\s]+@([^:]+):/.exec(r)).flatMap((m) => (m ? [must((m[1] ?? m[2]), '(m[1] ?? m[2])')] : []));
  const labels = [...new Set(hosts.map((h) => h.toLowerCase().split('.').slice(-2, -1)[0] ?? '').filter((x) => x.length > 2))];
  if (!labels.length) return undefined;
  return one((p) => labels.some((l) => [p.name, ...p.servers.map((s) => s.name)].some((n) => n.toLowerCase().includes(l))));
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return undefined;
  }
}
