/**
 * ADR-0059 amendment 1: the run files a continued run carries from the run it continues. A carried
 * step is recorded as done and never run again (`InstanceCarried`), so the files it wrote in the old
 * run's folder must be in the new run's folder before any step reads them. This answers which files
 * those are, from the old run's own log, each with what the log recorded of it:
 * - `hash`: the content hash a worker read when the step wrote it (a turn's watched files; since
 *   ADR-0059 amendment 1 also a script's stdout and report, a run-files copy, a gather);
 * - `text`: the text the engine wrote there (a trigger's start inputs, a copy's own item list);
 * - neither: the log names the file but recorded nothing of it (a log written before), so the file
 *   must be there and is carried as it is.
 * A carried block or copy carries everything inside it. Only the old run's own files
 * (`.work/runs/<run>/…`) are carried: anything else a step wrote is in the commit the new run starts from.
 */
import type { EffectInput, EffectResult, EngineEvent, InstanceId } from '@flowbench/contracts';
import { opened, parseInst, scopeChain } from './ids.js';

export interface CarriedFile {
  /** Its path inside the old run's files folder (and the new run's): `<rel>` of `.work/runs/<run>/<rel>`. */
  rel: string;
  /** The step that wrote it, by name, for words. */
  by: string;
  hash?: string;
  text?: string;
}

/** The files the carried instances `carry` wrote in the run `events` is the log of, last write of each path first come. */
export function carriedFiles(events: readonly EngineEvent[], carry: readonly InstanceId[]): CarriedFile[] {
  const start = events.find((e) => e.type === 'RunStarted');
  if (start?.type !== 'RunStarted') return [];
  const own = `.work/runs/${start.runId}/`;
  const roots = new Set(carry);
  const inside = new Set(carry.map((c) => opened(c)));
  const covered = (inst: InstanceId): boolean => roots.has(inst) || scopeChain(parseInst(inst).scope).some((sc) => inside.has(sc));
  // which workflow each scope runs, for the step's name
  const wfOf = new Map<string, string>([[start.workflow, start.workflow]]);
  for (const e of events) if (e.type === 'ScopeOpened') wfOf.set(e.scope, e.workflow);
  const nameOf = (inst: InstanceId): string => {
    const p = parseInst(inst);
    const wf = wfOf.get(p.scope);
    return (wf !== undefined ? start.plan.workflows[wf]?.steps[p.step]?.name : undefined) ?? p.step;
  };
  const asked = new Map<string, { inst: InstanceId; input: EffectInput }>();
  const files = new Map<string, CarriedFile>();
  const put = (path: string, inst: InstanceId, fact: { hash?: string; text?: string }): void => {
    const norm = path.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!norm.startsWith(own)) return;
    const rel = norm.slice(own.length);
    if (rel === '') return;
    files.delete(rel);
    files.set(rel, { rel, by: nameOf(inst), ...fact });
  };
  for (const e of events) {
    if (e.type === 'EffectRequested' && e.inst !== undefined && covered(e.inst)) asked.set(e.id, { inst: e.inst, input: e.input });
    if (e.type !== 'EffectDone') continue;
    const a = asked.get(e.id);
    if (a === undefined) continue;
    wrote(a.input, e.result, own, (path, fact) => {
      put(path, a.inst, fact);
    });
  }
  return [...files.values()];
}

/** What one effect of a carried step wrote, as its request and its result record it. */
function wrote(input: EffectInput, r: EffectResult, own: string, put: (path: string, fact: { hash?: string; text?: string }) => void): void {
  const recorded = (hashes: Record<string, string | null>): void => {
    for (const [path, hash] of Object.entries(hashes)) if (hash !== null) put(path, { hash });
  };
  if (input.kind === 'turn' && r.kind === 'turn') {
    recorded(r.hashes);
    return;
  }
  if (input.kind === 'script' && r.kind === 'script') {
    if (r.hashes !== undefined) {
      recorded(r.hashes);
      return;
    }
    for (const p of [input.stdout, input.report]) if (p !== undefined) put(p, {});
    return;
  }
  if (input.kind === 'files' && r.kind === 'files') {
    if (r.hashes !== undefined) {
      recorded(r.hashes);
      return;
    }
    for (const c of input.copy) put(c.to, {});
    for (const w of input.write) put(w.to, { text: w.text });
    return;
  }
  if (input.kind === 'gather' && r.kind === 'gather' && r.ok) {
    if (r.hashes !== undefined) {
      recorded(r.hashes);
      return;
    }
    // a gather's output named relative to the run's folder is in it, as the worker reads it
    put(input.out.startsWith('.work/') ? input.out : `${own}${input.out.replace(/^\.\//, '')}`, {});
  }
}
