/**
 * "Move to its own workflow": the fix for C26 (a workflow with more than one Trigger). Each
 * extra Trigger, with the steps only it reaches, becomes its own started workflow (core's
 * splitWorkflow; the Trigger keeps its slash command). It goes through the ✎ Edit draft, like any
 * change: the draft opens if it is not open, and Update keeps it.
 */
import { nameNow } from './names';
import { splitWorkflow, type SplitResult } from '@flowbench/core';
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { editor } from './editor';
import { wfOf } from './ops';

export interface SplitSummary {
  workflows: Array<{ id: Slug; name: string; command?: string; moved: number }>;
  /** Blocks both flows used that stay in the original (the moved flow lost its wires into them). */
  shared: string[];
  cut: number;
}

/** Split `triggers` (default: every Trigger after the first) out of `wfId`. Pure. */
export function splitTriggers(doc: WorkflowFile, wfId: Slug, triggers?: Slug[]): { doc: WorkflowFile; summary: SplitSummary } {
  const wf = wfOf(doc, wfId);
  const all = (wf?.steps ?? []).filter((s) => s.kind === 'trigger').map((s) => s.id);
  const which = triggers ?? all.slice(1);
  let cur = doc;
  const summary: SplitSummary = { workflows: [], shared: [], cut: 0 };
  for (const t of which) {
    if ((wfOf(cur, wfId)?.steps ?? []).filter((s) => s.kind === 'trigger').length < 2) break;
    const r: SplitResult = splitWorkflow(cur, wfId, t);
    cur = r.file;
    const nw = wfOf(cur, r.workflow)!;
    const trig = nw.steps.find((s) => s.id === t);
    summary.workflows.push({ id: r.workflow, name: nw.name, ...(trig?.kind === 'trigger' && trig.on !== 'called' ? { command: trig.command ?? trig.id } : {}), moved: r.moved.length });
    const orig = wfOf(cur, wfId);
    for (const s of r.shared) {
      const name = orig?.steps.some((x) => x.id === s) ? nameNow(cur, wfId, s) : s;
      if (!summary.shared.includes(name)) summary.shared.push(name);
    }
    summary.cut += r.cut.length;
  }
  return { doc: cur, summary };
}

export function summaryText(s: SplitSummary, from: string): string {
  const made = s.workflows.map((w) => `"${w.name}"${w.command ? ` (/${w.command})` : ''}, ${w.moved} block${w.moved === 1 ? '' : 's'}`).join('; ');
  const kept = s.shared.length ? ` ${s.shared.map((n) => `"${n}"`).join(', ')} stayed in "${from}" because both flows used ${s.shared.length > 1 ? 'them' : 'it'}; ${s.cut} connection${s.cut === 1 ? '' : 's'} into ${s.shared.length > 1 ? 'them were' : 'it was'} dropped from the moved flow.` : s.cut ? ` ${s.cut} connection${s.cut === 1 ? '' : 's'} between the two were dropped.` : '';
  return `Moved into its own workflow: ${made}.${kept} Save version keeps it.`;
}

/** The editor action: open the draft if needed, split, and say what happened. */
export function moveToOwnWorkflow(wfId: Slug, triggers?: Slug[]): void {
  const st = editor().getState();
  if (!st.draft) st.startDraft();
  const from = wfOf(st.doc, wfId)?.name ?? wfId;
  let summary: SplitSummary | undefined;
  try {
    const r = splitTriggers(editor().getState().doc, wfId, triggers);
    summary = r.summary;
    editor().getState().edit((d) => {
      Object.assign(d, r.doc);
    });
  } catch (e) {
    return st.toast((e as Error).message);
  }
  if (summary?.workflows.length) st.toast(summaryText(summary, from), true);
}
