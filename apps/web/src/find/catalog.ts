/**
 * What the finder searches: the open project's workflows, as on screen (a draft included). Every
 * project at its newest version is the Registry's `catalog.list` (MCP find_workflow reads it there);
 * the browser no longer pushes a catalogue.
 */
import { entriesOf, type SearchEntry } from '@flowbench/core';
import { editor } from '../store/editor';
import { projects } from '../store/projects';

/** The open project's workflows as search entries (keys `<project>/<workflow>`), as on screen
 *  (a draft included). Find never shows another project's workflows (assaf, 2026-11-30). */
export function catalogEntries(): SearchEntry[] {
  const r = projects.getState();
  const doc = editor().getState().doc;
  const p = r.items.find((x) => x.id === r.current);
  return entriesOf(doc, { prefix: `${r.current}/`, project: { id: r.current, name: doc.harness.name || p?.name || r.current } });
}
