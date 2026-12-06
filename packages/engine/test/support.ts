/**
 * What every engine test shares: a log store that keeps copies (as a real one does), a clock that
 * only moves when read, and an error sink that fails the test (no error is ever dropped, R6).
 */
import type { EffectInput, EffectResult, EngineEvent } from '@flowbench/contracts';
import { afterEach, expect } from 'vitest';
import { Run, type LogStore, type Workers } from '../src/index.js';

export class MemLog implements LogStore {
  runs = new Map<string, EngineEvent[]>();
  load(id: string): Promise<EngineEvent[]> {
    return Promise.resolve(structuredClone(this.runs.get(id) ?? []));
  }
  append(id: string, evs: readonly EngineEvent[]): Promise<void> {
    let l = this.runs.get(id);
    if (!l) this.runs.set(id, (l = []));
    for (const [i, e] of evs.entries()) if (e.seq !== l.length + i + 1) return Promise.reject(new Error(`seq ${String(e.seq)} after ${String(l.length + i)}`));
    // a store keeps what was written, not the writer's objects; appending in place keeps each append O(batch)
    l.push(...structuredClone(evs));
    return Promise.resolve();
  }
  /** The events of a run as stored (the test fails when there are none). */
  of(id: string): EngineEvent[] {
    const l = this.runs.get(id);
    if (!l) throw new Error(`no log for ${id}`);
    return l;
  }
}

/** What a test run is pinned to (finding F3): a project, a harness, a place. */
export const PIN = {
  project: 'p1',
  versionHash: 'h',
  harness: `sha256:${'0'.repeat(64)}`,
  place: { repo: 'repo', base: 'a'.repeat(40), branch: 'flowbench/run' },
} as const;

/** A clock that moves one second each time it is read: deterministic, and ISO 8601 as the contract asks. */
export function clock(): () => string {
  let t = Date.UTC(2026, 0, 1);
  return () => new Date((t += 1000)).toISOString();
}

/** Errors the engine reported outside a command; each test ends with none. */
export const reported: unknown[] = [];
afterEach(() => {
  const got = reported.splice(0);
  expect(got).toEqual([]);
});

export function runWith(id: string, o: { log: LogStore; workers: Workers; actionBound?: { base: number; perUnit: number } }): Run {
  return new Run(id, { ...o, now: clock(), onError: (_run, e) => reported.push(e) });
}

/** A valid result for any effect: nothing written, everything passes (tests override what they test). */
export function plainResult(i: EffectInput): EffectResult {
  switch (i.kind) {
    case 'commit':
      return { kind: 'commit' };
    case 'worktree':
      return { kind: 'worktree', dir: `/wt/${i.inst}`, branch: `b/${i.inst}` };
    case 'snapshot':
      return { kind: 'snapshot', hashes: Object.fromEntries(i.paths.map((p) => [p, null])) };
    case 'turn':
      // writes nothing but its question file, when its step has one (`*.q.md`, plans.ts `asking`): its first turn asks, later ones leave the file as it was
      return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: Object.fromEntries(i.outputs.map((p) => [p, p.endsWith('.q.md') ? 'q1' : null])) };
    case 'check':
      return { kind: 'check', passed: true, output: '' };
    case 'script':
      return { kind: 'script', passed: true, output: '' };
    case 'list':
      return { kind: 'list', lines: [] };
    case 'files':
      return { kind: 'files' };
    case 'save':
      return { kind: 'save', branch: `b/${i.inst}` };
    case 'integrate':
      return { kind: 'integrate', ok: true };
    case 'gather':
      return { kind: 'gather', ok: true };
    case 'work':
      return { kind: 'work', dirty: 0 };
    case 'deliver':
      return { kind: 'deliver', delivered: true };
  }
}

/** What a test expects to be there: the value, or a failure naming what was missing (no `!`, R3). */
export function present<T>(value: T | null | undefined, what: string): T {
  if (value === undefined || value === null) throw new Error(`expected ${what}, found none`);
  return value;
}

/** The id of the halt an instance waits on (ADR-0051), or a test failure naming it. */
export function haltOf(state: { insts: ReadonlyMap<string, { halt?: { id: string } }> }, inst: string): string {
  return present(state.insts.get(inst)?.halt?.id, `the halt of ${inst}`);
}
