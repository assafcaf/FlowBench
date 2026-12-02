/**
 * Projects: each project is one workflow file (its Library, its workflows; it compiles to one
 * harness). The open project's saved file stays at STORAGE_KEY (persist.ts) so autosave, drafts
 * and versions work unchanged; the others wait in their own slots. Switching needs no open draft.
 */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { editor } from './editor';
import { dropHistory, ensureHistory, loadDoc, loadVersions, setVersionScope } from './persist';
import { newWorkflow } from '@flowbench/core';
import { newLayout, slugify, uniqueName } from './ops';
import { versions } from './versions';
import type { Route } from './route';

export const PROJECTS_KEY = 'flowbench.projects.v1';
const slotKey = (id: string) => `flowbench.project.${id}.v1`;

export interface ProjectMeta {
  id: string;
  name: string;
  updatedAt: number;
}
interface Registry {
  current: string;
  items: ProjectMeta[];
  /** Made here because this browser's storage was empty: the sample, nothing anyone chose yet.
   *  Cleared by the first real change (a save, a new, renamed, switched or deleted project). */
  fresh?: boolean;
}

function storage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
const read = <T,>(k: string): T | undefined => {
  try {
    const raw = storage()?.getItem(k);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
};
const write = (k: string, v: unknown) => {
  try {
    if (v === undefined) storage()?.removeItem(k);
    else storage()?.setItem(k, JSON.stringify(v));
  } catch {
    /* storage full or blocked */
  }
};

/** The registry; the first time, the open workflow file becomes the first project. */
function loadRegistry(): Registry {
  const r = read<Registry>(PROJECTS_KEY);
  if (r && Array.isArray(r.items) && r.items.some((p) => p.id === r.current)) return r;
  const doc = loadDoc();
  const first: Registry = { current: 'p1', items: [{ id: 'p1', name: doc.harness.name, updatedAt: Date.now() }], fresh: true };
  write(PROJECTS_KEY, first);
  return first;
}

export const projects = createStore<Registry & { refresh: () => void }>()((set) => ({
  ...loadRegistry(),
  refresh: () => set({ fresh: undefined, ...loadRegistry() }),
}));
export const useProjects = <T,>(sel: (r: Registry) => T): T => useStore(projects, sel);

function saveRegistry(r: Registry) {
  write(PROJECTS_KEY, { current: r.current, items: r.items });
  projects.setState({ current: r.current, items: r.items, fresh: undefined });
}

/** Point the versions at a project (v1 = what it holds when first seen). */
export function openVersions(id: string, doc: WorkflowFile): void {
  setVersionScope(id);
  ensureHistory(doc);
  versions.getState().set(loadVersions());
}

/** The saved file of a project (the open one: what the editor saved, not a draft). */
export function projectDoc(id: string): WorkflowFile | undefined {
  const r = projects.getState();
  if (id === r.current) {
    const st = editor().getState();
    return st.draft ? st.draft.base : st.doc;
  }
  return read<WorkflowFile>(slotKey(id));
}

/** Keeps the open project's name in the registry in step with its harness name. */
export function syncCurrentName(doc: WorkflowFile): void {
  const r = projects.getState();
  const cur = r.items.find((p) => p.id === r.current);
  if (cur && r.fresh) return saveRegistry({ current: r.current, items: r.items.map((p) => (p.id === r.current ? { ...p, name: doc.harness.name, updatedAt: Date.now() } : p)) });
  if (!cur || (cur.name === doc.harness.name && Date.now() - cur.updatedAt < 60_000)) return;
  saveRegistry({ current: r.current, items: r.items.map((p) => (p.id === r.current ? { ...p, name: doc.harness.name, updatedAt: Date.now() } : p)) });
}

/** An empty project: a harness, an empty Library, one workflow people start (core's new-workflow
 *  shape: Trigger → End, handing on the request). */
export function blankProject(name: string): WorkflowFile {
  const slug = slugify(name, 'project');
  const doc: WorkflowFile = {
    format: 'flowbench.workflow/v1',
    harness: { name: slug, version: '0.1.0', description: '' },
    library: { agents: [], skills: [], rules: [], artifacts: [], scripts: [] },
    workflows: [],
    root: 'main',
  };
  doc.workflows.push({ ...newWorkflow(doc, { id: 'main', name: 'Main', started: true, command: slug }), layout: newLayout() });
  return doc;
}

const refuseWhileDraft = (): boolean => {
  const st = editor().getState();
  if (!st.draft) return false;
  st.toast('Save or discard the open draft first.');
  return true;
};

/** Open another project: the open one is put in its slot, the other one loaded, at `route` (its home). */
export function openProject(id: string, route: Route = { screen: 'home' }): void {
  const r = projects.getState();
  if (id === r.current || refuseWhileDraft()) return;
  const next = read<WorkflowFile>(slotKey(id));
  if (!next) return editor().getState().toast('That project could not be read.');
  const st = editor().getState();
  write(slotKey(r.current), st.doc);
  saveRegistry({ current: id, items: r.items.map((p) => (p.id === r.current ? { ...p, updatedAt: Date.now() } : p)) });
  st.replace(next, true);
  openVersions(id, next);
  st.navigate(route);
}

/** A link into another project: open it there. A run's page draws from the run's own pinned
 *  definition, so while a draft is open here (a switch is refused) the run opens without the
 *  switch: its questions and gates stay answerable. */
export function openProjectAt(id: string, route: Route): void {
  const st = editor().getState();
  if (route.screen === 'run' && st.draft) return st.navigate(route);
  openProject(id, route);
}

/** Create a project and open it. */
export function createProject(name: string, doc: WorkflowFile = blankProject(name)): string {
  const r = projects.getState();
  if (refuseWhileDraft()) return r.current;
  const taken = r.items.map((p) => p.id);
  const id = uniqueName(slugify(name, 'project'), taken);
  write(slotKey(id), doc);
  saveRegistry({ current: r.current, items: [...r.items, { id, name: doc.harness.name, updatedAt: Date.now() }] });
  openProject(id);
  return id;
}

/** Delete a project that is not open; its file is kept under Versions. */
export function deleteProject(id: string): void {
  const r = projects.getState();
  if (id === r.current) return editor().getState().toast('Open another project before deleting this one.');
  const doc = read<WorkflowFile>(slotKey(id));
  write(slotKey(id), undefined);
  dropHistory(id);
  saveRegistry({ current: r.current, items: r.items.filter((p) => p.id !== id) });
  editor().getState().toast(`Deleted ${doc?.harness.name ?? 'the project'} and its versions.`);
}

/** What a project holds, for its card. */
export function projectStats(doc: WorkflowFile | undefined): { workflows: number; library: number; description: string } {
  if (!doc) return { workflows: 0, library: 0, description: '' };
  const L = doc.library;
  return { workflows: doc.workflows.length, library: L.agents.length + L.skills.length + L.rules.length + L.artifacts.length + L.scripts.length, description: doc.harness.description };
}

export type { Slug };
