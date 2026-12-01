/**
 * What the finder searches: the open project's workflows, as on screen (a draft included). The
 * catalogue of every project, at its newest saved version (what Run runs), goes to the local server so
 * MCP clients (find_workflow) search the same workflows; that push is quiet and best effort.
 */
import { readJson } from '../storage';
import type { WorkflowFile } from '@flowbench/schema';
import { entriesOf, type SearchEntry } from '@flowbench/core';
import { editor } from '../store/editor';
import { projectDoc, projects } from '../store/projects';
import { exampleDoc, versionsKey, type SavedVersion } from '../store/persist';
import { versions } from '../store/versions';
import { claudeStatus } from '../claude/client';
import { BASE, JSON_HEADERS } from '../server/http';

/** The open project's workflows as search entries (keys `<project>/<workflow>`), as on screen
 *  (a draft included). Find never shows another project's workflows (assaf, 2026-11-30). */
export function catalogEntries(): SearchEntry[] {
  const r = projects.getState();
  const doc = editor().getState().doc;
  const p = r.items.find((x) => x.id === r.current);
  return entriesOf(doc, { prefix: `${r.current}/`, project: { id: r.current, name: doc.harness.name || p?.name || r.current } });
}

function savedVersions(id: string): SavedVersion[] {
  if (id === projects.getState().current) return versions.getState().list;
  const v = readJson<SavedVersion[]>(versionsKey(id), []);
  return Array.isArray(v) ? v : [];
}

/** What the server keeps: each project at its newest saved version (else its saved file). */
export function catalogPayload(): Array<{ id: string; name: string; version?: number; doc: WorkflowFile }> {
  return projects.getState().items.flatMap((p) => {
    const v = savedVersions(p.id)[0];
    const doc = v?.doc ?? projectDoc(p.id);
    return doc ? [{ id: p.id, name: doc.harness.name || p.name, ...(v ? { version: v.n } : {}), doc }] : [];
  });
}

/** This browser holds only what it was born with: the sample project, never saved or changed (a
 *  browser with empty storage). Its list must not replace the one the server keeps from a browser
 *  someone works in; the server refuses it when it already has projects. Profiles made before the
 *  `fresh` mark are recognised by content: one project, one version, the untouched sample. */
export function untouched(): boolean {
  const r = projects.getState();
  if (r.fresh) return true;
  if (r.items.length !== 1 || savedVersions(r.items[0].id).length > 1) return false;
  return JSON.stringify(projectDoc(r.items[0].id)) === JSON.stringify(exampleDoc());
}

let timer: ReturnType<typeof setTimeout> | undefined;
let last = '';
/** Whether the local server is there (asked once: a static build has none, and a PUT would 404). */
let server: Promise<boolean> | undefined;
async function push(): Promise<void> {
  server ??= claudeStatus().then((s) => s.available);
  if (!(await server)) return;
  const body = JSON.stringify({ projects: catalogPayload(), ...(untouched() ? { fresh: true } : {}) });
  if (body === last) return;
  try {
    const r = await fetch(`${BASE}/catalog`, { method: 'PUT', headers: JSON_HEADERS, body });
    // 409: the server kept its own list over this browser's untouched sample; asking again won't change that.
    if (r.ok || r.status === 409) last = body;
  } catch {
    /* no local server (a static build): nothing to keep in step */
  }
}

/** Keep the server's catalogue in step: on load, then after saves, version changes and switches. */
export function startCatalogSync(delay = 1500): () => void {
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void push(), delay);
  };
  later();
  const a = versions.subscribe(later);
  const b = projects.subscribe(later);
  const c = editor().subscribe((s, p) => s.doc !== p.doc && !s.draft && later());
  return () => {
    clearTimeout(timer);
    a();
    b();
    c();
  };
}
