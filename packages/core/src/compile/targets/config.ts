/** Which targets a harness compiles for, with defaults (docs/research/harness-targets.md §3.1). Pure. */
import { TARGET_IDS, type AgentDef, type TargetConfig, type TargetId, type WorkflowFile } from '@flowbench/schema';
import type { ToolServers } from '@flowbench/contracts';
import { must } from '../../fault.js';

export interface ResolvedTarget {
  id: TargetId;
  orchestration: 'native' | 'exec';
  models: Record<string, string>;
  effort: Partial<Record<string, string>>;
}

export const isTargetId = (id: string): id is TargetId => (TARGET_IDS as readonly string[]).includes(id);

export const DEFAULT_ORCHESTRATION: Record<TargetId, 'native' | 'exec'> = { claude: 'native', codex: 'exec', pi: 'exec' };

/**
 * What tool servers each harness's ACP agent takes when no machine says (ADR-0047), the same word
 * the machine's configuration declares (`toolServers`): pi-acp 0.0.35 drops every session server.
 * A newer agent that takes them is a configuration change on the machine; this is only the default.
 */
export const TOOL_SERVERS: Record<TargetId, ToolServers> = { claude: 'http', codex: 'http', pi: 'none' };

/** What a harness takes: the machine's word when checked against one, else its default; a harness nobody declares takes stdio, as ACP requires of every agent (it may announce more on a machine). */
export function toolServersOn(harness: string, machine: ReadonlyMap<string, ToolServers>): ToolServers {
  return machine.get(harness) ?? (isTargetId(harness) ? TOOL_SERVERS[harness] : 'stdio');
}

/**
 * The configs in force: `override` ids (each keeps the file's config for that id) or the file's
 * `harness.targets`, default [{id: "claude"}]; then the harness of every agent a step uses that
 * they do not list yet (ADR-0043: an agent runs on its harness, so its files are emitted). Unknown
 * ids are left in (T1 reports them).
 */
export function targetConfigs(file: WorkflowFile, override?: readonly string[]): TargetConfig[] {
  const own = file.harness.targets?.length ? file.harness.targets : [{ id: 'claude' }];
  const base = override?.length ? override.map((id) => file.harness.targets?.find((t) => t.id === id) ?? { id }) : [...own];
  for (const h of agentHarnesses(file)) if (!base.some((t) => t.id === h)) base.push(file.harness.targets?.find((t) => t.id === h) ?? { id: h });
  return base;
}

/** The harnesses agents name (`AgentDef.harness`) for the agents some step uses, in library order. */
export function agentHarnesses(file: WorkflowFile): string[] {
  const used = new Set<string>();
  for (const wf of file.workflows) for (const s of wf.steps) if (s.kind === 'agent') used.add(s.agent);
  const out: string[] = [];
  for (const a of file.library.agents) if (a.harness !== undefined && used.has(a.name) && !out.includes(a.harness)) out.push(a.harness);
  return out;
}

/** The harness of every agent a step uses (ADR-0043), in library order: what the engine must run agents for. */
export function runHarnesses(file: WorkflowFile, override?: readonly string[]): string[] {
  const used = new Set<string>();
  for (const wf of file.workflows) for (const s of wf.steps) if (s.kind === 'agent') used.add(s.agent);
  const out: string[] = [];
  for (const a of file.library.agents) {
    const h = used.has(a.name) ? harnessOfAgent(file, a, override) : undefined;
    if (h !== undefined && !out.includes(h)) out.push(h);
  }
  return out;
}

/**
 * The harness an agent runs on (ADR-0043): its own, else the first target in force (the
 * workflow's first, or the first `override` id). Unchecked: T1 reports an unknown one.
 */
export function harnessOfAgent(file: WorkflowFile, agent: Pick<AgentDef, 'harness'>, override?: readonly string[]): string {
  return agent.harness ?? must(targetConfigs(file, override)[0], 'a first target').id;
}

/** Known, unique targets with defaults applied, in the order given. */
export function resolveTargets(file: WorkflowFile, override?: readonly string[]): ResolvedTarget[] {
  const out: ResolvedTarget[] = [];
  for (const t of targetConfigs(file, override)) {
    if (!isTargetId(t.id) || out.some((x) => x.id === t.id)) continue;
    out.push({ id: t.id, orchestration: t.orchestration ?? DEFAULT_ORCHESTRATION[t.id], models: t.models ?? {}, effort: t.effort ?? {} });
  }
  return out;
}

/** Parse a `--target claude,codex` value: ids, trimmed, empty parts dropped. */
export const parseTargetList = (s: string): string[] =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
