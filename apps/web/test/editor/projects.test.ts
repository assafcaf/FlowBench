/** Projects: each one is a workflow file with its own Library and workflows; switching keeps
 *  each project's file; the project page adds, reorders and deletes workflows. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createEditor, installEditor } from '../../src/store/editor';
import { exampleDoc } from '../../src/store/persist';
import type * as Projects from '../../src/store/projects';
import { addWorkflow, cannotDeleteWorkflow, moveWorkflow, removeWorkflow, workflowUsers } from '../../src/store/ops';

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
    expect(cannotDeleteWorkflow(d, d.root)).toMatch(/entry/);
    const used = d.workflows.find((w) => workflowUsers(d, w.id).length);
    if (used) expect(cannotDeleteWorkflow(d, used.id)).toMatch(/used as a block/);
    removeWorkflow(d, id);
    expect(d.workflows.some((w) => w.id === id)).toBe(false);
  });
});
