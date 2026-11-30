/** The last dress plan worked out for a project (Dress records it; the project home shows it).
 *  Per project, in this browser only: the plan is a dry run, nothing was written. A plan on the
 *  sample repo is a demo, not the project's state, so it is never recorded (DX F3). */
import type { DressPlan } from '@flowbench/schema';

export interface DressRecord {
  at: number;
  /** Where the plan came from: a folder name, "Sample repo" or "Pasted plan". */
  where: string;
  hash: string;
  version: string;
  summary: DressPlan['summary'];
  blockers: number;
}

const SAMPLE = 'Sample repo';
const key = (project: string) => `flowbench.dress.${project}.v1`;

export function readDress(project: string): DressRecord | undefined {
  try {
    const raw = localStorage.getItem(key(project));
    const r = raw ? (JSON.parse(raw) as DressRecord) : undefined;
    return r && typeof r.at === 'number' && r.summary && r.where !== SAMPLE ? r : undefined;
  } catch {
    return undefined;
  }
}

export function recordDress(project: string, plan: DressPlan, where: string, at = Date.now()): void {
  if (where === SAMPLE) return;
  const r: DressRecord = { at, where, hash: plan.harness.hash, version: plan.harness.version, summary: plan.summary, blockers: plan.blockers.length };
  try {
    localStorage.setItem(key(project), JSON.stringify(r));
  } catch {
    /* a convenience */
  }
}
