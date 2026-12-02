/** The run plan contract: each kind of broken plan is refused by name (the compiler's own plans: @flowbench/engine test/runplan.test.ts). */
import { describe, expect, it } from 'vitest';
import { EMPTY_PLAN, PLAN_LIMITS, checkRunPlan, type RunPlanContract } from '../src/index.js';

/** A small valid plan to break, one way per test. */
function base(): RunPlanContract {
  return {
    format: 'flowbench.runplan/v1',
    entries: [{ command: 'go', workflow: 'main', trigger: 'start' }],
    workflows: {
      main: {
        id: 'main',
        name: 'Main',
        isRoot: true,
        stages: [['start'], ['check'], ['gate'], ['end']],
        steps: {
          start: { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger' },
          check: { id: 'check', key: 'main.check', name: 'Check', kind: 'check', script: 'lint', args: [], tries: [], pass: { go: { skip: [] } }, fail: { loop: { key: 'main.c1', max: 2, resets: ['main.check'], to: 'check', exhausted: 'halt' } } },
          gate: { id: 'gate', key: 'main.gate', name: 'Gate', kind: 'gate', question: 'OK?', answers: ['yes', 'no'], commentOn: ['no'], show: [], routes: { yes: { go: { skip: [] } }, no: { halt: true } } },
          end: { id: 'end', key: 'main.end', name: 'End', kind: 'end', result: 'success' },
        },
      },
    },
  };
}

const refused = (p: unknown, root = 'main') => {
  const r = checkRunPlan(p, root);
  return r.ok ? '' : r.error.message;
};

describe('checkRunPlan', () => {
  it('passes the small plan and the empty plan has no workflow to start', () => {
    expect(refused(base())).toBe('');
    expect(refused(EMPTY_PLAN)).toMatch(/main is not in the plan/);
  });

  it('passes a loop that jumps to a step when out of tries, and a reset naming a whole workflow', () => {
    const p = base();
    const c = p.workflows['main']?.steps['check'];
    if (c?.kind === 'check' && 'loop' in c.fail) {
      c.fail.loop.exhausted = 'gate';
      c.fail.loop.resets.push('main');
    }
    expect(refused(p)).toBe('');
  });

  it('returns its own copy, not the caller\'s object', () => {
    const p = base();
    const r = checkRunPlan(p, 'main');
    expect(r.ok && r.value).not.toBe(p);
    expect(r.ok && r.value).toEqual(p);
  });

  const broken: Array<[string, (p: RunPlanContract) => void, RegExp]> = [
    ['another format', (p) => Object.assign(p, { format: 'v0' }), /format/],
    ['an unknown field', (p) => Object.assign(p, { extra: 1 }), /extra/],
    ['a workflow keyed apart from its id', (p) => { const w = p.workflows['main']; if (w) w.id = 'other'; }, /says its id is other/],
    ['a stage naming a missing step', (p) => p.workflows['main']?.stages.push(['ghost']), /stages name ghost/],
    ['a step named twice in the stages', (p) => p.workflows['main']?.stages.push(['gate']), /gate twice/],
    ['a step in no stage', (p) => { const w = p.workflows['main']; if (w) w.stages = w.stages.filter((s) => !s.includes('gate')); }, /main\.gate is in no stage/],
    ['a loop back to a missing step', (p) => { const c = p.workflows['main']?.steps['check']; if (c?.kind === 'check' && 'loop' in c.fail) c.fail.loop.to = 'ghost'; }, /loop names ghost/],
    ['a loop of 0 tries', (p) => { const c = p.workflows['main']?.steps['check']; if (c?.kind === 'check' && 'loop' in c.fail) c.fail.loop.max = 0; }, /max/],
    ['a loop that resets another workflow\'s step', (p) => { const c = p.workflows['main']?.steps['check']; if (c?.kind === 'check' && 'loop' in c.fail) c.fail.loop.resets = ['other.x']; }, /outside main/],
    ['a gate answer with no route', (p) => { const g = p.workflows['main']?.steps['gate']; if (g?.kind === 'gate') delete g.routes['no']; }, /no route for its answer "no"/],
    ['a comment asked on a non-answer', (p) => { const g = p.workflows['main']?.steps['gate']; if (g?.kind === 'gate') g.commentOn = ['maybe']; }, /"maybe", which is not one of its answers/],
    ['a gate with no answers', (p) => { const g = p.workflows['main']?.steps['gate']; if (g?.kind === 'gate') g.answers = []; }, /answers/],
    ['a nested block naming a missing workflow', (p) => { const w = p.workflows['main']; if (w) { w.steps['sub'] = { id: 'sub', key: 'main.sub', name: 'Sub', kind: 'workflow', workflow: 'ghost', copyIn: [] }; w.stages.push(['sub']); } }, /runs the workflow ghost/],
    ['a step keyed apart from its id', (p) => { const g = p.workflows['main']?.steps['gate']; if (g) g.id = 'other'; }, /step main\.gate says its id is other/],
    ['an exhausted loop that jumps to a missing step', (p) => { const c = p.workflows['main']?.steps['check']; if (c?.kind === 'check' && 'loop' in c.fail) c.fail.loop.exhausted = 'ghost'; }, /loop names ghost/],
    ['an agent started by a missing step', (p) => { const w = p.workflows['main']; if (w) { w.steps['a'] = { id: 'a', key: 'main.a', name: 'A', kind: 'agent', agent: 'x', me: 'a', canAsk: false, worktree: false, commit: false, brief: { text: '', outputs: [], checks: [], params: [] }, talksTo: [], startedBy: 'ghost' }; w.stages.push(['a']); } }, /startedBy names ghost/],
    ['six problems at once, naming five and counting the rest', (p) => { const w = p.workflows['main']; if (w) w.stages.push(['g1'], ['g2'], ['g3'], ['g4'], ['g5'], ['g6']); }, /and 1 more\.$/],
    ['a policy of 0 tries', (p) => Object.assign(p, { policy: { checkTries: 0 } }), /checkTries/],
  ];
  for (const [what, breakIt, why] of broken)
    it(`refuses ${what}`, () => {
      const p = base();
      breakIt(p);
      expect(refused(p)).toMatch(why);
    });
});

describe('checkRunPlan: nesting (finding F8, bound B4)', () => {
  const nest = (p: RunPlanContract, from: string, to: string) => {
    const wf = p.workflows[from];
    if (!wf) throw new Error(`no ${from}`);
    wf.steps['n'] = { id: 'n', key: `${from}.n`, name: 'Nested', kind: 'workflow', workflow: to, copyIn: [] };
    wf.stages.push(['n']);
  };
  const flow = (id: string): RunPlanContract['workflows'][string] => ({ id, name: id, isRoot: false, stages: [['start']], steps: { start: { id: 'start', key: `${id}.start`, name: 'Start', kind: 'trigger' } } });

  it('refuses a workflow that runs itself', () => {
    const p = base();
    nest(p, 'main', 'main');
    expect(refused(p)).toMatch(/the workflow main runs itself \(main → main\)/);
  });
  it('refuses a cycle through other workflows, even one the root never reaches', () => {
    const p = base();
    p.workflows['a'] = flow('a');
    p.workflows['b'] = flow('b');
    nest(p, 'a', 'b');
    nest(p, 'b', 'a');
    expect(refused(p)).toMatch(/runs itself \(a → b → a\)/);
  });
  it(`passes nesting ${String(PLAN_LIMITS.depth)} deep and refuses one deeper`, () => {
    const chain = (n: number) => {
      const p = base();
      let prev = 'main';
      for (let i = 1; i < n; i++) {
        p.workflows[`w${String(i)}`] = flow(`w${String(i)}`);
        nest(p, prev, `w${String(i)}`);
        prev = `w${String(i)}`;
      }
      return p;
    };
    expect(refused(chain(PLAN_LIMITS.depth))).toBe('');
    expect(refused(chain(PLAN_LIMITS.depth + 1))).toMatch(new RegExp(`nested ${String(PLAN_LIMITS.depth + 1)} deep from main; the most is ${String(PLAN_LIMITS.depth)}`));
  });
  it('a shared nested workflow is not a cycle', () => {
    const p = base();
    p.workflows['a'] = flow('a');
    p.workflows['b'] = flow('b');
    nest(p, 'main', 'a');
    nest(p, 'b', 'a');
    const m = p.workflows['main'];
    if (m) {
      m.steps['n2'] = { id: 'n2', key: 'main.n2', name: 'Nested 2', kind: 'workflow', workflow: 'b', copyIn: [] };
      m.stages.push(['n2']);
    }
    expect(refused(p)).toBe('');
  });
});
