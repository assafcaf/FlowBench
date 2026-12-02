/**
 * The compiler, reached across a boundary. `@flowbench/core` is not under the engineering standard
 * yet (docs/engineering-standard.md: older code joins when it moves behind a contract), so the test
 * kit does not compile its source under the strict settings. It loads it at run time and proves what
 * comes back against the contract (R4): a run plan must pass `checkRunPlan`, and diagnostics must
 * have the shape below. Assumption T2 in docs/assumptions.md.
 */
import { checkRunPlan, type RunPlanContract } from '@flowbench/contracts';

/** One finding of the validator, as the compiler reports it. */
export interface Diagnostic {
  level: string;
  message: string;
  rule?: string;
}

/** A workflow file compiled to the plan a run is pinned to. */
export interface CompiledPlan {
  plan: RunPlanContract;
  /** The root workflow the run starts with. */
  workflow: string;
}

export type CompileResult = { ok: true; value: CompiledPlan } | { ok: false; diagnostics: Diagnostic[] };
export type Compiler = (definition: unknown) => CompileResult;

const CORE = '@flowbench/core';

/**
 * Load the compiler once and hand back a synchronous compile function. Loading is asynchronous (a
 * dynamic import across the boundary); compiling is not, so a test module can `await compiler()` at
 * its top and compile in describe blocks.
 */
export async function compiler(): Promise<Compiler> {
  const m: unknown = await import(/* @vite-ignore */ CORE);
  if (!isRecord(m)) throw new Error(`${CORE} did not load as a module`);
  const runPlan: unknown = m['runPlan'];
  if (typeof runPlan !== 'function') throw new Error(`${CORE} has no runPlan function`);
  return (definition) => {
    const out: unknown = Reflect.apply(runPlan, undefined, [definition]);
    if (!isRecord(out) || typeof out['ok'] !== 'boolean') throw new Error('the compiler answered something that is not a compile result');
    if (!out['ok']) return { ok: false, diagnostics: diagnostics(out['diagnostics']) };
    const raw = out['plan'];
    const workflow = rootOf(raw);
    const proven = checkRunPlan(raw, workflow);
    if (!proven.ok) throw new Error(`the compiler made a plan the contract refuses: ${proven.error.message}`);
    return { ok: true, value: { plan: proven.value, workflow } };
  };
}

/** The workflow a plan starts with: its first entry, or else the workflow marked as the root. */
function rootOf(plan: unknown): string {
  if (!isRecord(plan)) throw new Error('the compiler made a plan that is not an object');
  const entries = plan['entries'];
  if (Array.isArray(entries)) {
    const first: unknown = entries[0];
    if (isRecord(first) && typeof first['workflow'] === 'string') return first['workflow'];
  }
  const wfs = plan['workflows'];
  if (isRecord(wfs)) for (const [id, w] of Object.entries(wfs)) if (isRecord(w) && w['isRoot'] === true) return id;
  throw new Error('the compiler made a plan with no entry and no root workflow');
}

function diagnostics(v: unknown): Diagnostic[] {
  if (!Array.isArray(v)) throw new Error('the compiler failed without saying why (no diagnostics)');
  return v.map((d: unknown) => {
    if (!isRecord(d) || typeof d['level'] !== 'string' || typeof d['message'] !== 'string') throw new Error(`a diagnostic without a level or a message: ${JSON.stringify(d).slice(0, 80)}`);
    return { level: d['level'], message: d['message'], ...(typeof d['rule'] === 'string' ? { rule: d['rule'] } : {}) };
  });
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
