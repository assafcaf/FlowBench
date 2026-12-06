/**
 * Harness targets in the editor (docs/research/harness-targets.md §3.5): which coding agents a
 * workflow compiles for, the model each agent gets on each one, what each target cannot carry
 * (the T rules), and which target a compiled file belongs to. Pure; core decides everything.
 */
import { modelFor, ownerOf, resolveTargets, validate, type ResolvedTarget } from '@flowbench/core';
import { TARGET_IDS, type AgentDef, type Diagnostic, type TargetConfig, type TargetId, type WorkflowFile } from '@flowbench/schema';

export { TARGET_IDS, type TargetId };

export const TARGET_NAME: Record<TargetId, string> = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi' };
export const TARGET_BLURB: Record<TargetId, string> = {
  claude: 'Subagents and skills in .claude/; the orchestrator dispatches natively.',
  codex: 'AGENTS.md, .codex/ and .agents/skills/; agent steps run through fb.sh dispatch.',
  pi: '.pi/ extensions and AGENTS.md; agent steps run through fb.sh dispatch (Pi has no subagents).',
};

/** The targets a workflow compiles for, in order (default Claude Code). */
export const targetsOf = (doc: WorkflowFile): ResolvedTarget[] => resolveTargets(doc);
export const targetIds = (doc: WorkflowFile): TargetId[] => targetsOf(doc).map((t) => t.id);

/** Turn a target on or off, keeping each target's own settings. At least one stays on. */
export function toggleTarget(d: WorkflowFile, id: TargetId, on: boolean): void {
  const cur: TargetConfig[] = d.harness.targets?.length ? d.harness.targets : [{ id: 'claude' }];
  const has = cur.some((t) => t.id === id);
  if (on && !has) {
    const next = [...cur, { id }];
    d.harness.targets = TARGET_IDS.flatMap((x) => next.filter((t) => t.id === x));
  } else if (!on && has) {
    const next = cur.filter((t) => t.id !== id);
    if (!next.length) return;
    d.harness.targets = next;
  }
  // Only Claude Code, with nothing set for it: the same as the default, so drop the field.
  if (d.harness.targets?.length === 1 && d.harness.targets[0]!.id === 'claude' && Object.keys(d.harness.targets[0]!).length === 1) delete d.harness.targets;
}

/** Set (or clear) one entry of a target's model alias map. */
export function setTargetModel(d: WorkflowFile, id: TargetId, alias: string, model: string): void {
  d.harness.targets ??= [{ id: 'claude' }];
  let t = d.harness.targets.find((x) => x.id === id);
  if (!t) d.harness.targets.push((t = { id }));
  const models = { ...(t.models ?? {}) };
  if (model.trim()) models[alias] = model.trim();
  else delete models[alias];
  if (Object.keys(models).length) t.models = models;
  else delete t.models;
}

/** The model aliases agents use (what a target's alias map translates). */
export function aliasesInUse(doc: WorkflowFile): string[] {
  const s = new Set<string>();
  for (const a of doc.library.agents) if (a.model && a.model !== 'inherit') s.add(a.model);
  return [...s].sort();
}

export type ModelFrom = 'agent' | 'alias map' | 'model as pattern' | 'CLI default' | 'session';

/** The model an agent runs with on target t, and where it came from. */
export function modelOn(a: Pick<AgentDef, 'model' | 'models'>, t: ResolvedTarget): { model?: string; from: ModelFrom } {
  if (t.id === 'claude') {
    const own = a.models?.claude;
    if (own) return { model: own, from: 'agent' };
    return a.model && a.model !== 'inherit' ? { model: a.model, from: 'agent' } : { from: 'session' };
  }
  const model = modelFor(a, t);
  if (!model) return { from: 'CLI default' };
  if (a.models?.[t.id]) return { model, from: 'agent' };
  if (a.model && t.models[a.model]) return { model, from: 'alias map' };
  return { model, from: 'model as pattern' };
}

export const FROM_WORDS: Record<ModelFrom, string> = {
  agent: "this agent's own setting",
  'alias map': "the target's model map",
  'model as pattern': 'the model name, which Pi matches as a pattern',
  'CLI default': "the CLI's default model (no mapping)",
  session: "the main session's model (inherit)",
};

/** What each target cannot carry: its T-rule findings (T rules), validated for that target alone. */
export function degrades(doc: WorkflowFile, ids: TargetId[] = targetIds(doc)): Record<string, Diagnostic[]> {
  const out: Record<string, Diagnostic[]> = {};
  for (const id of ids) out[id] = validate(doc, { targets: [id] }).filter((d) => /^T\d/.test(d.rule));
  return out;
}

/** "shared", a target id, or "harness" for files that stay in the harness repo. */
export function ownerOfFile(f: { target?: string | undefined }): string {
  return f.target ? ownerOf(f.target) : 'harness';
}

export const OWNER_TITLE = (o: string): string => (o === 'shared' ? 'Shared' : o === 'harness' ? 'Stays in the harness' : (TARGET_NAME as Record<string, string>)[o] ?? o);
