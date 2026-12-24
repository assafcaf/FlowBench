/**
 * The run plan: what each step of a workflow does at run time, as data (docs/engine.md), so the
 * platform's engine walks a run with no orchestrator: which steps run in which stage, which agent
 * an agent step starts and with what brief, how a script or check is called, what a gate asks and
 * where each answer, verdict or outcome leads (go on, skip a branch, take a loop, halt).
 *
 * Paths keep the Model's templates: `{run}` (the run id), `{item}` (an item number), `{copy}`,
 * `{attempt}` (a number `fb.sh next-path` gives). The engine fills them in.
 */
import { RUN_PLAN_FORMAT } from '@flowbench/contracts';
import type { AgentStep, CheckStep, McpServerDef, PluginDef, Connection, EndStep, GateStep, ScriptStep, Slug, Step, TriggerStep, WorkflowStep } from '@flowbench/schema';
import { decisionsOf, shownName } from '../graph/index.js';
import { needsOf, providersOf, type Need } from '../needs/index.js';
import { briefOf, definitionParams, type PlanBrief } from './brief.js';
import { CHECK_FAIL, CHECK_PASS, type Model, type WfInfo } from './model.js';
import { MERGE_TRIES, keyOf } from './fbsh.js';
import { COPY_DIR, gathered, ownList, relRun } from './paths.js';
import { must } from '../fault.js';
import { harnessOfAgent, resolveTargets } from './targets/config.js';
import { effortFor, modelFor } from './targets/exec.js';

/** The plan's format is the contract's: one constant, so the compiler and the engine name the same format. */
export { RUN_PLAN_FORMAT };

/** Where an answer, a verdict or a report leads. */
export type PlanRoute =
  /** Go on: mark these steps `skip` (the branches not taken), then the next stage. */
  | { go: { skip: string[] } }
  /** Send the run back through a loop (`fb.sh attempt`). */
  | { loop: PlanLoop }
  /** Stop and ask the person (`fb.sh halt`). */
  | { halt: true };

export interface PlanLoop {
  /** The loop's key (`<wf>.<connection>`), or a merge loop's (`<step key>.merge`). */
  key: string;
  max: number;
  /** The state keys `fb.sh attempt` clears (the steps it runs again). */
  resets: string[];
  /** The step it goes back to. */
  to: Slug;
  /** Where the run goes when it ran out of tries: a step of this workflow, or a halt. */
  exhausted: Slug; // or 'halt'
}

/** A list a step runs over, one instance per item. */
export interface PlanItems {
  /** The list file (a path template). */
  list: string;
  /** The regular expression an item line matches (artifact `items`); absent: list lines or a JSON array. */
  match?: string;
  /** How many at once. */
  max: number;
  /** Stop after the first DONE (`join: first`). */
  first: boolean;
}

interface PlanBase {
  id: Slug;
  /** The fb.sh state key: `<wf>.<id>`. */
  key: string;
  name: string;
}

export interface PlanTrigger extends PlanBase {
  kind: 'trigger';
  /** Where each output is written (path templates): the engine writes the run's start inputs there, by port, before any step (ADR-0036). */
  inputs?: Array<{ port: string; path: string }>;
}

export interface PlanAgent extends PlanBase {
  kind: 'agent';
  /** The emitted agent name (`.claude/agents/<agent>.md`). */
  agent: string;
  /**
   * The coding-agent CLI the engine starts for it (ADR-0043): the agent's `harness`, else the
   * workflow's first target. `model` and `effort` are set where that CLI's files cannot carry them
   * (Codex, Pi: the engine picks them in the session); Claude Code reads them from its agent file.
   * The compiler always names it; a plan stored before it did runs on the engine's default agent.
   */
  harness?: string;
  model?: string;
  effort?: string;
  /** Its instance name in the run's state: `<id>`, or `<id>-<n>` per item. */
  me: string;
  canAsk: boolean;
  /** Its agent works in its own git worktree and reports `branch=`; the run integrates it. */
  worktree: boolean;
  /** Commit the run checkout before it starts (worktrees start from the last commit). */
  commit: boolean;
  items?: PlanItems;
  /** What the engine sends it and how it knows the step is done: the workflow's own words only (brief.ts). */
  brief: PlanBrief;
  /** An agent step that dispatches it (a terminal orchestrator's agent starts it); the engine starts it itself once that step is done. */
  startedBy?: Slug;
  /** Steps it talks to while both run (live messages, peers). */
  talksTo: Slug[];
  sends?: Array<{ to: Slug; file: string }>;
  /** Kinds of outside tool it needs (needs/index.ts): the engine gives it the servers of the plugin the repo picked. */
  needs?: Need[];
  /** Its agent's own plugins' tool servers, by name in the plan's `servers` (ADR-0047). */
  servers?: string[];
  /** Harness files its agent reads that name a repository setting as `{param:<name>}` (its definition, rules, skills; dressed paths, every target): the engine fills them in where the agent works before each turn (ADR-0041). */
  fills?: string[];
}

export interface PlanScript extends PlanBase {
  kind: 'script' | 'check';
  /** The script's name in the manifest (`fb.sh script|check … <name>`). */
  script: string;
  /** Its arguments, as path templates. */
  args: string[];
  timeout?: number;
  /** `--stdout <relpath>`: where its output is written (script steps). */
  stdout?: string;
  /** Run-relative templates numbered per try (`fb.sh next-path` gives each). */
  tries: string[];
  /** Script: OK goes on, FAILED halts. Check: PASS and FAIL each lead somewhere. */
  pass: PlanRoute;
  fail: PlanRoute;
  /** Check: the feedback a loop on FAIL keeps: the report the script wrote (a run-relative template), else its last output lines. */
  failReport?: string;
}

export interface PlanGate extends PlanBase {
  kind: 'gate';
  question: string;
  answers: string[];
  /** Answers that need a comment (the ones that send the run back). */
  commentOn: string[];
  /** Paths the person sees (`fb.sh wait --show`). */
  show: string[];
  ask?: string;
  routes: Record<string, PlanRoute>;
}

export interface PlanWorkflow extends PlanBase {
  kind: 'workflow';
  workflow: Slug;
  /** Inputs to copy where the nested workflow's own Trigger reads them (one it can also be started with). */
  copyIn: Array<{ from: string; to: string }>;
  /** Run as copies by a runner agent, one per item (or one copy), instead of in place. */
  copies?: {
    runner: string;
    me: string;
    /** The nested workflow's name (`<ns><id>-run`), kept for older readers. */
    skill: string;
    items?: PlanItems;
    max: number;
    first: boolean;
    /** After the copies: `fb.sh gather <out> <key> <tpl>` for each merged output. */
    gather: Array<{ out: string; tpl: string }>;
    /** Per item: where each copy's own item list (its one line) is written; its steps read it there. */
    own?: string;
  };
}

export interface PlanEnd extends PlanBase {
  kind: 'end';
  result: string;
  /** What the workflow asks to deliver (words for the person; the engine never publishes). */
  deliver?: string;
}

export type PlanStep = PlanTrigger | PlanAgent | PlanScript | PlanGate | PlanWorkflow | PlanEnd;

export interface PlanWf {
  id: Slug;
  name: string;
  /** Step ids per stage; stage 0 holds the triggers (and steps only a loop sends the run to). */
  stages: Slug[][];
  steps: Record<Slug, PlanStep>;
  /** Started with a command (not only run as a block). */
  isRoot: boolean;
}

export interface RunPlan {
  format: typeof RUN_PLAN_FORMAT;
  workflows: Record<Slug, PlanWf>;
  /** The entry commands: command (with its namespace, no slash) → root workflow. */
  entries: Array<{ command: string; workflow: Slug; trigger: Slug }>;
  /**
   * What the run does on its own when an agent's work falls short; absent: the defaults. The
   * engine reads these and has no policy of its own.
   */
  policy?: RunPolicy;
  /** Every tool server the version's agents and needs may use, as its plugin defines it (ADR-0047): pinned with the version; the engine fills only `${NAME}`s. */
  servers?: Record<string, PlanServer>;
}

/** A plugin's server as the plan pins it (contracts `PlanServer`). */
export type PlanServer =
  | { transport: 'stdio'; command: string; args: string[]; env: Record<string, string> }
  | { transport: 'http' | 'sse'; url: string; headers: Record<string, string> };

function planServer(d: McpServerDef): PlanServer {
  // F22 refuses a server without its command or url before a plan is made, so `must` only guards a caller that skipped validation
  return d.transport === 'stdio' ? { transport: 'stdio', command: must(d.command, `server ${d.name}'s command`), args: [...(d.args ?? [])], env: { ...(d.env ?? {}) } } : { transport: d.transport, url: must(d.url, `server ${d.name}'s url`), headers: { ...(d.headers ?? {}) } };
}

/** The servers a run of the model may give a turn: its used agents' plugins', and every plugin that provides a need some step has. */
function serversOfPlan(m: Model): Record<string, PlanServer> {
  const out: Record<string, PlanServer> = {};
  const add = (p: PluginDef) => {
    for (const x of p.servers) out[x.name] ??= planServer(x);
  };
  for (const p of m.usedPlugins) add(p);
  const caps = new Set(m.wfs.flatMap((i) => i.g.steps.flatMap((st) => needsOf(st).map((n) => n.capability))));
  for (const c of caps) for (const p of providersOf(m.file, c)) add(p);
  return out;
}

export interface RunPolicy {
  /** How often a failed output check goes back to the agent, its output as is, before the step halts (default 2). */
  checkTries?: number;
  /** How often an agent may ask the very same question in a row before its step halts (default 3). */
  sameAsks?: number;
}

/** The plan of every workflow in the model (pure). */
export function runPlanOf(m: Model, targets?: readonly string[]): RunPlan {
  const runs = agentRuns(m, targets);
  const workflows: Record<Slug, PlanWf> = {};
  for (const info of m.wfs) workflows[info.wf.id] = planWf(m, info, runs);
  const entries: RunPlan['entries'] = [];
  for (const info of m.wfs) {
    if (!info.isRoot) continue;
    for (const s of info.g.steps) if (s.kind === 'trigger' && s.on !== 'called') entries.push({ command: m.ns + (s.command ?? s.id), workflow: info.wf.id, trigger: s.id });
  }
  const servers = serversOfPlan(m);
  return { format: RUN_PLAN_FORMAT, workflows, entries, ...(Object.keys(servers).length ? { servers } : {}) };
}

/** How each library agent runs (ADR-0043): its harness, and the model and effort that harness's session takes. */
type AgentRun = Pick<PlanAgent, 'harness' | 'model' | 'effort'>;

function agentRuns(m: Model, override?: readonly string[]): Map<string, AgentRun> {
  const out = new Map<string, AgentRun>();
  const targets = resolveTargets(m.file, override);
  for (const a of m.agents.values()) {
    const harness = harnessOfAgent(m.file, a, override);
    const t = harness === 'claude' ? undefined : targets.find((x) => x.id === harness);
    const model = t ? modelFor(a, t) : undefined;
    const effort = t ? effortFor(a, t) : undefined;
    out.set(a.name, { harness, ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) });
  }
  return out;
}

function planWf(m: Model, info: WfInfo, runs: ReadonlyMap<string, AgentRun>): PlanWf {
  const wf = info.wf.id;
  const steps: Record<Slug, PlanStep> = {};
  for (const s of info.g.steps) steps[s.id] = planStep(m, info, s, runs);
  return { id: wf, name: info.wf.name, stages: info.st.stages.map((ids) => [...ids]), steps, isRoot: info.isRoot };
}

function planStep(m: Model, info: WfInfo, s: Step, runs: ReadonlyMap<string, AgentRun>): PlanStep {
  const wf = info.wf.id;
  const base = { id: s.id, key: keyOf(wf, s.id), name: shownName(s) };
  switch (s.kind) {
    case 'trigger':
      return triggerPlan(m, info, s, base);
    case 'agent':
      return agentPlan(m, info, s, base, runs);
    case 'script':
      return scriptPlan(m, info, s, base);
    case 'check':
      return checkPlan(m, info, s, base);
    case 'gate':
      return gatePlan(m, info, s, base);
    case 'workflow':
      return workflowPlan(m, info, s, base);
    case 'end':
      return endPlan(m, s, base);
  }
}

/** A trigger people start a run with names where each start input goes (ADR-0036); one only a block calls gets its inputs from that block. */
function triggerPlan(m: Model, info: WfInfo, s: TriggerStep, base: PlanBase): PlanTrigger {
  if (s.on === 'called') return { ...base, kind: 'trigger' };
  const wf = info.wf.id;
  const inputs: Array<{ port: string; path: string }> = [];
  for (const p of must(info.ports.get(s.id), 'info.ports.get(s.id)').outputs) {
    const path = m.outPaths(wf, s.id, p.name)[0]?.path;
    if (path) inputs.push({ port: p.name, path });
  }
  return { ...base, kind: 'trigger', ...(inputs.length ? { inputs } : {}) };
}

function itemsOf(m: Model, wf: Slug, disp: Connection): PlanItems | undefined {
  if (!disp.forEach) return undefined;
  const list = m.outPaths(wf, disp.from.step, disp.forEach)[0]?.path;
  if (!list) return undefined;
  const match = m.itemsOf(wf, disp);
  return { list, ...(match ? { match } : {}), max: disp.fanOut ?? 1, first: disp.join === 'first' };
}

function agentPlan(m: Model, info: WfInfo, s: AgentStep, base: PlanBase, runs: ReadonlyMap<string, AgentRun>): PlanAgent {
  const wf = info.wf.id;
  const disp = m.dispatchIn(wf, s.id);
  const by = m.dispatcher(wf, s.id);
  const items = disp ? itemsOf(m, wf, disp) : undefined;
  const fills = definitionParams(m, s).files;
  const agent = m.agents.get(s.agent);
  const own = agent === undefined ? [] : m.serversOf(agent).map((x) => x.server.name);
  return {
    ...base,
    kind: 'agent',
    agent: m.agentName(s.agent),
    ...must(runs.get(s.agent), 'the agent of an agent step'),
    me: m.instanceName(wf, s.id),
    canAsk: !!s.canAskHuman,
    worktree: m.inWorktree(s),
    commit: m.startsWorktree(wf, s),
    ...(items ? { items } : {}),
    brief: briefOf(m, info, s),
    ...(by ? { startedBy: by.id } : {}),
    talksTo: m.liveWith(wf, s.id),
    ...(needsOf(s).length ? { needs: needsOf(s) } : {}),
    ...(own.length ? { servers: own } : {}),
    ...(sendsOf(m, info, s).length ? { sends: sendsOf(m, info, s) } : {}),
    ...(fills.length ? { fills } : {}),
    // ADR-0063: only `keep` is written; the default adds nothing, so a plan made before is unchanged (ADR-0058)
    ...(s.session === 'keep' ? { session: 'keep' as const } : {}),
    // ADR-0069: the limit that applies (the step's, else its agent's); none adds nothing (ADR-0058)
    ...(tokenLimit(m, s) !== undefined ? { maxTokens: tokenLimit(m, s) } : {}),
  };
}

/** ADR-0069: what one try of an agent step may spend: its own limit, else its agent's. */
function tokenLimit(m: Model, s: AgentStep): number | undefined {
  return s.limits?.maxTokens ?? m.agents.get(s.agent)?.limits?.maxTokens;
}

/**
 * Its message connections the engine delivers (ADR-0019): a note to another agent step of the
 * workflow that runs once, when both may be working (the same stage). A note to a later step is
 * read from its file when that step runs (its brief names it); one to an earlier step only waits.
 */
function sendsOf(m: Model, info: WfInfo, s: AgentStep): Array<{ to: Slug; file: string }> {
  const wf = info.wf.id;
  const out: Array<{ to: Slug; file: string }> = [];
  for (const c of m.messagesFrom(wf, s.id)) {
    if (m.messageMode(wf, c) !== 'live' || c.to.step === s.id) continue;
    const to = info.g.byId.get(c.to.step);
    if (to?.kind !== 'agent' || m.itemized(wf, to.id) || c.from.port === undefined) continue;
    const file = m.outPaths(wf, s.id, c.from.port)[0]?.path;
    if (file && !out.some((x) => x.to === c.to.step && x.file === file)) out.push({ to: c.to.step, file });
  }
  return out;
}

/** The run-relative templates numbered per try in some texts (`{attempt}`). */
function triesIn(texts: string[]): string[] {
  const out = new Set<string>();
  for (const t of texts) for (const x of t.matchAll(/[^\s`"]*\{attempt\}[^\s`"]*/g)) out.add(relRun(x[0]) ?? x[0]);
  return [...out];
}

function loopOf(m: Model, wf: Slug, c: Connection): PlanLoop {
  return { key: keyOf(wf, c.id), max: c.maxAttempts ?? 1, resets: m.loopResets(wf, c), to: c.to.step, exhausted: c.onExhausted ?? 'halt', ...(c.maxTokens !== undefined ? { maxTokens: c.maxTokens } : {}) };
}

function routeOf(m: Model, wf: Slug, id: Slug, port: string, ports: string[]): PlanRoute {
  const loop = m.loopAt(wf, id, port);
  if (loop) return { loop: loopOf(m, wf, loop) };
  return { go: { skip: m.skipsFor(wf, id, port, ports).map((x) => keyOf(wf, x)) } };
}

function scriptPlan(m: Model, info: WfInfo, s: ScriptStep, base: PlanBase): PlanScript {
  const wf = info.wf.id;
  const sc = must(m.scripts.get(s.script), 'm.scripts.get(s.script)');
  const args = m.args(wf, s);
  let stdout: string | undefined;
  for (const [port, how] of Object.entries(s.writes ?? {})) {
    if (how !== 'stdout') continue;
    const p = must(m.outPaths(wf, s.id, port)[0], 'm.outPaths(wf, s.id, port)[0]').path;
    stdout = relRun(p) ?? p;
  }
  return {
    ...base,
    kind: 'script',
    script: sc.name,
    args,
    ...(s.timeoutSeconds ? { timeout: s.timeoutSeconds } : {}),
    ...(stdout ? { stdout } : {}),
    tries: triesIn([...args, ...(stdout ? [stdout] : [])]),
    pass: { go: { skip: [] } },
    fail: { halt: true },
  };
}

function checkPlan(m: Model, info: WfInfo, s: CheckStep, base: PlanBase): PlanScript {
  const wf = info.wf.id;
  const sc = must(m.scripts.get(s.script), 'm.scripts.get(s.script)');
  const args = m.args(wf, s);
  const ports = [CHECK_PASS, CHECK_FAIL];
  const failPath = must(m.outPaths(wf, s.id, CHECK_FAIL)[0], 'm.outPaths(wf, s.id, CHECK_FAIL)[0]').path;
  const rel = relRun(failPath);
  const writesReport = (s.args ?? []).some((x) => /\{\{\s*out\.fail\s*\}\}/.test(x));
  return {
    ...base,
    kind: 'check',
    script: sc.name,
    args,
    ...(s.timeoutSeconds ? { timeout: s.timeoutSeconds } : {}),
    tries: triesIn(args),
    pass: routeOf(m, wf, s.id, CHECK_PASS, ports),
    fail: routeOf(m, wf, s.id, CHECK_FAIL, ports),
    ...(writesReport && rel ? { failReport: rel } : {}),
  };
}

/** A path for `fb.sh wait --show`: a path per item, per try or per copy names its folder. */
const showPath = (p: string) => {
  const i = p.search(/\{(item|attempt)\}|\*/);
  return i < 0 ? p : p.slice(0, i).replace(/\/[^/]*$/, '') || '.';
};

function gatePlan(m: Model, info: WfInfo, s: GateStep, base: PlanBase): PlanGate {
  const wf = info.wf.id;
  const ports = must(info.ports.get(s.id), 'info.ports.get(s.id)');
  const show = [...ports.inputs.map((p) => m.inPaths(wf, s.id, p.name)).flat().map((r) => r.path), ...(s.reads ?? []).map((r) => m.readPath(wf, r))];
  const decisions = decisionsOf(s);
  const routes: Record<string, PlanRoute> = {};
  for (const d of decisions) routes[d] = routeOf(m, wf, s.id, d, decisions);
  return {
    ...base,
    kind: 'gate',
    question: m.prose(s.question).text.replace(/\s*\n\s*/g, ' ').trim(),
    answers: decisions,
    commentOn: decisions.filter((d) => m.loopAt(wf, s.id, d)),
    show: [...new Set(show.map(showPath))],
    ...(s.approvers?.length ? { ask: s.approvers.join(' or ') } : {}),
    routes,
  };
}

function workflowPlan(m: Model, info: WfInfo, s: WorkflowStep, base: PlanBase): PlanWorkflow {
  const wf = info.wf.id;
  const inner = m.info(s.workflow);
  const copyIn: PlanWorkflow['copyIn'] = [];
  const entry = inner.g.steps.find((x) => x.kind === 'trigger');
  if (entry && entry.on !== 'called') {
    for (const p of inner.ports.get(entry.id)?.outputs ?? []) {
      const from = m.inPaths(wf, s.id, p.name)[0];
      const to = m.outPaths(inner.wf.id, entry.id, p.name)[0];
      if (from && to && from.path !== to.path) copyIn.push({ from: from.path, to: to.path });
    }
  }
  const disp = m.dispatchIn(wf, s.id);
  if (!disp) return { ...base, kind: 'workflow', workflow: s.workflow, copyIn };
  const gather = (info.ports.get(s.id)?.outputs ?? []).flatMap((p) => {
    const out = m.outPaths(wf, s.id, p.name)[0]?.path;
    const end = inner.g.steps.find((e) => e.kind === 'end' && (e.inputs ?? []).some((x) => x.name === p.name));
    const per = end ? m.inPaths(inner.wf.id, end.id, p.name)[0]?.path : undefined;
    const outRel = out ? relRun(out) : undefined;
    const perRel = per ? relRun(per) : undefined;
    if (!outRel || !perRel || !gathered(perRel)) return [];
    return [{ out: outRel, tpl: perRel.replace(COPY_DIR, m.copyWfs.has(wf) ? 'copies/{copy}-{n}/' : 'copies/{n}/') }];
  });
  const items = itemsOf(m, wf, disp);
  return {
    ...base,
    kind: 'workflow',
    workflow: s.workflow,
    copyIn,
    copies: { runner: `${m.ns}workflow-runner`, me: m.instanceName(wf, s.id), skill: inner.skill, ...(items ? { items, own: ownList(items.list) } : {}), max: disp.fanOut ?? 1, first: disp.join === 'first', gather },
  };
}

function endPlan(m: Model, s: EndStep, base: PlanBase): PlanEnd {
  return { ...base, kind: 'end', result: s.result ?? 'success', ...(s.deliver ? { deliver: m.prose(s.deliver).text.replace(/\s*\n\s*/g, ' ').trim() } : {}) };
}

/** How often a worktree item whose branch conflicts goes back to its owner. */
export const PLAN_MERGE_TRIES = MERGE_TRIES;
