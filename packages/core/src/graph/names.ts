/**
 * The name a block shows (ADR-0052: a reference is an id; names are shown, never copied).
 *
 * A block's own `name` is an optional override. Without one, the name comes from what the block
 * uses: a Workflow block shows its workflow's name, an agent step its agent, a script or check its
 * script, a gate what it decides on ("Approve plan"), a Trigger "Start" and an End "Done". Derived
 * names are unique in their workflow: a later block with the same derived name gets " 2", " 3"…,
 * counted in the workflow's step order (the order blocks were added), never by position, so adding
 * a block elsewhere never renames another. Overrides are never changed; a duplicate visible name is
 * reported by the validator (F30).
 *
 * The compiler resolves these names into the run plan; the engine and the run view read them from
 * there and never call this module (ADR-0007).
 */
import type { Slug, Step, Workflow } from '@flowbench/schema';
import { must } from '../fault.js';
import { DEFAULT_DECISIONS, decisionsOf, filePorts, type PortSource, type StepPorts } from './ports.js';

/** "code-reviewer" → "Code reviewer". */
export function titleCase(slug: string): string {
  const s = slug.replace(/[-_]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** What a gate decides on, in words: its first input's artifact type ("bug-report" → "bug report"). */
const words = (slug: string): string => slug.replace(/[-_]+/g, ' ').trim();

/** The name a block gets from what it uses, before numbering. `ports` are its effective ports. */
export function baseName(step: Step, file: PortSource, ports: StepPorts | undefined): string {
  switch (step.kind) {
    case 'trigger':
      return 'Start';
    case 'end':
      return 'Done';
    case 'agent':
      return step.agent ? titleCase(step.agent) : 'Agent step';
    case 'script':
      return step.script ? titleCase(step.script) : 'Script';
    case 'check':
      return step.script ? titleCase(step.script) : 'Check';
    case 'workflow':
      return file.workflows.find((w) => w.id === step.workflow)?.name ?? 'Workflow';
    case 'gate': {
      const what = ports?.inputs[0]?.artifact;
      const decisions = decisionsOf(step);
      const verb = decisions.some((d) => DEFAULT_DECISIONS.includes(d)) ? 'Approve' : 'Decide on';
      return what !== undefined ? `${verb} ${words(what)}` : verb === 'Approve' ? 'Approve' : 'Decide';
    }
  }
}

/** Every block's visible name in `wf`, by step id. `ports` are the workflow's effective ports. */
export function namesIn(wf: Workflow, file: PortSource, ports: Map<Slug, StepPorts> | undefined): Map<Slug, string> {
  const out = new Map<Slug, string>();
  const derived = new Set<string>();
  for (const s of wf.steps) {
    if (out.has(s.id)) continue;
    if (s.name !== undefined) {
      out.set(s.id, s.name);
      continue;
    }
    const base = baseName(s, file, ports?.get(s.id));
    let name = base;
    for (let n = 2; derived.has(name); n++) name = `${base} ${n}`; // ends: each pass adds one name, and there are at most wf.steps.length
    derived.add(name);
    out.set(s.id, name);
  }
  return out;
}

/** Every block's visible name in every workflow of `file`, by workflow id then step id. */
export function stepNames(file: PortSource): Map<Slug, Map<Slug, string>> {
  const ports = filePorts(file);
  const out = new Map<Slug, Map<Slug, string>>();
  for (const wf of file.workflows) if (!out.has(wf.id)) out.set(wf.id, namesIn(wf, file, ports.get(wf.id)));
  return out;
}

/** One block's visible name. Prefer `stepNames` when naming many blocks of one file. */
export function stepName(file: PortSource, wfId: Slug, stepId: Slug): string {
  const wf = file.workflows.find((w) => w.id === wfId);
  if (!wf) return stepId;
  return namesIn(wf, file, filePorts(file).get(wfId)).get(stepId) ?? stepId;
}

/**
 * A copy of `file` in which every block carries its visible name in `name`. For code that only
 * reads a file (the validator, the compiler, search): it names blocks once, at its entry, and then
 * reads `name`. Never store or edit the copy: that would turn derived names into overrides.
 */
export function withStepNames<T extends PortSource>(file: T): T {
  const names = stepNames(file);
  return {
    ...file,
    workflows: file.workflows.map((wf) => {
      const ns = names.get(wf.id);
      return { ...wf, steps: wf.steps.map((s) => ({ ...s, name: ns?.get(s.id) ?? s.name ?? s.id })) };
    }),
  };
}

/**
 * The migration of ADR-0052, run when a draft opens: drops what a block stored that is now derived.
 * - A block name equal to the name the block would show without it, so it follows what it uses
 *   from now on. A name the person chose (anything else) stays.
 * - The ports stored on a Workflow block whose workflow exists: they come from that workflow.
 * Edits `file` in place; returns how many names and how many port lists it dropped.
 */
export function adoptDerived(file: PortSource): { names: number; ports: number } {
  let ports = 0;
  for (const wf of file.workflows) {
    for (const s of wf.steps) {
      if (s.kind !== 'workflow' || !file.workflows.some((w) => w.id === s.workflow)) continue;
      if (s.inputs === undefined && s.outputs === undefined) continue;
      delete s.inputs;
      delete s.outputs;
      ports++;
    }
  }
  return { names: adoptDerivedNames(file), ports };
}

function adoptDerivedNames(file: PortSource): number {
  let dropped = 0;
  const all = filePorts(file);
  for (const wf of file.workflows) {
    const wp = all.get(wf.id);
    for (const s of wf.steps) {
      if (s.name === undefined) continue;
      const before = namesIn(wf, file, wp);
      const { name: _own, ...bare } = s;
      const after = namesIn({ ...wf, steps: wf.steps.map((x) => (x === s ? bare : x)) }, file, wp);
      // Dropped only when no block, this one or another, shows a different name for it.
      if (![...before].every(([id, n]) => after.get(id) === n)) continue;
      delete s.name;
      dropped++;
    }
  }
  return dropped;
}

/** The name of a block in a file named by `withStepNames` (the validator's and the compiler's
 *  view). A block without one there is a fault: that code was handed an unnamed file. */
export function shownName(step: Step): string {
  return must(step.name, `the name withStepNames gives block "${step.id}"`);
}
