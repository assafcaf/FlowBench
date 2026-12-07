/** The run plan contract: each kind of broken plan is refused by name (the compiler's own plans: @flowbench/engine test/runplan.test.ts). */
import { describe, expect, it } from 'vitest';
import { EMPTY_PLAN, PLAN_LIMITS, checkRunPlan, planHarnesses, type RunPlanContract } from '../src/index.js';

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

describe('checkRunPlan: placeholders (finding F13)', () => {
  const withAgent = (extra: Record<string, unknown>, brief: Record<string, unknown> = {}) => {
    const p = base();
    const m = p.workflows['main'];
    if (!m) throw new Error('no main');
    m.steps['a'] = { id: 'a', key: 'main.a', name: 'A', kind: 'agent', agent: 'x', me: 'a', canAsk: false, worktree: false, commit: false, talksTo: [], brief: { text: 'Do it.', outputs: [], checks: [], params: [], ...brief }, ...extra } as never;
    m.stages.push(['a']);
    return p;
  };
  const items = { items: { list: '.work/runs/{run}/t.md', max: 1, first: false } };

  it('passes each placeholder where it is filled', () => {
    expect(refused(withAgent(items, { text: 'Do {line} (item {item}, try {attempt}) with `{param:cmd}` in {run}.', outputs: ['out/{run}/{item}-{attempt}.md'], params: [{ name: 'cmd' }] }))).toBe('');
    expect(refused(withAgent({ ...items, canAsk: true }, { text: 'Do {line}.', question: '.work/runs/{run}/questions/a-{item}.md' }))).toBe('');
    // braces in prose that name no placeholder are the author's text
    expect(refused(withAgent({}, { text: 'Write JSON like {"a": 1} and {name}.' }))).toBe('');
  });
  /** The check's loop goes back to the agent step, which says what that try is told (engine/1.11). */
  const sentBack = (again: Record<string, string>, outputs: string[] = ['o.md']) => {
    const p = withAgent({}, { outputs, again });
    const c = p.workflows['main']?.steps['check'];
    if (c?.kind === 'check' && 'loop' in c.fail) c.fail.loop.to = 'a';
    return p;
  };
  it('passes what a try a loop sent back is told, with {back} and {wrote:<i>} (engine/1.11)', () => {
    expect(refused(sentBack({ 'main.c1': 'Try {attempt} of {run}: `r-{back}.md`; `o.md` by try {wrote:0}.' }))).toBe('');
  });
  const broken: Array<[string, () => RunPlanContract, RegExp]> = [
    ['{item} outside a step run per item', () => withAgent({}, { outputs: ['out/{item}.md'] }), /main\.a output has \{item\}, which is not filled there/],
    ['{line} outside a step run per item', () => withAgent({}, { text: 'Do {line}.' }), /brief has \{line\}, which is not filled there/],
    ['{copy} outside a copy', () => withAgent({}, { outputs: ['out/{copy}.md'] }), /output has \{copy\}/],
    ['an unknown placeholder in a path', () => withAgent({}, { outputs: ['out/{atempt}.md'] }), /output has \{atempt\}/],
    ['a param the brief does not declare', () => withAgent({}, { text: 'Run {param:cmd}.' }), /has \{param:cmd\}, which its brief does not declare/],
    ['a param in a path', () => withAgent({}, { outputs: ['{param:dir}/x.md'], params: [{ name: 'dir' }] }), /output has \{param:dir\}/],
    ['a message to a step that is not an agent', () => withAgent({ sends: [{ to: 'check', file: 'n.md' }] }), /main\.a sends a message to check, which is not another agent step of its workflow run once/],
    ['a message to itself', () => withAgent({ sends: [{ to: 'a', file: 'n.md' }] }), /sends a message to a, which is not another agent step/],
    ['a message to nothing', () => withAgent({ sends: [{ to: 'ghost', file: 'n.md' }] }), /sends a message to ghost/],
    ['{item} in a message file outside a step run per item', () => withAgent({ sends: [{ to: 'check', file: 'n/{item}.md' }] }), /message to check has \{item\}/],
    ['a step that may ask with no question file (E3)', () => withAgent({ canAsk: true }), /main\.a may ask the person, but names no question file to ask through/],
    ['a question file on a step that may not ask', () => withAgent({}, { question: 'q.md' }), /main\.a names a question file, but may not ask the person/],
    ['a question file that is also an output', () => withAgent({ canAsk: true }, { outputs: ['q.md'], question: 'q.md' }), /names q\.md as both an output and its question file/],
    ['{item} in the question file outside a step run per item', () => withAgent({ canAsk: true }, { question: 'q/{item}.md' }), /question file has \{item\}/],
    ['a per-item brief that names no item', () => withAgent(items, { text: 'Do it.' }), /runs per item, but its brief names neither \{item\} nor \{line\}/],
    ['what a loop that does not go back to the step sends back', () => sentBack({ 'main.zz': 'Again.' }), /main\.a says what loop main\.zz sends back, but no loop of main goes back to it by that key/],
    ['{wrote:<i>} past the brief\'s outputs', () => sentBack({ 'main.c1': 'By try {wrote:1}.' }), /main\.a again \(main\.c1\) has \{wrote:1\}, but its brief has 1 outputs/],
    ['{item} in what a try is told outside a step run per item', () => sentBack({ 'main.c1': 'Item {item}.' }), /again \(main\.c1\) has \{item\}, which is not filled there/],
    [
      'an unknown placeholder in a script argument',
      () => {
        const p = base();
        const c = p.workflows['main']?.steps['check'];
        if (c?.kind === 'check') c.args.push('{item}');
        return p;
      },
      /main\.check argument has \{item\}/,
    ],
    [
      'a gate showing a copy outside a copy',
      () => {
        const p = base();
        const g = p.workflows['main']?.steps['gate'];
        if (g?.kind === 'gate') g.show.push('copies/{copy}/x.md');
        return p;
      },
      /main\.gate show has \{copy\}/,
    ],
  ];
  for (const [what, make, why] of broken) it(`refuses ${what}`, () => {
    expect(refused(make())).toMatch(why);
  });

  describe('in copies', () => {
    const copies = (perItem: boolean, inner: Record<string, unknown>, own?: string) => {
      const p = base();
      const m = p.workflows['main'];
      if (!m) throw new Error('no main');
      m.steps['c'] = {
        id: 'c',
        key: 'main.c',
        name: 'C',
        kind: 'workflow',
        workflow: 'sub',
        copyIn: [{ from: '.work/runs/{run}/spec.md', to: '.work/runs/{run}/copies/{copy}/spec.md' }],
        copies: { runner: 'r', me: 'c', skill: 's', max: 1, first: false, gather: [{ out: '.work/runs/{run}/all.md', tpl: 'copies/{n}/x.md' }], ...(perItem ? { items: { list: '.work/runs/{run}/t.md', max: 1, first: false } } : {}), ...(own ? { own } : {}) },
      };
      m.stages.push(['c']);
      p.workflows['sub'] = {
        id: 'sub',
        name: 'Sub',
        isRoot: false,
        stages: [['start'], ['w']],
        steps: { start: { id: 'start', key: 'sub.start', name: 'Start', kind: 'trigger' }, w: { id: 'w', key: 'sub.w', name: 'W', kind: 'agent', agent: 'x', me: 'w', canAsk: false, worktree: false, commit: false, talksTo: [], brief: { text: 'Do it.', outputs: [], checks: [], params: [], ...inner } } },
      };
      return p;
    };
    it('passes {copy} and {line} in a workflow that only runs as copies per item', () => {
      expect(refused(copies(true, { text: 'Do {line}.', outputs: ['.work/runs/{run}/copies/{copy}/x.md'] }, '.work/runs/{run}/copies/{copy}/t.md'))).toBe('');
    });
    it('refuses {line} in copies that are not per item, and a copy per item with no file for its item', () => {
      expect(refused(copies(false, { text: 'Do {line}.' }))).toMatch(/sub\.w brief has \{line\}/);
      expect(refused(copies(true, {}))).toMatch(/main\.c runs a copy per item, but names no file for each copy's own item/);
    });
    it('refuses {copy} in a workflow that also runs in place', () => {
      const p = copies(false, { outputs: ['copies/{copy}/x.md'] });
      const m = p.workflows['main'];
      if (m) {
        m.steps['n'] = { id: 'n', key: 'main.n', name: 'N', kind: 'workflow', workflow: 'sub', copyIn: [] };
        m.stages.push(['n']);
      }
      expect(refused(p)).toMatch(/sub\.w output has \{copy\}/);
    });
  });
});

describe('checkRunPlan: tool servers (ADR-0047)', () => {
  it('passes an agent step naming a pinned server and refuses one naming a server the plan lacks', () => {
    const p = base();
    const w = p.workflows['main'];
    if (w === undefined) throw new Error('the base plan has main');
    w.steps['a'] = { id: 'a', key: 'main.a', name: 'A', kind: 'agent', agent: 'x', me: 'a', canAsk: false, worktree: false, commit: false, brief: { text: 'Do it.', outputs: [], checks: [], params: [] }, talksTo: [], servers: ['tracker'] };
    w.stages.splice(1, 0, ['a']);
    expect(refused(p)).toMatch(/tool server tracker, which is not in the plan's servers/);
    p.servers = { tracker: { transport: 'stdio', command: 'tracker-mcp', args: [], env: { TOKEN: '${TRACKER_TOKEN}' } } };
    expect(refused(p)).toBe('');
  });
});

describe('planHarnesses (ADR-0043)', () => {
  it('names each harness the agent steps name, once, in order of first use; other steps and unnamed ones add none', () => {
    const plan = {
      workflows: {
        main: { steps: { a: { kind: 'agent', harness: 'codex' }, s: { kind: 'script', harness: 'claude' }, b: { kind: 'agent' }, c: { kind: 'agent', harness: 'pi' } } },
        sub: { steps: { d: { kind: 'agent', harness: 'codex' } } },
      },
    };
    expect(planHarnesses(plan)).toEqual(['codex', 'pi']);
    expect(planHarnesses({ workflows: {} })).toEqual([]);
  });
});
