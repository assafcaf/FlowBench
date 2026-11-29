/** Which targets a harness compiles for, with defaults (docs/research/harness-targets.md §3.1). Pure. */
import { TARGET_IDS, type TargetConfig, type TargetId, type WorkflowFile } from '@flowbench/schema';

export interface ResolvedTarget {
  id: TargetId;
  orchestration: 'native' | 'exec';
  models: Record<string, string>;
  effort: Partial<Record<string, string>>;
}

export const isTargetId = (id: string): id is TargetId => (TARGET_IDS as readonly string[]).includes(id);

export const DEFAULT_ORCHESTRATION: Record<TargetId, 'native' | 'exec'> = { claude: 'native', codex: 'exec', pi: 'exec' };

/** The configs in force: `override` ids (each keeps the file's config for that id) or the file's
 *  `harness.targets`, default [{id: "claude"}]. Unknown ids are left in (T1 reports them). */
export function targetConfigs(file: WorkflowFile, override?: readonly string[]): TargetConfig[] {
  const own = file.harness.targets?.length ? file.harness.targets : [{ id: 'claude' }];
  if (!override?.length) return own;
  return override.map((id) => file.harness.targets?.find((t) => t.id === id) ?? { id });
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
