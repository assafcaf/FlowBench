/** The sidebar's tree: started workflows on top, sub-workflows nested under every workflow that uses them. */
import type { WorkflowFile } from '@flowbench/schema';
import { describe, expect, it } from 'vitest';
import { trailFor, workflowForest, type ForestNode } from '../../src/shell/wfTree';
import { addStep, addWorkflow, trailTo } from '../../src/store/ops';
import { exampleDoc } from '../../src/store/persist';

/** Ship › Build › Wave › Owner queue (Owner queue also in Build), an unused draft, and a second started workflow using Wave. */
function doc(): WorkflowFile {
  const d = exampleDoc();
  const wave = addWorkflow(d, 'Wave');
  const queue = addWorkflow(d, 'Owner queue');
  addWorkflow(d, 'Scratch draft');
  const setup = addWorkflow(d, 'Setup', true);
  addStep(d, 'build', 'workflow', { workflow: wave });
  addStep(d, wave, 'workflow', { workflow: queue });
  addStep(d, 'build', 'workflow', { workflow: queue });
  addStep(d, setup, 'workflow', { workflow: wave });
  return d;
}

const lines = (ns: ForestNode[]): string[] => ns.flatMap((n) => [`${'  '.repeat(n.depth)}${n.id}`, ...lines(n.children)]);

describe('workflow forest', () => {
  it('nests each sub-workflow under every workflow that uses it; started ones are on top', () => {
    const f = workflowForest(doc());
    expect(lines(f.roots)).toEqual([
      'ship',
      '  build',
      '    wave',
      '      owner-queue',
      '    owner-queue',
      'setup',
      '  wave',
      '    owner-queue',
    ]);
    expect(f.roots.map((r) => r.started)).toEqual([true, true]);
    expect(f.unused.map((n) => n.id)).toEqual(['scratch-draft']);
    const deep = f.roots[0]!.children[0]!.children[0]!.children[0]!;
    expect(deep.path).toEqual(['ship', 'build', 'wave', 'owner-queue']);
    expect(deep.usedIn).toEqual(['Build', 'Wave']);
  });

  it('a path through a second started workflow is a real breadcrumb', () => {
    const d = doc();
    expect(trailFor(d, 'owner-queue', ['setup', 'wave'], trailTo)).toEqual(['setup', 'wave', 'owner-queue']);
    expect(trailFor(d, 'owner-queue', ['setup', 'build'], trailTo)).not.toEqual(['setup', 'build', 'owner-queue']);
  });

  it('a workflow that contains itself is shown once more, marked, not expanded', () => {
    const d = doc();
    addStep(d, 'owner-queue', 'workflow', { workflow: 'wave' });
    const f = workflowForest(d);
    const loop = f.roots[0]!.children[0]!.children[0]!.children[0]!.children[0]!;
    expect(loop).toMatchObject({ id: 'wave', cycle: true, children: [] });
  });
});
