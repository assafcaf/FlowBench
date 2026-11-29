/** Nested workflows: C29 (no self-containment) and F11 (block ports equal the nested ports). */
import type { Port, WorkflowStep } from '@flowbench/schema';
import { nestingCycles } from '../graph/index.js';
import { a, list, stepAt, type Ctx } from './context.js';

export function checkNesting(ctx: Ctx): void {
  for (const cycle of nestingCycles(ctx.file)) {
    const first = cycle[0]!;
    const last = cycle[cycle.length - 1]!;
    const wf = ctx.fg.workflows.get(first.workflow)!;
    const owner = ctx.fg.workflows.get(last.workflow)!;
    const block = ctx.fg.graphs.get(owner.id)!.byId.get(last.block)!;
    const via = cycle.length > 1 ? ` (via ${cycle.slice(1).map((h) => `"${ctx.fg.workflows.get(h.workflow)!.name}"`).join(', ')})` : '';
    ctx.report('C29', stepAt(owner, ctx.wfIndex.get(owner.id)!, block), `Workflow "${wf.name}" contains itself through "${block.name}"${via}. Remove that block.`, { action: 'remove' });
  }

  for (const { wf, wi, g } of ctx.workflows()) {
    for (const s of g.steps) {
      if (s.kind !== 'workflow') continue;
      const block = s as WorkflowStep;
      const nested = ctx.fg.workflows.get(block.workflow);
      if (!nested) continue; // F1
      const ng = ctx.fg.graphs.get(nested.id)!;
      const triggers = ng.steps.filter((x) => x.kind === 'trigger');
      if (triggers.length !== 1) continue; // C26
      const starts = triggers[0]!.outputs ?? [];
      const endInputs: Port[] = [];
      for (const e of ng.steps) if (e.kind === 'end') for (const p of e.inputs ?? []) if (!endInputs.some((x) => x.name === p.name)) endInputs.push(p);
      compare(ctx, stepAt(wf, wi, s, '/inputs'), block, nested.name, block.inputs ?? [], starts, 'input', 'starts with');
      compare(ctx, stepAt(wf, wi, s, '/outputs'), block, nested.name, block.outputs ?? [], endInputs, 'output', 'ends with');
    }
  }
}

function compare(
  ctx: Ctx,
  at: ReturnType<typeof stepAt>,
  block: WorkflowStep,
  wfName: string,
  mine: Port[],
  theirs: Port[],
  word: 'input' | 'output',
  verb: 'starts with' | 'ends with',
): void {
  const extra = mine.filter((p) => !theirs.some((t) => t.name === p.name)).map((p) => p.name);
  const missing = theirs.filter((t) => !mine.some((p) => p.name === t.name)).map((p) => p.name);
  const plural = (xs: string[]) => (xs.length > 1 ? `${word}s` : word);
  if (extra.length && missing.length) {
    ctx.report('F11', at, `"${block.name}" block has ${plural(extra)} ${list(extra)}, but workflow "${wfName}" ${verb} ${list(missing)}.`);
  } else if (extra.length) {
    ctx.report('F11', at, `"${block.name}" block has ${plural(extra)} ${list(extra)}, which workflow "${wfName}" does not ${verb === 'starts with' ? 'start' : 'end'} with. Remove it.`);
  } else if (missing.length) {
    ctx.report('F11', at, `Workflow "${wfName}" ${verb} ${list(missing)}, which "${block.name}" block does not have as ${word === 'input' ? 'an input' : 'an output'}. Add it.`);
  }
  for (const p of mine) {
    const t = theirs.find((x) => x.name === p.name);
    if (t && p.artifact !== undefined && t.artifact !== undefined && p.artifact !== t.artifact) {
      ctx.report('F11', { ...at, port: p.name }, `${word === 'input' ? 'Input' : 'Output'} "${p.name}" of block "${block.name}" carries ${a(p.artifact)}, but workflow "${wfName}" ${verb} ${a(t.artifact)}.`);
    }
  }
}
