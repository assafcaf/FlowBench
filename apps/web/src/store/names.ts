/**
 * The names blocks show in the app (ADR-0052): a block's own name when the person gave one, else
 * the name it gets from what it runs (core's `stepNames`). Nothing here stores a name.
 *
 * `namesOf` is for drawing: a doc is never changed after it is drawn (every edit makes a new
 * one), so its names are worked out once per doc. Inside an edit, where the draft changes as the
 * edit goes, use `nameNow`, which reads the doc as it is at that moment.
 */
import type { Slug, WorkflowFile } from '@flowbench/schema';
import { nestedPorts, stepName, stepNames, withStepNames } from '@flowbench/core';

const memo = new WeakMap<WorkflowFile, Map<Slug, Map<Slug, string>>>();

/** Every block's name in `doc`, by workflow id then step id. */
export function namesOf(doc: WorkflowFile): Map<Slug, Map<Slug, string>> {
  let m = memo.get(doc);
  if (!m) {
    m = stepNames(doc);
    memo.set(doc, m);
  }
  return m;
}

/** One block's name in a doc that is drawn (not being edited); the id for a block it doesn't have. */
export function nameOf(doc: WorkflowFile, wf: Slug, step: Slug): string {
  return namesOf(doc).get(wf)?.get(step) ?? step;
}

/** One block's name in a draft as an edit leaves it (no memo). */
export function nameNow(doc: WorkflowFile, wf: Slug, step: Slug): string {
  return stepName(doc, wf, step);
}

const shown = new WeakMap<WorkflowFile, WorkflowFile>();

/**
 * A doc as it is drawn: every block carries the name it shows, and every Workflow block the ports
 * it gets from the workflow it runs (ADR-0052), so code that draws or measures a block reads them
 * off the step. For docs that are only drawn or read (the canvas, a run's pinned version). Never
 * edit or save it: that would store derived facts as the person's own.
 */
export function asShown(doc: WorkflowFile): WorkflowFile {
  let d = shown.get(doc);
  if (!d) {
    const n = withStepNames(doc);
    d = {
      ...n,
      workflows: n.workflows.map((w) => ({
        ...w,
        steps: w.steps.map((s) => {
          if (s.kind !== 'workflow') return s;
          const p = nestedPorts(doc, s.workflow);
          return p ? { ...s, inputs: p.inputs, outputs: p.outputs } : s;
        }),
      })),
    };
    shown.set(doc, d);
  }
  return d;
}

const ran = new WeakMap<WorkflowFile, WeakMap<object, WorkflowFile>>();

/** What a run says about its blocks' names: the plan's names of every block (`names`), and its step rows. */
export interface RunNames {
  names?: Readonly<Record<string, string>>;
  steps: ReadonlyArray<{ key: string; name: string }>;
}

/**
 * A run's pinned workflow as the run shows it: every block carries the name the run's plan gave
 * it when the run was compiled (`run.names`, every block of every workflow the plan holds, copies'
 * workflows included), never one worked out again today, so a later change to naming never renames
 * an old run (ADR-0052, one source per fact: the plan, for anything about a run). A run imported
 * from before the plan named its blocks in its step rows. A block neither names shows its id: a
 * plan names every block of the version it pins, so that is a run from elsewhere (tested in
 * run-names.test.ts). Workflow blocks get their workflow's ports, as `asShown`. For drawing only.
 */
export function asRun(doc: WorkflowFile, run: RunNames): WorkflowFile {
  let byRun = ran.get(doc);
  if (!byRun) {
    byRun = new WeakMap();
    ran.set(doc, byRun);
  }
  let d = byRun.get(run);
  if (!d) {
    const named = new Map<string, string>([...run.steps.map((r): [string, string] => [r.key, r.name]), ...Object.entries(run.names ?? {})]);
    d = {
      ...doc,
      workflows: doc.workflows.map((w) => ({
        ...w,
        steps: w.steps.map((s) => {
          const name = named.get(`${w.id}.${s.id}`) ?? s.id;
          if (s.kind !== 'workflow') return { ...s, name };
          const p = nestedPorts(doc, s.workflow);
          return p ? { ...s, name, inputs: p.inputs, outputs: p.outputs } : { ...s, name };
        }),
      })),
    };
    byRun.set(run, d);
  }
  return d;
}
