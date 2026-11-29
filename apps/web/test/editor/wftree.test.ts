/** Sidebar workflow tree: root first, nested under the parent that uses them, shared children, loops. */
import type { Diagnostic, WorkflowFile } from '@flowbench/schema';
import { describe, expect, it } from 'vitest';
import { flatten, monogram, problemsByWorkflow, trailFor, workflowTree } from '../../src/shell/wfTree';
import { addStep, addWorkflow, trailTo } from '../../src/store/ops';
import { exampleDoc } from '../../src/store/persist';
import { href, parseRoute } from '../../src/store/route';

/** Ship › Build › Wave › Owner queue, with Owner queue also used by Build (shared) and an unused draft. */
function deepDoc(): WorkflowFile {
  const d = exampleDoc();
  const wave = addWorkflow(d, 'Wave');
  const queue = addWorkflow(d, 'Owner queue');
  addWorkflow(d, 'Scratch draft');
  addStep(d, 'build', 'workflow', { workflow: wave });
  addStep(d, wave, 'workflow', { workflow: queue });
  addStep(d, 'build', 'workflow', { workflow: queue });
  return d;
}

describe('workflow tree', () => {
  it('puts the root first and the nested workflow under its parent', () => {
    const t = workflowTree(exampleDoc());
    expect(t.root?.id).toBe('ship');
    expect(t.root?.children.map((c) => c.id)).toEqual(['build']);
    expect(t.root?.children[0]?.depth).toBe(1);
    expect(t.unused).toEqual([]);
  });

  it('nests three levels deep and shows a shared child under each parent, marked', () => {
    const t = workflowTree(deepDoc());
    const build = t.root!.children[0]!;
    expect(build.children.map((c) => c.id)).toEqual(['wave', 'owner-queue']);
    const wave = build.children[0]!;
    expect(wave.children.map((c) => c.id)).toEqual(['owner-queue']);
    const deep = wave.children[0]!;
    expect(deep.depth).toBe(3);
    expect(deep.path).toEqual(['ship', 'build', 'wave', 'owner-queue']);
    expect(deep.usedIn).toEqual(['Build', 'Wave']);
    expect(flatten(t).filter((n) => n.id === 'owner-queue')).toHaveLength(2);
    expect(t.unused.map((n) => n.name)).toEqual(['Scratch draft']);
  });

  it('stops at a workflow that contains itself', () => {
    const d = deepDoc();
    addStep(d, 'owner-queue', 'workflow', { workflow: 'build' });
    const nodes = flatten(workflowTree(d));
    expect(nodes.some((n) => n.cycle && n.id === 'build')).toBe(true);
    expect(nodes.length).toBeLessThan(20);
  });

  it('follows the path the user came through, else the first one', () => {
    const d = deepDoc();
    expect(trailFor(d, 'owner-queue', ['ship', 'build', 'wave'], trailTo)).toEqual(['ship', 'build', 'wave', 'owner-queue']);
    expect(trailFor(d, 'owner-queue', undefined, trailTo)).toEqual(['ship', 'build', 'owner-queue']);
    expect(trailFor(d, 'owner-queue', ['ship', 'wave'], trailTo)).toEqual(['ship', 'build', 'owner-queue']);
  });

  it('routes carry the path; counts and monograms', () => {
    const h = '#/workflow/ship/build/wave';
    expect(parseRoute(h)).toEqual({ screen: 'workflow', workflow: 'wave', via: ['ship', 'build'] });
    expect(href(parseRoute(h))).toBe(h);
    const ds = [
      { rule: 'C1', level: 'error', message: '', at: { workflow: 'wave' } },
      { rule: 'C2', level: 'warning', message: '', at: { workflow: 'wave' } },
    ] as Diagnostic[];
    expect(problemsByWorkflow(ds).get('wave')).toEqual({ errors: 1, warnings: 1 });
    expect(monogram('Owner queue')).toBe('OQ');
    expect(monogram('build')).toBe('Bu');
    expect(monogram('Spec to tested change')).toBe('ST');
  });
});
