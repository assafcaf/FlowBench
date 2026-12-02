/**
 * Stress profiles: named knob settings for the generator, each aimed at one way a run can be
 * hard. Simulation and end-to-end suites loop over them; FB_PROFILE=<name> runs one.
 */
import type { GenOptions } from './workflow.js';

export interface Profile {
  name: string;
  /** What it pushes on, in plain words. */
  aims: string;
  gen: GenOptions;
  /** How likely an agent or worker misbehaves (0..1) when the profile drives fake workers. */
  trouble: number;
  /** Items per list an agent writes. */
  items: [number, number];
}

export const PROFILES: Profile[] = [
  { name: 'everyday', aims: 'a mix of every segment at a normal size', gen: { depth: 2, segments: [2, 5] }, trouble: 0.15, items: [1, 4] },
  { name: 'wide', aims: 'fan-out: long lists, small limits, first-done-wins; the limit must hold under any interleaving', gen: { depth: 1, segments: [2, 4], weights: { items: 6, copies: 6, agent: 1, check: 1, gate: 1, branch: 0, script: 0, nested: 0, parallel: 1 }, maxFanOut: 4, joinFirst: 0.3 }, trouble: 0.1, items: [8, 40] },
  { name: 'deep', aims: 'copies inside copies inside copies; ids, gathers and halts deep down', gen: { depth: 2, segments: [2, 4], weights: { copies: 6, nested: 3, agent: 2, check: 1, gate: 1, items: 1, branch: 0, script: 1, parallel: 0 }, maxFanOut: 3 }, trouble: 0.15, items: [2, 4] },
  { name: 'loopy', aims: 'gates and checks in loops with big budgets; counters, resets and exhausted loops', gen: { depth: 1, segments: [3, 7], weights: { check: 5, gate: 5, branch: 2, agent: 2, items: 0, copies: 1, nested: 0, script: 0, parallel: 0 }, maxAttempts: 8, onExhausted: 0.5 }, trouble: 0.4, items: [1, 3] },
  { name: 'long', aims: 'a long chain of steps: many stages, a long log, fold and replay cost', gen: { depth: 0, segments: [25, 40], weights: { agent: 6, script: 2, check: 1, gate: 1, items: 0, copies: 0, nested: 0, branch: 0, parallel: 2 } }, trouble: 0.05, items: [1, 2] },
  { name: 'chatty', aims: 'agents that ask, refuse, end without outputs, and people who answer late', gen: { depth: 1, segments: [2, 5], canAsk: 0.9 }, trouble: 0.5, items: [1, 3] },
  { name: 'wild', aims: 'names with spaces, quotes, emoji, Hebrew and huge briefs; nothing may break on text', gen: { depth: 1, segments: [2, 4], wildNames: true, taskBytes: 20_000 }, trouble: 0.15, items: [1, 3] },
  { name: 'worktrees', aims: 'every agent in its own worktree: commits, saves, integrates and conflicts', gen: { depth: 1, segments: [2, 5], worktree: 1, weights: { items: 4, copies: 2 } }, trouble: 0.25, items: [2, 6] },
];

export function profile(name: string): Profile {
  const p = PROFILES.find((x) => x.name === name);
  if (!p) throw new Error(`No stress profile "${name}". Profiles: ${PROFILES.map((x) => x.name).join(', ')}`);
  return p;
}

/** The profiles a test run covers: FB_PROFILE=<name>[,<name>] picks some, default all. */
export function profiles(env: Record<string, string | undefined> = process.env): Profile[] {
  const want = env['FB_PROFILE'];
  return want ? want.split(',').map((n) => profile(n.trim())) : PROFILES;
}
