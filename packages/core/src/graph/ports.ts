/**
 * Effective ports of a step (ADR-0052: derived facts are computed, never stored). One function,
 * `workflowPorts`, gives every step's ports and their types, and every screen and check reads it:
 *
 * - authored ports, as the person wrote them;
 * - the fixed ports of kind-fixed blocks (a check's `in → pass, fail`; a gate's decisions);
 * - a Workflow block's ports, from the workflow it runs (its Trigger's outputs in, its Ends' inputs out);
 * - an input with no type takes the type of the wires that feed it (handoff, dispatch, message;
 *   never loop or after) when they agree. When they disagree it stays untyped and the port names
 *   the wires (`conflict`), for the validator to report: one is never picked silently.
 */
import type { Connection, ConnectionKind, Library, Port, PortName, Slug, Step, Workflow, WorkflowFile } from '@flowbench/schema';

export const DEFAULT_DECISIONS: readonly Slug[] = ['approve', 'reject'];
export const CHECK_IN = 'in';
export const CHECK_PASS = 'pass';
export const CHECK_FAIL = 'fail';
/** Artifact type a check's `fail` port carries when the Library has it. */
export const REPORT_ARTIFACT = 'report';
/** Wires whose artifact types an untyped input takes: the waking wires that carry an artifact. */
export const TYPING_KINDS: readonly ConnectionKind[] = ['handoff', 'dispatch', 'message'];

export interface EffectivePort {
  name: PortName;
  artifact?: Slug;
  /** Inputs only; default true. */
  required: boolean;
  /** Set by the block kind (check ports, gate decisions, a Workflow block's ports), not authored. */
  fixed: boolean;
  /** The type was taken from the wires feeding this input, not written on the port. */
  derived?: true;
  /** The wires feeding this untyped input carry different types: their ids, in workflow order. */
  conflict?: Slug[];
}

export interface StepPorts {
  inputs: EffectivePort[];
  outputs: EffectivePort[];
}

/** What the derivation reads: the Library's artifact types and the workflows Workflow blocks run. */
export type PortSource = Pick<WorkflowFile, 'workflows'> & { library: Pick<Library, 'artifacts'> };

export function decisionsOf(step: Step): Slug[] {
  return step.kind === 'gate' ? [...(step.decisions ?? DEFAULT_DECISIONS)] : [];
}

const port = (name: PortName, artifact: Slug | undefined, required: boolean, fixed: boolean): EffectivePort => ({
  name,
  ...(artifact !== undefined ? { artifact } : {}),
  required,
  fixed,
});

/** Every step's ports in `wf`. `file` gives the Library and the workflows Workflow blocks run. */
export function workflowPorts(wf: Workflow, file: PortSource): Map<Slug, StepPorts> {
  return new Resolver(file).workflow(wf);
}

/** The ports a Workflow block running `id` has: its Trigger's outputs in, its Ends' inputs out.
 *  Undefined when `file` has no such workflow. */
export function callPorts(file: PortSource, id: Slug): StepPorts | undefined {
  return new Resolver(file).nested(id);
}

/** Every step's ports in every workflow of `file` (the first workflow of each id), by workflow id. */
export function filePorts(file: PortSource): Map<Slug, Map<Slug, StepPorts>> {
  const r = new Resolver(file);
  const out = new Map<Slug, Map<Slug, StepPorts>>();
  for (const wf of file.workflows) if (!out.has(wf.id)) out.set(wf.id, r.workflow(wf));
  return out;
}

/**
 * Resolves ports across a file: one memo per workflow, so a Workflow block's ports come from the
 * resolved ports of the workflow it runs. A workflow that runs itself (directly or through others)
 * is cut where it re-enters: that block's ports come from what is written on it.
 */
class Resolver {
  private readonly byWf = new Map<Slug, Map<Slug, StepPorts>>();
  private readonly open = new Set<Slug>();
  private readonly hasReport: boolean;

  constructor(private readonly file: PortSource) {
    this.hasReport = file.library.artifacts.some((a) => a.name === REPORT_ARTIFACT);
  }

  workflow(wf: Workflow): Map<Slug, StepPorts> {
    const done = this.byWf.get(wf.id);
    if (done) return done;
    const out = new Map<Slug, StepPorts>();
    this.byWf.set(wf.id, out);
    this.open.add(wf.id);
    const byId = new Map<Slug, Step>();
    for (const s of wf.steps) if (!byId.has(s.id)) byId.set(s.id, s);
    const resolving = new Set<Slug>();

    const resolve = (id: Slug): StepPorts | undefined => {
      const step = byId.get(id);
      if (!step) return undefined;
      const known = out.get(id);
      if (known) return known;
      if (resolving.has(id)) return undefined; // fed by itself: the feed reads as untyped
      resolving.add(id);
      const ports = this.step(wf, step, resolve);
      resolving.delete(id);
      out.set(id, ports);
      return ports;
    };

    for (const s of wf.steps) resolve(s.id);
    this.open.delete(wf.id);
    return out;
  }

  private step(wf: Workflow, step: Step, resolve: (id: Slug) => StepPorts | undefined): StepPorts {
    const typed = (p: EffectivePort): EffectivePort => (p.artifact !== undefined ? p : { ...p, ...feedType(wf, step.id, p.name, resolve) });
    switch (step.kind) {
      case 'check': {
        const input = typed(port(CHECK_IN, undefined, true, true));
        return {
          inputs: [input],
          outputs: [port(CHECK_PASS, input.artifact, false, true), port(CHECK_FAIL, this.hasReport ? REPORT_ARTIFACT : undefined, false, true)],
        };
      }
      case 'gate': {
        const inputs = authored(step.inputs, true).map(typed);
        const art = inputs[0]?.artifact;
        return { inputs, outputs: decisionsOf(step).map((d) => port(d, art, false, true)) };
      }
      case 'workflow': {
        const nested = this.nested(step.workflow);
        if (!nested) return { inputs: authored(step.inputs, true).map(typed), outputs: authored(step.outputs, false) };
        return { inputs: nested.inputs.map((p) => typed({ ...p, fixed: true })), outputs: nested.outputs.map((p) => ({ ...p, fixed: true })) };
      }
      case 'trigger':
      case 'agent':
      case 'script':
      case 'end':
        return { inputs: authored(step.inputs, true).map(typed), outputs: authored(step.outputs, false) };
    }
  }

  /** A nested workflow's ports as its caller sees them: its Trigger's outputs in, its Ends' inputs
   *  out (one port per name, the first End's type). Undefined when it is missing or re-entered. */
  nested(id: Slug): StepPorts | undefined {
    const wf = this.file.workflows.find((w) => w.id === id);
    if (!wf || this.open.has(id)) return undefined;
    const ports = this.workflow(wf);
    const trigger = wf.steps.find((s) => s.kind === 'trigger');
    const inputs = (trigger ? (ports.get(trigger.id)?.outputs ?? []) : []).map((p) => port(p.name, p.artifact, true, true));
    const outputs: EffectivePort[] = [];
    for (const s of wf.steps) {
      if (s.kind !== 'end') continue;
      for (const p of ports.get(s.id)?.inputs ?? []) if (!outputs.some((o) => o.name === p.name)) outputs.push(port(p.name, p.artifact, false, true));
    }
    return { inputs, outputs };
  }
}

const authored = (ports: Port[] | undefined, isInput: boolean): EffectivePort[] =>
  (ports ?? []).map((p) => port(p.name, p.artifact, isInput ? p.required !== false : false, false));

/** The type the typing wires into `step.port` agree on, or the wires when they disagree. */
function feedType(wf: Workflow, step: Slug, name: PortName, resolve: (id: Slug) => StepPorts | undefined): Pick<EffectivePort, 'artifact' | 'derived' | 'conflict'> {
  const feeds: Array<{ c: Connection; art: Slug }> = [];
  for (const c of wf.connections) {
    if (c.to.step !== step || c.to.port !== name || !TYPING_KINDS.includes(c.kind) || !c.from.port) continue;
    const art = resolve(c.from.step)?.outputs.find((p) => p.name === c.from.port)?.artifact;
    if (art !== undefined) feeds.push({ c, art });
  }
  const first = feeds[0];
  if (!first) return {};
  if (feeds.every((f) => f.art === first.art)) return { artifact: first.art, derived: true };
  return { conflict: feeds.map((f) => f.c.id) };
}
