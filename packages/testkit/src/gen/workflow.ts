/**
 * A seeded generator of valid `flowbench.workflow/v1` files. It builds a workflow out of
 * segments, each a shape the engine must run exactly as defined:
 *
 * | segment   | shape                                                                       |
 * |-----------|-----------------------------------------------------------------------------|
 * | agent     | one agent step                                                              |
 * | check     | agent → check; fail loops back to the agent (maxAttempts)                   |
 * | gate      | gate; reject loops back to an earlier agent (maxAttempts, maybe onExhausted)|
 * | branch    | gate with a third decision that ends the workflow (failure)                 |
 * | script    | a script step that writes the next artifact                                 |
 * | items     | an agent writes a list; another agent runs once per item (fanOut, join)     |
 * | copies    | an agent writes a list; a nested workflow runs once per item (fanOut, join) |
 * | nested    | a nested workflow run in place                                              |
 * | parallel  | two agents from the same artifact, a joiner; maybe a message or an `after`  |
 *
 * Nothing here knows how the engine works. The generator only promises a file the validator
 * accepts (tested over many seeds in test/gen.test.ts), with every knob a stress profile turns.
 */
import type { GenAgent, GenArtifact, GenConnection, GenFile, GenScript, GenStep, GenWorkflow } from './types.js';
import type { Rng } from '../rng.js';

export type Segment = 'agent' | 'check' | 'gate' | 'branch' | 'script' | 'items' | 'copies' | 'nested' | 'parallel';

export interface GenOptions {
  /** Segments per workflow, [min, max]. */
  segments?: [number, number];
  /** How deep nested workflows may go (0 = no nesting). */
  depth?: number;
  /** Relative weight of each segment kind (0 turns one off). */
  weights?: Partial<Record<Segment, number>>;
  /** Largest fan-out limit a dispatch gets. */
  maxFanOut?: number;
  /** Largest loop budget. */
  maxAttempts?: number;
  /** Chance an agent step may ask the person. */
  canAsk?: number;
  /** Chance an agent works in its own worktree. */
  worktree?: number;
  /** Chance a dispatch joins on the first done instead of all. */
  joinFirst?: number;
  /** Chance a loop goes to a step when out of tries instead of halting. */
  onExhausted?: number;
  /** Names with spaces, accents, emoji and RTL text (ids stay slugs). */
  wildNames?: boolean;
  /** Bytes of task text per agent step (a huge brief). */
  taskBytes?: number;
}

/** How deep sessions may nest under the main one (the validator's limit for Claude Code). */
export const MAX_LEVELS = 3;

export const SEGMENTS: readonly Segment[] = ['agent', 'check', 'gate', 'branch', 'script', 'items', 'copies', 'nested', 'parallel'];

export const DEFAULT_WEIGHTS: Record<Segment, number> = { agent: 4, check: 2, gate: 2, branch: 1, script: 1, items: 1, copies: 1, nested: 1, parallel: 1 };

interface Tip {
  step: string;
  port: string;
  artifact: string;
}

const WILD = ['Ünïcode stëp', 'שלב בעברית', 'step 🚀 rocket', 'a "quoted" name', 'back\\slash & <tags>', '空白 の 名前'];

class Lib {
  agents: GenAgent[] = [];
  artifacts: GenArtifact[] = [{ name: 'report', description: 'Why a check failed', format: 'markdown', path: '.work/runs/{run}/reports/{step}-{attempt}.md' }];
  scripts: GenScript[] = [
    { name: 'gen-check', description: 'Passes when its input exists', runtime: 'bash', body: 'set -eu\ntest -e "${1:?input}" || { mkdir -p "$(dirname "${2:?report}")"; echo "missing $1" > "$2"; exit 1; }\n' },
    { name: 'gen-script', description: 'Copies its input to its output', runtime: 'bash', body: 'set -eu\nmkdir -p "$(dirname "${2:?out}")"\ncp "${1:?in}" "$2"\n' },
  ];
  private n = 0;
  next(prefix: string): string {
    return `${prefix}${++this.n}`;
  }
}

export function genWorkflow(r: Rng, o: GenOptions = {}): GenFile {
  const lib = new Lib();
  const weights = { ...DEFAULT_WEIGHTS, ...o.weights };
  const workflows: GenWorkflow[] = [];
  const name = (plain: string): string => (o.wildNames === true && r.chance(0.5) ? `${r.pick(WILD)} ${plain}` : plain);

  const artifact = (list = false): string => {
    const a = lib.next('art');
    lib.artifacts.push({
      name: a,
      description: list ? `A list, one item per line: \`- <item>\`` : `Artifact ${a}`,
      format: 'markdown',
      path: list ? `.work/runs/{run}/${a}.md` : `.work/runs/{run}/${a}/{step}.md`,
      ...(list ? { items: '^- ' } : {}),
    });
    return a;
  };

  const agentDef = (): string => {
    const a = lib.next('agent');
    lib.agents.push({
      name: a,
      description: `Generated agent ${a}`,
      system: `You are ${a}. Do the task you are given and write its outputs.`,
      model: 'haiku',
      tools: ['Read', 'Write'],
      ...(r.chance(o.worktree ?? 0.1) ? { workspace: 'worktree' as const } : {}),
    });
    return a;
  };

  const task = (what: string): string => {
    const base = `${what}.`;
    if (o.taskBytes === undefined || o.taskBytes <= 0) return base;
    const filler = ' Lorem ipsum dolor sit amet, ünïcödé ✓ שלום.';
    return base + filler.repeat(Math.ceil(o.taskBytes / filler.length)).slice(0, o.taskBytes);
  };

  /** Build one workflow; `input` is the artifact its trigger gives, `result` the one its End must take. */
  const build = (id: string, depth: number, called: { input: string; result: string } | undefined): GenWorkflow => {
    const steps: GenStep[] = [];
    const conns: GenConnection[] = [];
    const agentsHere: Array<{ step: string; port: string }> = [];
    let c = 0;
    const cid = (): string => `c${String(++c)}`;
    const handoff = (from: { step: string; port: string }, to: { step: string; port: string }): void => {
      conns.push({ id: cid(), kind: 'handoff', from, to });
    };
    const sid = (p: string): string => lib.next(p);

    const start = called ? called.input : artifact();
    steps.push(
      called
        ? { id: 'in', kind: 'trigger', name: name('Called'), on: 'called', outputs: [{ name: start, artifact: start }] }
        : { id: 'start', kind: 'trigger', name: name('Start'), on: 'manual', command: id === 'main' ? 'go' : id, outputs: [{ name: start, artifact: start }] },
    );
    let tip: Tip = { step: called ? 'in' : 'start', port: start, artifact: start };

    const agent = (from: Tip, out = artifact()): Tip => {
      const s = sid('a');
      steps.push({
        id: s,
        kind: 'agent',
        name: name(`Agent ${s}`),
        agent: agentDef(),
        task: task(`Read ${from.artifact} and write ${out}`),
        inputs: [{ name: from.artifact, artifact: from.artifact }],
        outputs: [{ name: out, artifact: out }],
        ...(r.chance(o.canAsk ?? 0.2) ? { canAskHuman: true as const } : {}),
      });
      handoff({ step: from.step, port: from.port }, { step: s, port: from.artifact });
      agentsHere.push({ step: s, port: from.artifact });
      return { step: s, port: out, artifact: out };
    };

    const loopBudget = (): number => r.int(1, Math.max(1, o.maxAttempts ?? 3));
    /** The agent a loop goes back to: the latest one, or one picked at random (a loop needs one). */
    const lastAgent = (): { step: string; port: string } => {
      const a = agentsHere[agentsHere.length - 1];
      if (a === undefined) throw new Error('generator: a loop needs an agent before it, and there is none');
      return a;
    };

    const nestedWf = (input: string, result: string): string => {
      const wid = lib.next('wf');
      workflows.push(build(wid, depth + 1, { input, result }));
      return wid;
    };

    const pickSeg = (): Segment => {
      // Claude Code runs sessions at most 3 levels below the main one (the validator says so)
      const nestOk = depth < Math.min(o.depth ?? 2, MAX_LEVELS - 1);
      const allowed = SEGMENTS.filter((k) => weights[k] > 0 && ((k !== 'copies' && k !== 'nested') || nestOk) && (k !== 'items' || depth < MAX_LEVELS - 1));
      const total = allowed.reduce((t, k) => t + weights[k], 0);
      let x = r() * total;
      for (const k of allowed) if ((x -= weights[k]) < 0) return k;
      return 'agent';
    };

    const [lo, hi] = o.segments ?? [1, 4];
    const n = r.int(lo, hi);
    for (let i = 0; i < n; i++) {
      const seg = pickSeg();
      switch (seg) {
        case 'agent':
          tip = agent(tip);
          break;
        case 'check': {
          const a = agent(tip);
          const s = sid('k');
          steps.push({ id: s, kind: 'check', name: name(`Check ${s}`), script: 'gen-check', args: ['{{in.in}}', '{{out.fail}}'] });
          handoff({ step: a.step, port: a.port }, { step: s, port: 'in' });
          const back = lastAgent();
          conns.push({ id: cid(), kind: 'loop', from: { step: s, port: 'fail' }, to: { step: back.step, port: back.port }, maxAttempts: loopBudget() });
          tip = { step: s, port: 'pass', artifact: a.artifact };
          break;
        }
        case 'gate':
        case 'branch': {
          if (agentsHere.length === 0) tip = agent(tip);
          // an End inside a nested workflow may only take what its block hands back, so a
          // branch that ends early lives in the root workflow only
          const branch = seg === 'branch' && !called;
          const s = sid('g');
          const decisions = branch ? ['approve', 'reject', 'drop'] : ['approve', 'reject'];
          steps.push({ id: s, kind: 'gate', name: name(`Gate ${s}`), question: `Keep ${tip.artifact}?`, decisions, inputs: [{ name: tip.artifact, artifact: tip.artifact }] });
          handoff({ step: tip.step, port: tip.port }, { step: s, port: tip.artifact });
          const back = r.pick(agentsHere);
          // a loop out of tries halts by default; in a branch it may end the run at the drop End
          let drop: string | undefined;
          if (branch) {
            drop = sid('x');
            steps.push({ id: drop, kind: 'end', name: name(`Dropped ${drop}`), result: 'failure', inputs: [{ name: tip.artifact, artifact: tip.artifact }] });
            handoff({ step: s, port: 'drop' }, { step: drop, port: tip.artifact });
          }
          const exhausted = drop !== undefined && r.chance(o.onExhausted ?? 0.3) ? drop : undefined;
          conns.push({ id: cid(), kind: 'loop', from: { step: s, port: 'reject' }, to: { step: back.step, port: back.port }, maxAttempts: loopBudget(), ...(exhausted !== undefined ? { onExhausted: exhausted } : {}) });
          tip = { step: s, port: 'approve', artifact: tip.artifact };
          break;
        }
        case 'script': {
          const out = artifact();
          const s = sid('s');
          steps.push({ id: s, kind: 'script', name: name(`Script ${s}`), script: 'gen-script', args: [`{{in.${tip.artifact}}}`, `{{out.${out}}}`], inputs: [{ name: tip.artifact, artifact: tip.artifact }], outputs: [{ name: out, artifact: out }] });
          handoff({ step: tip.step, port: tip.port }, { step: s, port: tip.artifact });
          tip = { step: s, port: out, artifact: out };
          break;
        }
        case 'items': {
          const list = agent(tip, artifact(true));
          const out = artifact();
          const s = sid('i');
          steps.push({ id: s, kind: 'agent', name: name(`Per item ${s}`), agent: agentDef(), task: task(`Do one item of ${list.artifact} and write ${out}`), inputs: [{ name: list.artifact, artifact: list.artifact }], outputs: [{ name: out, artifact: out }] });
          conns.push({ id: cid(), kind: 'dispatch', from: { step: list.step, port: list.port }, to: { step: s, port: list.artifact }, forEach: list.artifact, fanOut: r.int(1, o.maxFanOut ?? 3), join: r.chance(o.joinFirst ?? 0.15) ? 'first' : 'all' });
          tip = { step: s, port: out, artifact: out };
          break;
        }
        case 'copies':
        case 'nested': {
          const list = seg === 'copies' ? agent(tip, artifact(true)) : tip;
          const result = artifact();
          const wid = nestedWf(list.artifact, result);
          const s = sid('w');
          steps.push({ id: s, kind: 'workflow', name: name(`Nested ${s}`), workflow: wid, inputs: [{ name: list.artifact, artifact: list.artifact }], outputs: [{ name: result, artifact: result }] });
          if (seg === 'copies') conns.push({ id: cid(), kind: 'dispatch', from: { step: list.step, port: list.port }, to: { step: s, port: list.artifact }, forEach: list.artifact, fanOut: r.int(1, o.maxFanOut ?? 3), join: r.chance(o.joinFirst ?? 0.15) ? 'first' : 'all' });
          else handoff({ step: list.step, port: list.port }, { step: s, port: list.artifact });
          tip = { step: s, port: result, artifact: result };
          break;
        }
        case 'parallel': {
          // a gate decision or a check verdict leads to one place only: fan out from an agent
          if (steps.find((x) => x.id === tip.step)?.kind !== 'agent') tip = agent(tip);
          const from = tip;
          const a = agent(from);
          const b = agent(from);
          const out = artifact();
          const j = sid('j');
          steps.push({ id: j, kind: 'agent', name: name(`Join ${j}`), agent: agentDef(), task: task(`Join ${a.artifact} and ${b.artifact} into ${out}`), inputs: [{ name: a.artifact, artifact: a.artifact }, { name: b.artifact, artifact: b.artifact }], outputs: [{ name: out, artifact: out }] });
          handoff({ step: a.step, port: a.port }, { step: j, port: a.artifact });
          handoff({ step: b.step, port: b.port }, { step: j, port: b.artifact });
          agentsHere.push({ step: j, port: a.artifact });
          tip = { step: j, port: out, artifact: out };
          break;
        }
      }
    }
    // a nested workflow must hand back the artifact its block promises
    if (called) tip = agent(tip, called.result);
    const end = called ? 'fin' : 'done';
    steps.push({ id: end, kind: 'end', name: name('Done'), result: 'success', inputs: [{ name: tip.artifact, artifact: tip.artifact }] });
    handoff({ step: tip.step, port: tip.port }, { step: end, port: tip.artifact });
    return { id, name: name(id === 'main' ? 'Generated' : `Nested ${id}`), description: `Generated workflow ${id}`, steps, connections: conns };
  };

  const main = build('main', 0, undefined);
  workflows.unshift(main);
  return {
    format: 'flowbench.workflow/v1',
    harness: { name: `gen-${String(r.seed)}`, version: '0.1.0', description: `Generated from seed ${String(r.seed)}` },
    params: [],
    library: { agents: lib.agents, skills: [], rules: [], artifacts: lib.artifacts, scripts: lib.scripts },
    workflows,
    root: 'main',
  };
}

/** What a generated file holds, for reports and for checking a profile did what it says. */
export function shapeOf(f: GenFile): { workflows: number; steps: number; loops: number; dispatches: number; gates: number; agents: number; maxFanOut: number } {
  let steps = 0, loops = 0, dispatches = 0, gates = 0, agents = 0, maxFanOut = 0;
  for (const w of f.workflows) {
    steps += w.steps.length;
    gates += w.steps.filter((s) => s.kind === 'gate').length;
    agents += w.steps.filter((s) => s.kind === 'agent').length;
    for (const c of w.connections) {
      if (c.kind === 'loop') loops++;
      if (c.kind === 'dispatch') {
        dispatches++;
        maxFanOut = Math.max(maxFanOut, c.fanOut);
      }
    }
  }
  return { workflows: f.workflows.length, steps, loops, dispatches, gates, agents, maxFanOut };
}
