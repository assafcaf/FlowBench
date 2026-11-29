/** Target rules T1–T7 (docs/research/harness-targets.md §3.4). */
import { TARGET_IDS } from '@flowbench/schema';
import { DEFAULT_ORCHESTRATION, isTargetId, targetConfigs } from '../compile/targets/config.js';
import type { Ctx } from './context.js';

const KNOWN = TARGET_IDS.join(', ');

export function checkTargets(ctx: Ctx): void {
  const file = ctx.file;
  const configs = targetConfigs(file, ctx.targetIds);
  const seen = new Set<string>();
  configs.forEach((t, i) => {
    const at = { pointer: `/harness/targets/${i}` };
    if (!isTargetId(t.id)) {
      ctx.report('T1', at, `"${t.id}" is not a target this compiler knows. Use one of: ${KNOWN}.`);
      return;
    }
    if (seen.has(t.id)) ctx.report('T1', at, `The target "${t.id}" is listed twice. Keep one.`);
    seen.add(t.id);
    const want = t.orchestration ?? DEFAULT_ORCHESTRATION[t.id];
    if (want !== DEFAULT_ORCHESTRATION[t.id])
      ctx.report(
        'T6',
        { pointer: `/harness/targets/${i}/orchestration` },
        t.id === 'claude'
          ? 'Claude Code runs agent steps as its own subagents; exec orchestration for Claude is not in this version. Remove orchestration, or set it to "native".'
          : `${t.id === 'pi' ? 'Pi has no subagents' : 'Native Codex subagents are not in this version'}, so its agent steps run through fb.sh dispatch. Remove orchestration, or set it to "exec".`,
      );
  });
  file.library.agents.forEach((ag, i) => {
    for (const k of Object.keys(ag.models ?? {}))
      if (!isTargetId(k))
        ctx.report('T1', { entity: { kind: 'agent', name: ag.name }, pointer: `/library/agents/${i}/models/${k}` }, `Agent "${ag.name}" sets a model for "${k}", which is not a target. Use one of: ${KNOWN}.`);
  });
}
