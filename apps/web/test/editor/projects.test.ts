/** The project page adds, reorders and deletes workflows. (Projects kept by the Registry:
 *  test/registry/cutover.test.ts.) */
import { describe, expect, it } from 'vitest';
import { validate } from '@flowbench/core';
import { exampleDoc } from '../../src/store/persist';
import { addWorkflow, cannotDeleteWorkflow, cannotSwitchStart, moveWorkflow, removeWorkflow, setStartable, workflowUsers } from '../../src/store/ops';
import { workflowLists } from '../../src/shell/wfTree';

describe('workflows of a project', () => {
  it('adds, reorders and deletes; the entry and used workflows are kept', () => {
    const d = structuredClone(exampleDoc());
    const id = addWorkflow(d, 'Hotfix');
    expect(d.workflows.at(-1)!.id).toBe(id);
    moveWorkflow(d, id, -1);
    expect(d.workflows.at(-2)!.id).toBe(id);
    expect(cannotDeleteWorkflow(d, d.root)).toMatch(/only workflow people can start/);
    const used = d.workflows.find((w) => workflowUsers(d, w.id).length);
    if (used) expect(cannotDeleteWorkflow(d, used.id)).toMatch(/runs as a block/);
    removeWorkflow(d, id);
    expect(d.workflows.some((w) => w.id === id)).toBe(false);
  });
});

describe('workflows people start and sub-workflows', () => {
  it('lists each workflow once: started ones, then sub-workflows', () => {
    const d = structuredClone(exampleDoc());
    const { started, subs } = workflowLists(d);
    expect(started.map((w) => w.id)).toEqual([d.root]);
    expect(subs.length).toBe(d.workflows.length - 1);
    expect(new Set([...started, ...subs].map((w) => w.id)).size).toBe(d.workflows.length);
  });
  it('lets people start a sub-workflow on its own; it keeps running as a block', () => {
    const d = structuredClone(exampleDoc());
    const sub = workflowLists(d).subs.find((w) => w.usedIn.length)!;
    setStartable(d, sub.id, true);
    const after = workflowLists(d);
    expect(after.started.map((w) => w.id)).toContain(sub.id);
    expect(after.started.find((w) => w.id === sub.id)!.usedIn).toEqual(sub.usedIn);
    expect(validate(d).filter((x) => x.level === 'error')).toEqual([]);
    setStartable(d, sub.id, false);
    expect(workflowLists(d).subs.map((w) => w.id)).toContain(sub.id);
  });
  it('keeps at least one workflow people can start', () => {
    const d = structuredClone(exampleDoc());
    expect(cannotSwitchStart(d, d.root)).toMatch(/only workflow people can start/);
    const id = addWorkflow(d, 'Hotfix', true);
    expect(cannotSwitchStart(d, d.root)).toBeUndefined();
    setStartable(d, d.root, false);
    expect(d.root).toBe(id);
  });
});
