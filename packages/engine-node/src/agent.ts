/**
 * The agent worker: one turn of an agent instance through a harness (ACP today), then what its
 * outputs hold. It sends the agent only what the engine gives it: the brief, or what the session
 * is told (the person's words, a check's output). Nothing of the platform's own.
 *
 * How a turn is run is the runner's: the app's ACP client, or a fake in tests. The worker keeps no
 * state between turns: the session to continue comes in the effect, from the run's log.
 */
import { isAbsolute, relative, resolve } from 'node:path';
import type { Binding, EffectInput, EffectResult, Need, PlanServer } from '@flowbench/contracts';
import type { WorkerCtx } from '@flowbench/engine';
import { filesInCheckout, type RunPlace, type Workspace } from './workspace.js';

export interface TurnCall {
  runId: string;
  inst: string;
  /** The agent as the harness names it (`.claude/agents/<agent>.md`). */
  agent: string;
  /** The coding-agent CLI to start (a compile target id, ADR-0043); absent: the runner's default agent. */
  harness?: string;
  /** The model and effort to set the session to (ACP config options), where its CLI's files cannot say them. */
  model?: string;
  effort?: string;
  step: string;
  cwd: string;
  /** The first message of a new session, or what a continued session is told. */
  text: string;
  /** Continue this session; absent: a new one. A runner that can no longer continue it starts a new one from `brief` + `text`. */
  session?: string;
  /** ADR-0063: `session` must be continued: a runner that cannot fails the turn, naming why, and never starts a new session in its place. */
  keep?: true;
  brief: string;
  item?: string;
  /** Kinds of outside tool it needs; the runner gives it the servers its repository picked. */
  needs?: Need[];
  /** The servers the run bound to those needs (RunStarted): the runner gives the agent exactly these. */
  bindings?: Binding[];
  /** Every tool server the turn is given (ADR-0047): by session name, its server, the plan's definition when pinned. */
  servers?: Array<{ as: string; server: string; def?: PlanServer | undefined }>;
  /** The run's repository as its host names it (ADR-0047 amendment 1): what a server's `${FLOWBENCH_REPOSITORY}` is filled with. */
  repository?: string;
  /** `{param:<name>}` left in the text and brief, to fill from the secret store under `secret`; never logged. */
  secrets?: Array<{ param: string; secret: string }>;
  /** Secrets the agent's process never inherits from the machine, by name (ADR-0048 amendment 5: the run's push credential). */
  withheld?: readonly string[];
  /** Folders the agent may read besides its own (the run's files live in the main checkout). */
  readDirs: string[];
  ctx: WorkerCtx;
}

export interface TurnEnd {
  stopReason: string;
  last: string;
  session?: string;
  error?: string;
  tokens?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  /** The model that answered, as the harness reports it. */
  model?: string;
  /** The end of what the agent process wrote to stderr during the turn (ADR-0051), at most `STDERR_MAX` characters. */
  stderr?: string;
}

export type TurnRunner = (c: TurnCall) => Promise<TurnEnd>;

/**
 * The folders an agent may use besides none (W13, ADR-0049): in the run checkout, only its own,
 * which holds the run's files; in a worktree, its own and the run's files folder its link resolves
 * to, never the whole checkout (whose sources it must not edit by mistake). A run started on the
 * old layout keeps what it had: its own folder, the checkout and the files folder beside it.
 */
/**
 * ADR-0049, checked before every turn: an agent works in the run's checkout or one of its
 * worktrees, and every folder it is given lies there too. Anything else is the platform's own
 * fault (an agent shown the engine's data folder joins plan paths onto it), never run.
 */
export function proveAgentFolders(place: RunPlace, cwd: string, dirs: readonly string[]): void {
  // a run started before layout 2 keeps its files/ folder beside the checkout, as it had
  const roots = filesInCheckout(place) ? [place.checkout, place.worktrees] : [place.checkout, place.worktrees, place.files];
  const inside = (p: string) => roots.some((root) => {
    const rel = relative(resolve(root), resolve(p));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  });
  for (const d of [cwd, ...dirs]) if (!inside(d)) throw new Error(`Platform fault: an agent of run ${place.runId} would be given ${d}, which is outside the run's checkout and worktrees (ADR-0049). Nothing was run.`);
}

export function readDirsOf(place: RunPlace, cwd: string): string[] {
  if (!filesInCheckout(place)) return [...new Set([cwd, place.checkout, place.files])];
  return cwd === place.checkout ? [cwd] : [cwd, place.files];
}

export async function runTurn(ws: Workspace, runner: TurnRunner, e: Extract<EffectInput, { kind: 'turn' }>, ctx: WorkerCtx, withheld: readonly string[] = []): Promise<EffectResult> {
  const cwd = e.cwd ?? ws.place.checkout;
  // the brief and the person's words go to the agent exactly as the engine wrote them: a run path
  // (`.work/runs/<run>/…`) names the run's files from wherever the agent works (ADR-0035)
  const brief = e.prompt;
  // a session goes on only when the effect names one and words to tell it (the engine's rule, W12)
  const goOn = !e.fresh && e.session !== undefined && e.say !== undefined ? { session: e.session, say: e.say } : undefined;
  const text = goOn === undefined ? brief : goOn.say;
  // `.work/runs/<run>` reaches the run's files from every worktree of the run, the workflow's own too (ADR-0035)
  await ws.linkWorktrees(ctx.signal);
  // the harness files the agent reads get the run's settings where the workflow named them (ADR-0041)
  if (e.fill !== undefined && e.fill.files.length > 0) await ws.fill(cwd, e.fill.files, e.fill.params, ctx.signal);
  const readDirs = readDirsOf(ws.place, cwd);
  proveAgentFolders(ws.place, cwd, readDirs);
  const end = await runner({
    runId: ws.place.runId,
    inst: e.inst,
    agent: e.agent,
    ...(e.harness !== undefined ? { harness: e.harness } : {}),
    ...(e.model !== undefined ? { model: e.model } : {}),
    ...(e.effort !== undefined ? { effort: e.effort } : {}),
    step: e.step,
    cwd,
    text,
    ...(goOn === undefined ? {} : { session: goOn.session }),
    ...(goOn !== undefined && e.keep === true ? { keep: true as const } : {}),
    brief,
    ...(e.item !== undefined ? { item: e.item } : {}),
    ...(e.needs !== undefined && e.needs.length > 0 ? { needs: e.needs } : {}),
    ...(e.bindings !== undefined && e.bindings.length > 0 ? { bindings: e.bindings } : {}),
    ...(e.servers !== undefined && e.servers.length > 0 ? { servers: e.servers } : {}),
    ...(e.repository !== undefined ? { repository: e.repository } : {}),
    ...(e.secrets !== undefined && e.secrets.length > 0 ? { secrets: e.secrets } : {}),
    ...(withheld.length > 0 ? { withheld } : {}),
    readDirs,
    ctx,
  });
  if (ctx.signal.aborted) throw new Error('Stopped.');
  // a worktree the agent made during the turn: what it wrote there under `.work/runs/<run>` is taken in
  await ws.linkWorktrees(ctx.signal);
  return {
    kind: 'turn',
    stopReason: end.stopReason,
    last: end.last,
    ...(end.session !== undefined ? { session: end.session } : {}),
    ...(end.error !== undefined ? { error: end.error } : {}),
    ...(end.tokens !== undefined ? { tokens: end.tokens } : {}),
    ...(end.model !== undefined ? { model: end.model } : {}),
    ...(end.stderr !== undefined ? { stderr: end.stderr } : {}),
    // what its outputs hold now, where it worked
    hashes: ws.hashes(e.outputs, e.cwd),
  };
}
