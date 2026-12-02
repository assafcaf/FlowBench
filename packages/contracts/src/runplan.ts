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
});

const Route = z.union([z.strictObject({ go: z.strictObject({ skip: z.array(z.string().min(1)) }) }), z.strictObject({ loop: Loop }), z.strictObject({ halt: z.literal(true) })]);

const Items = z.strictObject({
  list: z.string().min(1),
  match: z.string().min(1).optional(),
  max: count(PLAN_LIMITS.groupMax),
  first: z.boolean(),
});

const Base = { id, key: z.string().min(1), name: z.string().min(1) };

const Trigger = z.strictObject({ ...Base, kind: z.literal('trigger') });

const Brief = z.strictObject({
  text,
  outputs: z.array(z.string().min(1)),
  checks: z.array(z.strictObject({ name: z.string().min(1), script: z.string().min(1), args: z.array(text) })),
  params: z.array(z.strictObject({ name: z.string().min(1), optional: z.boolean().optional() })),
});

const Agent = z.strictObject({
  ...Base,
  kind: z.literal('agent'),
  agent: z.string().min(1),
  me: z.string().min(1),
  canAsk: z.boolean(),
  worktree: z.boolean(),
  commit: z.boolean(),
  items: Items.optional(),
  brief: Brief,
  startedBy: id.optional(),
  talksTo: z.array(id),
  needs: z.array(z.strictObject({ capability: z.string().min(1), optional: z.boolean() })).optional(),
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

export const RunPlanSchema = z.strictObject({
  format: z.literal(RUN_PLAN_FORMAT),
  workflows: z.record(id, Workflow),
  entries: z.array(z.strictObject({ command: z.string().min(1), workflow: id, trigger: id })),
  policy: z.strictObject({ checkTries: count(PLAN_LIMITS.policyMax).optional(), sameAsks: count(PLAN_LIMITS.policyMax).optional() }).optional(),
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
    }
  }
  problems.push(...nesting(plan, root));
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

/* The plan's parts, as the engine reads them (equal to @flowbench/core's compiler types). */
export type PlanWf = RunPlanContract['workflows'][string];
export type PlanStep = PlanWf['steps'][string];
export type PlanAgent = Extract<PlanStep, { kind: 'agent' }>;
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
