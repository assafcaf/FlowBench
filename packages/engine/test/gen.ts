import type { PlanRoute, PlanStep, PlanWf, RunPlanContract as RunPlan } from '@flowbench/contracts';
import { rng } from './sim.js';

/** A random plan: stages of agents (some per item, some in worktrees), checks and gates that loop back, nested workflows in place or as copies. */
export function generate(seed: number): RunPlan {
  const r = rng(seed);
  const n = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
  const workflows: Record<string, PlanWf> = {};
  // `inCopy`: the workflow only ever runs as copies (or in place inside one), so `{copy}` is filled in it (the placeholder contract)
  const make = (id: string, depth: number, inCopy: boolean): void => {
    const steps: Record<string, PlanStep> = {};
    const stages: string[][] = [['start']];
    steps['start'] = { id: 'start', key: `${id}.start`, name: 'Start', kind: 'trigger' };
    const order: string[] = [];
    const count = n(2, depth ? 3 : 5);
    for (let i = 0; i < count; i++) {
      const sid = `s${i}`;
      const key = `${id}.${sid}`;
      const x = r();
      const earlier = order.filter((o) => steps[o]?.kind === 'agent');
      const loopTo = earlier.length ? earlier[Math.floor(r() * earlier.length)] : undefined;
      const resets = loopTo ? order.slice(order.indexOf(loopTo)).map((o) => `${id}.${o}`) : [];
      // out of tries: halt, or go on at a step the workflow names (an earlier one, or the end)
      const exhausted = r() < 0.6 ? ('halt' as const) : r() < 0.5 ? (earlier[0] ?? 'end') : 'end';
      const tries = n(1, 2);
      // ADR-0069: every other loop has a token budget, and with it room past 20 tries (no new draw: the same seeds make the same plans)
      const lp = loopTo ? { loop: { key: `${id}.l${i}`, max: i % 2 === 1 ? 40 + tries : tries, resets, to: loopTo, exhausted, ...(i % 2 === 1 ? { maxTokens: 40 } : {}) } } : { go: { skip: [] } };
      // every Route variant on every branch (finding F2: a pass route that halts was never made)
      const any = (): PlanRoute => {
        const y = r();
        return y < 0.5 ? { go: { skip: [] } } : y < 0.75 ? { halt: true } : lp;
      };
      if (x < 0.45 || !order.length) {
        const items = r() < 0.3 ? { list: `.work/runs/{run}/${sid}.list`, max: n(1, 3), first: r() < 0.2 } : undefined;
        const canAsk = r() < 0.3;
        steps[sid] = {
          id: sid,
          key,
          name: `Agent ${sid}`,
          kind: 'agent',
          agent: `a-${sid}`,
          me: sid,
          canAsk,
          worktree: r() < 0.3,
          commit: r() < 0.3,
          ...(items ? { items } : {}),
          brief: { text: items ? `Do ${sid} for {run}, item {item}: {line}.` : `Do ${sid} for {run}.`, outputs: [`.work/runs/{run}/${id}-${inCopy ? '{copy}-' : ''}${sid}${items ? '-{item}' : ''}.md`], checks: r() < 0.3 ? [{ name: 'lint', script: 'lint', args: [] }] : [], params: [], ...(canAsk ? { question: `.work/runs/{run}/questions/${id}-${inCopy ? '{copy}-' : ''}${sid}${items ? '-{item}' : ''}.md` } : {}) },
          talksTo: [],
          // ADR-0069: some steps have a token limit a second turn of a try passes (each sim turn spends 15); no draw, so the plans stay as they were
          ...(i % 4 === 1 ? { maxTokens: 20 } : {}),
        };
      } else if (x < 0.6) {
        steps[sid] = { id: sid, key, name: `Check ${sid}`, kind: 'check', script: 'verify', args: [], tries: [], pass: r() < 0.8 ? { go: { skip: [] } } : any(), fail: r() < 0.7 ? lp : any() };
      } else if (x < 0.75) {
        steps[sid] = { id: sid, key, name: `Gate ${sid}`, kind: 'gate', question: 'Good?', answers: ['approve', 'reject'], commentOn: ['reject'], show: [], routes: { approve: r() < 0.8 ? { go: { skip: [] } } : any(), reject: r() < 0.7 ? lp : any() } };
      } else if (x < 0.85) {
        steps[sid] = { id: sid, key, name: `Script ${sid}`, kind: 'script', script: 'build', args: [], tries: [], pass: r() < 0.8 ? { go: { skip: [] } } : any(), fail: { halt: true } };
      } else if (depth < 2) {
        const child = `${id}-w${i}`;
        const asCopies = r() < 0.6;
        make(child, depth + 1, inCopy || asCopies);
        const copies = asCopies
          ? {
              runner: 'r',
              me: sid,
              skill: child,
              max: n(1, 3),
              first: r() < 0.15,
              gather: r() < 0.3 ? [{ out: `.work/runs/{run}/${child}.md`, tpl: 'x' }] : [],
              ...(r() < 0.6 ? { items: { list: `.work/runs/{run}/${child}.list`, max: n(1, 3), first: false }, own: `.work/runs/{run}/copies/{copy}/${child}.list` } : {}),
            }
          : undefined;
        steps[sid] = { id: sid, key, name: `Flow ${sid}`, kind: 'workflow', workflow: child, copyIn: [], ...(copies ? { copies } : {}) };
      } else {
        steps[sid] = { id: sid, key, name: `Script ${sid}`, kind: 'script', script: 'build', args: [], tries: [], pass: { go: { skip: [] } }, fail: { halt: true } };
      }
      order.push(sid);
      // sometimes two steps share a stage (they work side by side)
      const last = stages.at(-1);
      if (stages.length > 1 && r() < 0.25 && steps[sid].kind === 'agent' && last) last.push(sid);
      else stages.push([sid]);
    }
    // message connections between agent steps run once (ADR-0019): most often within a stage, where both may be working
    const once = order.filter((o) => { const st = steps[o]; return st?.kind === 'agent' && !st.items; });
    for (const from of once) {
      const st = steps[from];
      const to = once.filter((o) => o !== from);
      if (st?.kind === 'agent' && to.length && r() < 0.4) {
        const target = to[Math.floor(r() * to.length)] ?? from;
        st.sends = [{ to: target, file: `.work/runs/{run}/${id}-${inCopy ? '{copy}-' : ''}${from}-to-${target}.md` }];
      }
    }
    steps['end'] = { id: 'end', key: `${id}.end`, name: 'End', kind: 'end', result: 'success' };
    stages.push(['end']);
    workflows[id] = { id, name: id, stages, steps, isRoot: depth === 0 };
  };
  make('main', 0, false);
  return { format: 'flowbench.runplan/v1', workflows, entries: [{ command: 'go', workflow: 'main', trigger: 'start' }] };
}

