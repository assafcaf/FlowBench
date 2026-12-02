/** Projects: each one is a workflow file with its own Library and workflows; switching keeps
 *  each project's file; the project page adds, reorders and deletes workflows. */
import { beforeAll, describe, expect, it } from 'vitest';
import { validate } from '@flowbench/core';
import { createEditor, installEditor } from '../../src/store/editor';
import { exampleDoc } from '../../src/store/persist';
import type * as Projects from '../../src/store/projects';
import { addWorkflow, cannotDeleteWorkflow, cannotSwitchStart, moveWorkflow, removeWorkflow, setStartable, workflowUsers } from '../../src/store/ops';
import { workflowLists } from '../../src/shell/wfTree';

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};

let P: typeof Projects;
const store = createEditor(exampleDoc(), { requireDraft: true });
beforeAll(async () => {
  installEditor(store);
  P = await import('../../src/store/projects');
});

describe('projects', () => {
  it('starts with the open file as the first project', () => {
    const r = P.projects.getState();
    expect(r.items).toHaveLength(1);
    expect(r.current).toBe('p1');
  });

  it('marks a list born from empty storage as fresh (never sent over the server\'s), until a real change', async () => {
    const { untouched } = await import('../../src/find/catalog');
    expect(P.projects.getState().fresh).toBe(true);
    expect(untouched()).toBe(true);
    P.syncCurrentName(store.getState().doc);
    expect(P.projects.getState().fresh).toBeUndefined();
    expect(JSON.parse(mem.get(P.PROJECTS_KEY)!).fresh).toBeUndefined();
    // Still the untouched sample by content (a profile from before the mark): not sent over a real list.
    expect(untouched()).toBe(true);
  });

  it('creates a blank project, opens it, and switches back without losing either file', () => {
    const id = P.createProject('Data pipeline');
    expect(P.projects.getState().current).toBe(id);
    const doc = store.getState().doc;
    expect(doc.library.agents).toHaveLength(0);
    expect(doc.workflows.map((w) => w.id)).toEqual(['main']);
    P.openProject('p1');
    expect(store.getState().doc.library.agents.length).toBeGreaterThan(0);
    expect(P.projectDoc(id)?.harness.name).toBe('data-pipeline');
  });

  it('refuses to switch while a draft is open', () => {
    const other = P.projects.getState().items.find((p) => p.id !== 'p1')!.id;
    store.getState().startDraft();
    P.openProject(other);
    expect(P.projects.getState().current).toBe('p1');
    store.getState().discardDraft();
  });

  it('opens another project\'s run while a draft is open, without switching', () => {
    const other = P.projects.getState().items.find((p) => p.id !== 'p1')!.id;
    store.getState().startDraft();
    P.openProjectAt(other, { screen: 'run', rid: 'r-1' });
    expect(P.projects.getState().current).toBe('p1');
    expect(store.getState().route).toMatchObject({ screen: 'run', rid: 'r-1' });
    expect(store.getState().draft).toBeTruthy();
    store.getState().discardDraft();
    P.openProjectAt(other, { screen: 'run', rid: 'r-1' });
    expect(P.projects.getState().current).toBe(other);
    P.openProject('p1');
  });

  it('deletes only a project that is not open', () => {
    const other = P.projects.getState().items.find((p) => p.id !== 'p1')!.id;
    P.deleteProject('p1');
    expect(P.projects.getState().items).toHaveLength(2);
    P.deleteProject(other);
    expect(P.projects.getState().items.map((p) => p.id)).toEqual(['p1']);
    expect(P.projectDoc(other)).toBeUndefined();
  });
});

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
