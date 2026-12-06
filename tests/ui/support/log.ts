/**
 * A run's event log as the person's own browser session reads it from the Gateway, and the neutral
 * oracle's verdict on it (`@flowbench/testkit` `checkRun`): what was defined is what executed. The
 * page objects never call the API (they act as a person); this file only reads facts, like
 * repo.ts reads git.
 */
import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { checkRun, explain, type OracleReport } from '@flowbench/testkit';
import type { RunPlanContract } from '@flowbench/contracts';
import type { App } from './app.js';

/** One event of the log, as stored: `seq`, `type` and the event's own fields. */
export interface Ev {
  seq: number;
  type: string;
  [k: string]: unknown;
}

function isEv(v: unknown): v is Ev {
  return typeof v === 'object' && v !== null && 'seq' in v && typeof v.seq === 'number' && 'type' in v && typeof v.type === 'string';
}

/** The page size the Gateway serves at most (ENGINE_API_LIMITS.page is larger; a smaller page only costs requests). */
const PAGE = 200;
/** A run in these tests writes far fewer events; more is a runaway the test must name (R5). */
const MAX_EVENTS = 20_000;

/** Every event of `runId` so far, in order, through the person's session. */
export async function events(app: App, runId: string): Promise<Ev[]> {
  const out: Ev[] = [];
  for (;;) {
    const after = out.at(-1)?.seq ?? 0;
    const r = await app.page.request.get(`${app.base}__flowbench/gateway/v1/runs/${encodeURIComponent(runId)}/events?after=${String(after)}&limit=${String(PAGE)}`, { headers: { 'flowbench-client': 'web' } });
    if (!r.ok()) throw new Error(`Reading the events of ${runId} after ${String(after)}: HTTP ${String(r.status())} ${await r.text()}`);
    const body: unknown = await r.json();
    const list: unknown = typeof body === 'object' && body !== null && 'events' in body ? body.events : undefined;
    if (!Array.isArray(list)) throw new Error(`The events page of ${runId} has no events list: ${JSON.stringify(body).slice(0, 300)}`);
    const page = list.filter(isEv);
    if (page.length !== list.length) throw new Error(`The events page of ${runId} holds an entry that is not an event.`);
    out.push(...page);
    if (page.length < PAGE) return out;
    if (out.length > MAX_EVENTS) throw new Error(`${runId} has more than ${String(MAX_EVENTS)} events: a runaway run.`);
  }
}

/** The plan the run is pinned to, from its RunStarted. */
export function planOf(evs: readonly Ev[]): RunPlanContract {
  const s = evs.find((e) => e.type === 'RunStarted');
  if (s === undefined) throw new Error('The log has no RunStarted.');
  // proven by the oracle against the contract before it reads anything else (R4)
  return s['plan'] as RunPlanContract;
}

/** The oracle's report on the run, with the workflow file it was published from. */
export function judge(evs: readonly Ev[], workflowFile: string): OracleReport {
  return checkRun({ events: evs, plan: planOf(evs), definition: JSON.parse(readFileSync(workflowFile, 'utf8')) as unknown });
}

/** Fails with the oracle's own words when the run broke any guarantee. */
export function expectFaithful(evs: readonly Ev[], workflowFile: string): OracleReport {
  const r = judge(evs, workflowFile);
  if (r.violations.length > 0) throw new Error(`The run broke the engine's guarantees:\n${explain(r.violations, 20)}`);
  return r;
}

/** The instances in the order they finished (InstanceDone). */
export const doneOrder = (evs: readonly Ev[]): string[] => evs.filter((e) => e.type === 'InstanceDone').map((e) => String(e['inst']));

/** The seq of the first event of `type` for `inst`, or Infinity when there is none. */
export function firstSeq(evs: readonly Ev[], type: string, inst: string): number {
  return evs.find((e) => e.type === type && e['inst'] === inst)?.seq ?? Number.POSITIVE_INFINITY;
}

/** Every event of a type. */
export const ofType = (evs: readonly Ev[], type: string): Ev[] => evs.filter((e) => e.type === type);

/** The text of the run's own file `path` (relative to its files folder), through the person's session. */
export async function runFile(app: App, runId: string, path: string): Promise<string> {
  const r = await app.page.request.get(`${app.base}__flowbench/gateway/v1/runs/${encodeURIComponent(runId)}/files?path=${encodeURIComponent(path)}`, { headers: { 'flowbench-client': 'web' } });
  if (!r.ok()) throw new Error(`Reading ${path} of ${runId}: HTTP ${String(r.status())} ${await r.text()}`);
  const body: unknown = await r.json();
  if (typeof body !== 'object' || body === null || !('kind' in body) || body.kind !== 'file' || !('text' in body) || typeof body.text !== 'string') throw new Error(`${path} of ${runId} is not a file: ${JSON.stringify(body).slice(0, 200)}`);
  return body.text;
}

/**
 * The most turns of instances matching `inst` that were at work at once, by the log: a turn is at
 * work from its EffectStarted to its EffectDone or EffectFailed (or the run's Stopped). This is the
 * engine's own record, so a turn that ends without writing anything still ends here.
 */
export function maxTurnsAtOnce(evs: readonly Ev[], inst: RegExp): number {
  const turns = new Map<string, string>();
  for (const e of evs) if (e.type === 'EffectRequested' && typeof e['inst'] === 'string' && inst.test(e['inst']) && (e['input'] as { kind?: string } | undefined)?.kind === 'turn') turns.set(String(e['id']), e['inst']);
  let most = 0;
  const open = new Set<string>();
  for (const e of evs) {
    const id = String(e['id']);
    if (e.type === 'EffectStarted' && turns.has(id)) {
      open.add(id);
      most = Math.max(most, open.size);
    } else if ((e.type === 'EffectDone' || e.type === 'EffectFailed') && open.has(id)) open.delete(id);
    else if (e.type === 'Stopped') open.clear();
  }
  return most;
}

/**
 * ADR-0049: no absolute path an agent sees shares a segment with a plan path (`.work/runs/<run>/…`):
 * neither the run's id nor a `runs` folder is in any session's cwd or allowed folders, outside the
 * `.work/runs/<run>` the plan itself names (real agents spliced the two where they met).
 */
export function expectNoSharedSegment(folders: readonly string[], runId: string): void {
  expect(folders.length).toBeGreaterThan(0);
  for (const f of folders) {
    const outside = f.replace(/\\/g, '/').split('/.work/runs/')[0] ?? f;
    expect(outside, `${f} shows the run's id or a runs folder`).not.toMatch(new RegExp(`(^|/)(runs|${runId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(/|$)`));
  }
}
