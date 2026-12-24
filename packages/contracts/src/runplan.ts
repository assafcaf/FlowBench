/**
 * The run plan contract, `flowbench.runplan/v1`: what the compiler hands the engine. The engine
 * runs only a plan that passes `checkRunPlan`, so every bound, reference and shape it relies on is
 * proven at the boundary (docs/engineering-standard.md R4), never assumed inside.
 *
 * The compiler's TypeScript types (@flowbench/core `RunPlan`) and this schema are kept equal by a
 * compile-time test in @flowbench/engine (test/runplan.types.test.ts).
 */
import { z } from 'zod';
import { fail, issuesText, ok, type Result } from './envelope.js';

export const RUN_PLAN_FORMAT = 'flowbench.runplan/v1';

/**
 * Whether a kept plan's `format` is one this FlowBench reads (ADR-0058, P7-2): the same major as
 * `RUN_PLAN_FORMAT`. Anything else (another major, or no run plan format at all) is not: a version
 * whose kept plan is in such a format cannot run as it is kept.
 */
export function runPlanReadable(format: string): boolean {
  return majorOf(format) === majorOf(RUN_PLAN_FORMAT);
}
const majorOf = (format: string): string | undefined => /^flowbench\.runplan\/v(\d+)$/u.exec(format)?.[1];

/**
 * Upper bounds the engine is proven against (the compiler's own limits are lower or equal).
 * - `items`: the most items one list may hold (assumption B3). A longer list halts its step, naming the limit.
 * - `depth`: the most workflows nested one in another, the root included (assumption B4).
 */
export const PLAN_LIMITS = { loopMax: 100, groupMax: 100, policyMax: 100, items: 1000, depth: 8 } as const;

const id = z.string().regex(/^[A-Za-z0-9_-]+$/, 'an id is letters, digits, "-" or "_"');
const text = z.string();
const count = (max: number) => z.number().int().min(1).max(max);

const Loop = z.strictObject({
  key: z.string().min(1),
  max: count(PLAN_LIMITS.loopMax),
  resets: z.array(z.string().min(1)),
  to: id,
  exhausted: z.union([z.literal('halt'), id]),
  /** ADR-0069: what the steps it runs over may spend, in tokens, before it goes back no more. */
  maxTokens: z.number().int().positive().optional(),
});

const Route = z.union([z.strictObject({ go: z.strictObject({ skip: z.array(z.string().min(1)) }) }), z.strictObject({ loop: Loop }), z.strictObject({ halt: z.literal(true) })]);

const Items = z.strictObject({
  list: z.string().min(1),
  match: z.string().min(1).optional(),
  max: count(PLAN_LIMITS.groupMax),
  first: z.boolean(),
});

const Base = { id, key: z.string().min(1), name: z.string().min(1) };

/**
 * A trigger: where a workflow starts. `inputs` (ADR-0036): where each of its outputs is written,
 * so the engine writes a run's start inputs (`StartRun.inputs`, by port) there before any step.
 */
const Trigger = z.strictObject({ ...Base, kind: z.literal('trigger'), inputs: z.array(z.strictObject({ port: id, path: z.string().min(1) })).optional() });

const Brief = z.strictObject({
  text,
  outputs: z.array(z.string().min(1)),
  checks: z.array(z.strictObject({ name: z.string().min(1), script: z.string().min(1), args: z.array(text) })),
  /** `secret`: the workflow lets a secret value reach the prompt here (finding F22); any other param must be plain. */
  params: z.array(z.strictObject({ name: z.string().min(1), optional: z.boolean().optional(), secret: z.boolean().optional() })),
  /**
   * Where the agent writes a question for the person (decision E3, 2026-12-02). The agent asks only
   * by writing this file: the engine never reads its reply for a "?". A step without one never asks.
   */
  question: z.string().min(1).optional(),
  /**
   * engine/1.11 (QA P9): what a try a loop sent back is told, by the loop's key (`PlanLoop.key`). The
   * compiler writes it from the plan: the artifact the loop's edge carries, by its path for the try
   * that sent it back (`{back}`), and the step's own outputs with the try that last wrote each
   * (`{wrote:<i>}`, i an index of `outputs`). The engine adds it after the brief on the first turn of
   * such a try, and adds no words of its own: a line whose `{wrote:<i>}` no try of the run wrote is
   * left out. A loop with an entry here sends its artifact by path only, never pasted.
   */
  again: z.record(z.string().min(1), text).optional(),
});

const Agent = z.strictObject({
  ...Base,
  kind: z.literal('agent'),
  agent: z.string().min(1),
  /**
   * The coding-agent CLI the engine starts for this step (ADR-0043), a compile target id. Absent
   * (a plan made before it was named): the engine's default agent. `model` and `effort` are what
   * the session is set to where the CLI's own files cannot say it (ACP config options).
   */
  harness: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).optional(),
  model: z.string().min(1).optional(),
  effort: z.string().min(1).optional(),
  me: z.string().min(1),
  /** Whether the step may ask the person; it asks only through `brief.question`, which it then must name. */
  canAsk: z.boolean(),
  worktree: z.boolean(),
  commit: z.boolean(),
  items: Items.optional(),
  brief: Brief,
  startedBy: id.optional(),
  talksTo: z.array(id),
  needs: z.array(z.strictObject({ capability: z.string().min(1), optional: z.boolean() })).optional(),
  /** The tool servers of its agent's own plugins, by name in the plan's `servers` (ADR-0047): the engine gives every turn of the step these, on every harness. */
  servers: z.array(z.string().min(1)).optional(),
  /**
   * Its message connections (ADR-0019): when its turn wrote `file` anew, the engine delivers it to
   * `to` (an agent step of the same workflow) if that step is working then; else it is dropped. A
   * message never starts a step.
   */
  sends: z.array(z.strictObject({ to: id, file: z.string().min(1) })).optional(),
  /**
   * Harness files its agent reads that name a repository setting as `{param:<name>}` (ADR-0041):
   * before each turn the worker fills them in where the agent works, from the values its brief
   * declares, and keeps them out of the run's commits. A path the checkout does not hold is skipped.
   */
  fills: z.array(z.string().min(1).regex(/^(?!\/)(?!.*(^|\/)\.\.(\/|$))[^\\]+$/, 'a repository-relative path with no ".."')).optional(),
  /**
   * ADR-0063: `keep`: a try a loop sends back goes on in the session its last try worked in, told
   * the brief's `again` and the loop's feedback. Absent: each try starts a new session (`fresh`).
   */
  session: z.literal('keep').optional(),
  /**
   * ADR-0069: what one try of the step may spend (input + cache writes + output, per ended turn).
   * Past it, the step halts (`budget`) at the end of the turn. Absent: no limit.
   */
  maxTokens: z.number().int().positive().optional(),
});

const Script = z.strictObject({
  ...Base,
  kind: z.enum(['script', 'check']),
  script: z.string().min(1),
  args: z.array(text),
  timeout: z.number().int().positive().optional(),
  stdout: z.string().min(1).optional(),
  tries: z.array(z.string()),
  pass: Route,
  fail: Route,
  failReport: z.string().min(1).optional(),
});

const Gate = z.strictObject({
  ...Base,
  kind: z.literal('gate'),
  question: z.string().min(1),
  answers: z.array(z.string().min(1)).min(1),
  commentOn: z.array(z.string().min(1)),
  show: z.array(z.string().min(1)),
  ask: z.string().optional(),
  routes: z.record(z.string(), Route),
});

const Nested = z.strictObject({
  ...Base,
  kind: z.literal('workflow'),
  workflow: id,
  copyIn: z.array(z.strictObject({ from: z.string().min(1), to: z.string().min(1) })),
  copies: z
    .strictObject({
      runner: z.string().min(1),
      me: z.string().min(1),
      skill: z.string().min(1),
      items: Items.optional(),
      max: count(PLAN_LIMITS.groupMax),
      first: z.boolean(),
      gather: z.array(z.strictObject({ out: z.string().min(1), tpl: z.string().min(1) })),
      /** Per item: where each copy's own item list (its one line) is written; its steps read their item there. */
      own: z.string().min(1).optional(),
    })
    .optional(),
});

const End = z.strictObject({ ...Base, kind: z.literal('end'), result: z.string().min(1), deliver: z.string().optional() });

const Step = z.discriminatedUnion('kind', [Trigger, Agent, Script, Gate, Nested, End]);

const Workflow = z.strictObject({
  id,
  name: z.string().min(1),
  stages: z.array(z.array(id)),
  steps: z.record(id, Step),
  isRoot: z.boolean(),
});

/** A server's name as plugins name it (and its tools: `mcp__<name>__…`). */
export const ServerName = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'a server name is letters, digits, "-" or "_"');

/**
 * One tool server as the Library's plugin defines it (ADR-0047), pinned with the version: how to
 * reach it, with each credential only as a `${NAME}` slot the engine fills when a turn starts.
 */
export const PlanServer = z.discriminatedUnion('transport', [
  z.strictObject({ transport: z.literal('stdio'), command: z.string().min(1), args: z.array(text), env: z.record(z.string().min(1), text) }),
  z.strictObject({ transport: z.literal('http'), url: z.string().min(1), headers: z.record(z.string().min(1), text) }),
  z.strictObject({ transport: z.literal('sse'), url: z.string().min(1), headers: z.record(z.string().min(1), text) }),
]);
export type PlanServer = z.infer<typeof PlanServer>;

export const RunPlanSchema = z.strictObject({
  format: z.literal(RUN_PLAN_FORMAT),
  workflows: z.record(id, Workflow),
  entries: z.array(z.strictObject({ command: z.string().min(1), workflow: id, trigger: id })),
  policy: z.strictObject({ checkTries: count(PLAN_LIMITS.policyMax).optional(), sameAsks: count(PLAN_LIMITS.policyMax).optional() }).optional(),
  /** Every tool server the version's plugins define, by name (ADR-0047): a binding and an agent step name them here. Absent in plans made before it. */
  servers: z.record(ServerName, PlanServer).optional(),
});

export type RunPlanContract = z.infer<typeof RunPlanSchema>;

/**
 * The plan, proven: its shape (above), and every reference inside it. Each workflow's key is its
 * id; each step's key is its id; every stage names a step once; every route, loop, reset and jump
 * names a step of its own workflow; every nested block names a workflow of the plan; every gate
 * answer has a route; and the workflow the run starts with is in the plan.
 */
export function checkRunPlan(input: unknown, root: string): Result<RunPlanContract> {
  const parsed = RunPlanSchema.safeParse(input);
  if (!parsed.success) {
    return fail('invalid', `The run plan is not valid: ${issuesText(parsed.error.issues)}.`, { issues: parsed.error.issues.length });
  }
  const plan = parsed.data;
  const problems: string[] = [];
  if (!(root in plan.workflows)) problems.push(`the workflow ${root} is not in the plan`);
  for (const [wfKey, wf] of Object.entries(plan.workflows)) {
    if (wf.id !== wfKey) problems.push(`workflow ${wfKey} says its id is ${wf.id}`);
    const seen = new Set<string>();
    for (const stage of wf.stages)
      for (const s of stage) {
        if (!(s in wf.steps)) problems.push(`workflow ${wfKey} stages name ${s}, which is not one of its steps`);
        if (seen.has(s)) problems.push(`workflow ${wfKey} stages name ${s} twice`);
        seen.add(s);
      }
    const step = (s: string, where: string) => {
      if (!(s in wf.steps)) problems.push(`${where} names ${s}, which is not a step of ${wfKey}`);
    };
    const keyed = (k: string, where: string) => {
      const dot = k.indexOf('.');
      if (dot < 0) return; // a bare workflow key names nothing to reset or skip
      if (k.slice(0, dot) !== wfKey) problems.push(`${where} names ${k}, which is outside ${wfKey}`);
      else step(k.slice(dot + 1), where);
    };
    const route = (r: z.infer<typeof Route>, where: string) => {
      if ('go' in r) for (const k of r.go.skip) keyed(k, where);
      if ('loop' in r) {
        step(r.loop.to, `${where} loop`);
        if (r.loop.exhausted !== 'halt') step(r.loop.exhausted, `${where} loop`);
        for (const k of r.loop.resets) keyed(k, `${where} loop`);
      }
    };
    for (const [sKey, s] of Object.entries(wf.steps)) {
      const where = `${wfKey}.${sKey}`;
      if (s.id !== sKey) problems.push(`step ${where} says its id is ${s.id}`);
      if (!seen.has(sKey)) problems.push(`step ${where} is in no stage`);
      if (s.kind === 'script' || s.kind === 'check') {
        route(s.pass, where);
        route(s.fail, where);
      }
      if (s.kind === 'gate') {
        for (const a of s.answers) {
          const r = s.routes[a];
          if (r) route(r, `${where} answer "${a}"`);
          else problems.push(`gate ${where} has no route for its answer "${a}"`);
        }
        for (const c of s.commentOn) if (!s.answers.includes(c)) problems.push(`gate ${where} asks a comment on "${c}", which is not one of its answers`);
      }
      if (s.kind === 'workflow' && !(s.workflow in plan.workflows)) problems.push(`${where} runs the workflow ${s.workflow}, which is not in the plan`);
      if (s.kind === 'agent' && s.startedBy !== undefined) step(s.startedBy, `${where} startedBy`);
      for (const server of s.kind === 'agent' ? (s.servers ?? []) : []) if (!(server in (plan.servers ?? {}))) problems.push(`${where} uses the tool server ${server}, which is not in the plan's servers`);
      for (const m of s.kind === 'agent' ? (s.sends ?? []) : []) {
        const to = wf.steps[m.to];
        if (to?.kind !== 'agent' || to.items !== undefined || m.to === sKey) problems.push(`${where} sends a message to ${m.to}, which is not another agent step of its workflow run once`);
      }
    }
  }
  problems.push(...nesting(plan, root));
  problems.push(...placeholders(plan));
  if (problems.length) return fail('invalid', `The run plan is not valid: ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? `; and ${problems.length - 5} more` : ''}.`, { problems: problems.length });
  return ok(plan);
}

/**
 * Nested workflows form no cycle (a workflow that runs itself, directly or through others, would
 * open scopes without end), and no chain from the root is deeper than PLAN_LIMITS.depth.
 */
function nesting(plan: RunPlanContract, root: string): string[] {
  const kids = (wf: string): string[] => Object.values(plan.workflows[wf]?.steps ?? {}).flatMap((s) => (s.kind === 'workflow' && s.workflow in plan.workflows ? [s.workflow] : []));
  const problems: string[] = [];
  // depth-first from every workflow, so a cycle the root never reaches is refused too
  const done = new Set<string>();
  const walk = (wf: string, path: string[]): void => {
    if (path.includes(wf)) {
      problems.push(`the workflow ${wf} runs itself (${[...path.slice(path.indexOf(wf)), wf].join(' → ')})`);
      return;
    }
    if (done.has(wf)) return;
    for (const k of kids(wf)) walk(k, [...path, wf]);
    done.add(wf);
  };
  for (const wf of Object.keys(plan.workflows)) walk(wf, []);
  if (problems.length) return problems;
  // no cycle: the longest chain from the root is finite, and is measured
  const depth = (wf: string): number => 1 + Math.max(0, ...kids(wf).map(depth));
  if (root in plan.workflows && depth(root) > PLAN_LIMITS.depth) problems.push(`workflows are nested ${String(depth(root))} deep from ${root}; the most is ${String(PLAN_LIMITS.depth)}`);
  return problems;
}

/**
 * Placeholders (finding F13): the text the engine fills in, one list per field, refused anywhere
 * else, so nothing reaches a worker half filled.
 *
 * - `{run}`: the run id. Everywhere a field is filled.
 * - `{item}`: the item's number; `{line}`: the item's line. Only in an agent step run per item
 *   (and `{line}` also in an agent step of a workflow that only ever runs as copies per item).
 * - `{copy}`: the copy's id (`2`, `2-1`). Only in a workflow that only ever runs as copies (or in
 *   place inside one), and in a copies block's `own` and `copyIn.to`, where it names the new copy.
 * - `{attempt}`: the instance's try. In script and check fields and in an agent step's brief.
 * - `{param:<name>}`: a repository value. Only in an agent brief's text, naming a declared param.
 * - `{n}`: a copy's number in a gather template, filled by the worker that merges.
 * - `{back}`: the try of the step that sent a loop back; `{wrote:<i>}`: the try that last wrote the
 *   brief's output i. Only in an agent brief's `again` (engine/1.11), for a loop the plan has.
 *
 * A path field (everything but the brief's text) holds no other `{…}`. The brief's text is prose
 * written by people, so only the names above are placeholders there.
 */
export const PLACEHOLDER = /\{(run|item|line|copy|attempt|n|param:[A-Za-z0-9_-]+)\}/g;
/** The placeholders of a brief's `again` (engine/1.11): the brief's own, `{back}`, and `{wrote:<i>}`. */
export const AGAIN_PLACEHOLDER = /\{(run|item|line|copy|attempt|back|wrote:[0-9]+|param:[A-Za-z0-9_-]+)\}/g;
const ANY_BRACES = /\{[^{}\s]*\}/g;

/** Every route a step has: a script's or check's pass and fail, a gate's answers. */
function routesOf(st: z.infer<typeof RunPlanSchema>['workflows'][string]['steps'][string]): Array<z.infer<typeof Route>> {
  if (st.kind === 'script' || st.kind === 'check') return [st.pass, st.fail];
  if (st.kind === 'gate') return Object.values(st.routes);
  return [];
}

function placeholders(plan: RunPlanContract): string[] {
  const problems: string[] = [];
  // which workflows always run as copies (per item, or at all), seen through every block that runs them
  const runners = new Map<string, Array<{ wf: string; copies?: { items: boolean } }>>();
  for (const [wfKey, wf] of Object.entries(plan.workflows))
    for (const st of Object.values(wf.steps))
      if (st.kind === 'workflow') runners.set(st.workflow, [...(runners.get(st.workflow) ?? []), { wf: wfKey, ...(st.copies ? { copies: { items: !!st.copies.items } } : {}) }]);
  const always = (wf: string, perItem: boolean, seen: string[] = []): boolean => {
    const rs = runners.get(wf) ?? [];
    if (!rs.length || seen.includes(wf)) return false;
    return rs.every((r) => (r.copies ? !perItem || r.copies.items : always(r.wf, perItem, [...seen, wf])));
  };
  for (const [wfKey, wf] of Object.entries(plan.workflows)) {
    const inCopy = always(wfKey, false);
    const inItemCopy = always(wfKey, true);
    for (const [sKey, st] of Object.entries(wf.steps)) {
      const where = `${wfKey}.${sKey}`;
      const field = (text: string, what: string, allowed: readonly string[], prose = false, again = false) => {
        for (const m of text.matchAll(again ? AGAIN_PLACEHOLDER : prose ? PLACEHOLDER : ANY_BRACES)) {
          const name = m[0].slice(1, -1);
          const key = name.startsWith('param:') ? 'param' : name.startsWith('wrote:') ? 'wrote' : name;
          if (key === 'wrote' && st.kind === 'agent' && Number(name.slice('wrote:'.length)) >= st.brief.outputs.length) {
            problems.push(`${where} ${what} has ${m[0]}, but its brief has ${String(st.brief.outputs.length)} outputs`);
            continue;
          }
          if (!allowed.includes(key)) problems.push(`${where} ${what} has ${m[0]}, which is not filled there`);
          else if (key === 'param' && st.kind === 'agent' && !st.brief.params.some((x) => `param:${x.name}` === name)) problems.push(`${where} ${what} has ${m[0]}, which its brief does not declare`);
        }
      };
      const copy = inCopy ? ['copy'] : [];
      if (st.kind === 'agent') {
        const perItem = st.items ? ['item', 'line'] : inItemCopy ? ['line'] : [];
        const base = ['run', 'attempt', ...copy, ...(st.items ? ['item'] : [])];
        field(st.brief.text, 'brief', ['run', 'attempt', 'param', ...copy, ...perItem], true);
        // a try a loop sent back: only a loop that goes back to this step names it
        const loops = new Set(Object.values(wf.steps).flatMap((x) => routesOf(x).flatMap((r) => ('loop' in r && r.loop.to === sKey ? [r.loop.key] : []))));
        for (const [key, t] of Object.entries(st.brief.again ?? {})) {
          if (!loops.has(key)) problems.push(`${where} says what loop ${key} sends back, but no loop of ${wfKey} goes back to it by that key`);
          field(t, `again (${key})`, ['run', 'attempt', 'param', 'back', 'wrote', ...copy, ...perItem], true, true);
        }
        for (const o of st.brief.outputs) field(o, 'output', base);
        if (st.brief.question !== undefined) field(st.brief.question, 'question file', base);
        for (const m of st.sends ?? []) field(m.file, `message to ${m.to}`, base);
        // asking is declared once: a step that may ask names its question file, and only such a step has one
        if (st.canAsk !== (st.brief.question !== undefined)) problems.push(st.canAsk ? `${where} may ask the person, but names no question file to ask through` : `${where} names a question file, but may not ask the person`);
        if (st.brief.question !== undefined && st.brief.outputs.includes(st.brief.question)) problems.push(`${where} names ${st.brief.question} as both an output and its question file`);
        for (const c of st.brief.checks) for (const a of c.args) field(a, `check ${c.name}`, base);
        if (st.items) field(st.items.list, 'item list', ['run', ...copy]);
        // a brief run per item names its item, or the agent could not tell which one is its own
        if (st.items && !/\{(item|line)\}/.test(st.brief.text)) problems.push(`${where} runs per item, but its brief names neither {item} nor {line}`);
      }
      if (st.kind === 'script' || st.kind === 'check') {
        const allowed = ['run', 'attempt', ...copy];
        for (const a of st.args) field(a, 'argument', allowed);
        for (const t of st.tries) field(t, 'tries', allowed);
        if (st.stdout !== undefined) field(st.stdout, 'stdout', allowed);
        if (st.failReport !== undefined) field(st.failReport, 'report', allowed);
      }
      if (st.kind === 'gate') for (const x of st.show) field(x, 'show', ['run', ...copy]);
      if (st.kind === 'workflow') {
        for (const c of st.copyIn) {
          field(c.from, 'copy-in source', ['run', ...copy]);
          field(c.to, 'copy-in target', ['run', ...(st.copies ? ['copy'] : copy)]);
        }
        if (st.copies) {
          if (st.copies.items) field(st.copies.items.list, 'item list', ['run', ...copy]);
          if (st.copies.items && st.copies.own === undefined) problems.push(`${where} runs a copy per item, but names no file for each copy's own item`);
          if (st.copies.own !== undefined) field(st.copies.own, 'own item file', ['run', 'copy']);
          for (const g of st.copies.gather) {
            field(g.out, 'gather output', ['run', ...copy]);
            field(g.tpl, 'gather template', ['run', 'n', ...copy]);
          }
        }
      }
    }
  }
  return problems;
}

/* The plan's parts, as the engine reads them (equal to @flowbench/core's compiler types). */
export type PlanWf = RunPlanContract['workflows'][string];
export type PlanStep = PlanWf['steps'][string];
export type PlanAgent = Extract<PlanStep, { kind: 'agent' }>;

/** Every harness a plan's agent steps name (ADR-0043), in order of first use; steps that name none run on the engine's default. */
export function planHarnesses(plan: { workflows: Record<string, { steps: Record<string, { kind: string; harness?: string | undefined }> }> }): string[] {
  const out: string[] = [];
  for (const wf of Object.values(plan.workflows)) for (const s of Object.values(wf.steps)) if (s.kind === 'agent' && s.harness !== undefined && !out.includes(s.harness)) out.push(s.harness);
  return out;
}
export type PlanScript = Extract<PlanStep, { kind: 'script' | 'check' }>;
export type PlanGate = Extract<PlanStep, { kind: 'gate' }>;
export type PlanWorkflow = Extract<PlanStep, { kind: 'workflow' }>;
export type PlanEnd = Extract<PlanStep, { kind: 'end' }>;
export type PlanRoute = z.infer<typeof Route>;
export type PlanLoop = z.infer<typeof Loop>;
export type PlanItems = z.infer<typeof Items>;
export type RunPolicy = NonNullable<RunPlanContract['policy']>;

/** A plan with no workflows: the state of a run before it starts. */
export const EMPTY_PLAN: RunPlanContract = { format: RUN_PLAN_FORMAT, workflows: {}, entries: [] };
