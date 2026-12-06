/** Nested workflows: C29 (no self-containment). A Workflow block's ports are not checked against
 *  the workflow it runs: they are derived from it (ADR-0052), so they cannot differ. */
import { nestingCycles } from '../graph/index.js';
import { stepAt, type Ctx } from './context.js';
import { must } from '../fault.js';

export function checkNesting(ctx: Ctx): void {
  for (const cycle of nestingCycles(ctx.file)) {
    const first = must(cycle[0], 'cycle[0]');
    const last = must(cycle[cycle.length - 1], 'cycle[cycle.length - 1]');
    const wf = must(ctx.fg.workflows.get(first.workflow), 'ctx.fg.workflows.get(first.workflow)');
    const owner = must(ctx.fg.workflows.get(last.workflow), 'ctx.fg.workflows.get(last.workflow)');
    const block = must(must(ctx.fg.graphs.get(owner.id), 'ctx.fg.graphs.get(owner.id)').byId.get(last.block), 'ctx.fg.graphs.get(owner.id).byId.get(last.block)');
    const via = cycle.length > 1 ? ` (via ${cycle.slice(1).map((h) => `"${must(ctx.fg.workflows.get(h.workflow), 'ctx.fg.workflows.get(h.workflow)').name}"`).join(', ')})` : '';
    ctx.report('C29', stepAt(owner, must(ctx.wfIndex.get(owner.id), 'ctx.wfIndex.get(owner.id)'), block), `Workflow "${wf.name}" contains itself through "${block.name}"${via}. Remove that block.`, { action: 'remove' });
  }
}
