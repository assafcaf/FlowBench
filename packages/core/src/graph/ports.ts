/**
 * Effective ports of a step: authored ports, plus the fixed ports of kind-fixed blocks
 * (check `in → pass, fail`; gate decisions), typed as types.ts describes.
 */
import type { Library, Port, PortName, Slug, Step, Workflow } from '@flowbench/schema';

export const DEFAULT_DECISIONS: readonly Slug[] = ['approve', 'reject'];
export const CHECK_IN = 'in';
export const CHECK_PASS = 'pass';
export const CHECK_FAIL = 'fail';
/** Artifact type a check's `fail` port carries when the Library has it. */
export const REPORT_ARTIFACT = 'report';

export interface EffectivePort {
  name: PortName;
  artifact?: Slug;
  /** Inputs only; default true. */
  required: boolean;
  /** Set by the block kind (check ports, gate decisions), not authored. */
  fixed: boolean;
}

export interface StepPorts {
  inputs: EffectivePort[];
  outputs: EffectivePort[];
}

const authored = (ports: Port[] | undefined, isInput: boolean): EffectivePort[] =>
  (ports ?? []).map((p) => ({
    name: p.name,
    ...(p.artifact !== undefined ? { artifact: p.artifact } : {}),
    required: isInput ? p.required !== false : false,
    fixed: false,
  }));

export function decisionsOf(step: Step): Slug[] {
  return step.kind === 'gate' ? [...(step.decisions ?? DEFAULT_DECISIONS)] : [];
}

/**
 * Resolves every step's ports in one workflow. A check's `in` (and so `pass`) takes the
 * artifact of the first connection into `in`; a gate's decisions take its first input's
 * artifact; a check's `fail` carries "report" when the Library has that artifact type.
 */
export function workflowPorts(wf: Workflow, library: Pick<Library, 'artifacts'>): Map<Slug, StepPorts> {
  const byId = new Map<Slug, Step>();
  for (const s of wf.steps) if (!byId.has(s.id)) byId.set(s.id, s);
  const hasReport = library.artifacts.some((a) => a.name === REPORT_ARTIFACT);
  const out = new Map<Slug, StepPorts>();
  const resolving = new Set<Slug>();

  const resolve = (id: Slug): StepPorts | undefined => {
    const step = byId.get(id);
    if (!step) return undefined;
    const done = out.get(id);
    if (done) return done;
    if (resolving.has(id)) return undefined; // a check fed by itself: leave untyped
    resolving.add(id);
    let ports: StepPorts;
    if (step.kind === 'check') {
      let inType: Slug | undefined;
      const feed = wf.connections.find(
        (c) => c.to.step === id && c.to.port === CHECK_IN && c.kind !== 'loop' && c.kind !== 'after' && c.from.port,
      );
      if (feed) inType = resolve(feed.from.step)?.outputs.find((p) => p.name === feed.from.port)?.artifact;
      const typed = (name: PortName, artifact: Slug | undefined, required: boolean): EffectivePort => ({
        name,
        ...(artifact !== undefined ? { artifact } : {}),
        required,
        fixed: true,
      });
      ports = {
        inputs: [typed(CHECK_IN, inType, true)],
        outputs: [typed(CHECK_PASS, inType, false), typed(CHECK_FAIL, hasReport ? REPORT_ARTIFACT : undefined, false)],
      };
    } else if (step.kind === 'gate') {
      const inputs = authored(step.inputs, true);
      const art = inputs[0]?.artifact;
      ports = {
        inputs,
        outputs: decisionsOf(step).map((d) => ({ name: d, ...(art !== undefined ? { artifact: art } : {}), required: false, fixed: true })),
      };
    } else {
      ports = { inputs: authored(step.inputs, true), outputs: authored(step.outputs, false) };
    }
    resolving.delete(id);
    out.set(id, ports);
    return ports;
  };

  for (const s of wf.steps) resolve(s.id);
  return out;
}
