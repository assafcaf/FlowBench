/**
 * The Gateway's runs, for the web app's run screens (docs/cutover-spec.md §1): runs held on the
 * real engine core in this process, and the Gateway's routes over them as gateway/1.0 answers
 * them. A static `vite preview` has no Gateway, so each browser context gets these.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkRunPlan, type EffectInput, type EffectResult, type EngineEvent } from '@flowbench/contracts';
import { Run, type WorkerCtx } from '@flowbench/engine';
import { ROOT } from './helpers.js';

/** fixtures/pad-like's compiled run plan: the plan of the example project the web tests open. */
export const PAD_PLAN = join(ROOT, 'fixtures/pad-like/runplan.json');

/** What a run's workers do with an effect: their own answer, 'hold' (it stays in flight), or undefined for the default. */
export type Worker = (i: EffectInput, ctx: WorkerCtx) => EffectResult | 'hold' | undefined;

/** A run on the engine core: the Gateway's log of it is its log. */
export interface EngineRun {
  runId: string;
  project: string;
  version: number;
  createdAt: string;
  run: Run;
  log: EngineEvent[];
  /** The files its turns wrote (path → order written). */
  files: ReadonlyMap<string, number>;
  /** What its question files hold (served for any questions/ file), when a test needs their words. */
  question?: string;
  /** Waits until the workers have answered every effect they do not hold. */
  settle(): Promise<void>;
}

const TASKS = ['- T1: Add the theme tokens', '- T2: Wire the theme toggle', '- T3: Remember the choice'];

/**
 * Starts a run of the pad-like plan, with workers that answer every effect at once (each output
 * written, every check and script passing, Implement's list three tasks) unless `worker` says
 * otherwise. Its clock starts `minutesAgo` before now and moves a second each time it is read.
 */
export async function engineRun(o: { runId: string; project: string; version?: number; minutesAgo: number; inputs?: Record<string, string>; worker?: Worker; restartOf?: string; question?: string }): Promise<EngineRun> {
  const plan = checkRunPlan(JSON.parse(readFileSync(PAD_PLAN, 'utf8')), 'ship');
  if (!plan.ok) throw new Error(`${PAD_PLAN}: ${plan.error.message}`);
  let t = Date.now() - o.minutesAgo * 60_000;
  const now = (): string => new Date((t += 1000)).toISOString();
  const log: EngineEvent[] = [];
  const files = new Map<string, number>();
  const errors: unknown[] = [];
  const hashes = (ps: readonly string[]): Record<string, string | null> => Object.fromEntries(ps.map((p) => [p, files.has(p) ? String(files.get(p)) : null]));
  const answer = (i: EffectInput, ctx: WorkerCtx): EffectResult => {
    switch (i.kind) {
      case 'turn':
        ctx.progress({ kind: 'session', session: `s-${ctx.id}` });
        ctx.progress({ kind: 'text', text: `I work on ${i.step}.` });
        for (const p of i.outputs) if (!p.includes('/questions/')) files.set(p, files.size + 1);
        return { kind: 'turn', stopReason: 'end_turn', last: 'Done: wrote it.', session: i.session ?? `s-${i.inst}`, hashes: hashes(i.outputs), tokens: { input: 10, output: 5 } };
      case 'snapshot':
        return { kind: 'snapshot', hashes: hashes(i.paths) };
      case 'list':
        return { kind: 'list', lines: TASKS };
      case 'check':
        return { kind: 'check', passed: true, output: '' };
      case 'script':
        return { kind: 'script', passed: true, output: 'ok' };
      case 'worktree':
        return { kind: 'worktree', dir: `/wt/${i.inst}`, branch: `b/${i.inst}` };
      case 'save':
        return { kind: 'save', branch: `b/${i.inst}` };
      case 'integrate':
        return { kind: 'integrate', ok: true };
      case 'gather':
        return { kind: 'gather', ok: true };
      case 'work':
        return { kind: 'work', branch: `flowbench/${o.runId}`, commits: 2, dirty: 0 };
      case 'commit':
        return { kind: 'commit' };
      case 'files':
        return { kind: 'files' };
      case 'deliver':
        return { kind: 'deliver', delivered: true };
    }
  };
  const run = new Run(o.runId, {
    log: {
      load: () => Promise.resolve([]),
      append: (_id, evs) => {
        log.push(...structuredClone(evs));
        return Promise.resolve();
      },
    },
    now,
    onError: (_r, e) => errors.push(e),
    workers: {
      perform: (i, ctx) => {
        const own = o.worker?.(i, ctx);
        if (own === 'hold') return new Promise<EffectResult>(() => undefined);
        return Promise.resolve(own ?? answer(i, ctx));
      },
    },
  });
  await run.open();
  const p = plan.value;
  const params = Object.fromEntries(Object.values(p.workflows).flatMap((w) => Object.values(w.steps).flatMap((st) => (st.kind === 'agent' ? st.brief.params.map((x) => [x.name, 'npm test']) : []))));
  await run.start({
    plan: p,
    project: o.project,
    versionHash: `sha256:${'1'.repeat(64)}`,
    version: o.version ?? 1,
    harness: `sha256:${'2'.repeat(64)}`,
    place: { repo: 'app', base: 'a'.repeat(40), branch: `flowbench/${o.runId}` },
    bindings: [],
    workflow: 'ship',
    params,
    secrets: {},
    inputs: o.inputs ?? { request: 'Add a dark mode' },
    ...(o.restartOf !== undefined ? { restartOf: o.restartOf } : {}),
  });
  // a held effect never ends, so settled() would not return: wait for the log to stop growing
  const settle = async (): Promise<void> => {
    for (let quiet = 0, n = -1; quiet < 5; ) {
      await new Promise((r) => setTimeout(r, 10));
      quiet = log.length === n ? quiet + 1 : 0;
      n = log.length;
    }
    if (errors.length) throw new Error(`the engine reported: ${errors.map(String).join('; ')}`);
  };
  await settle();
  return { runId: o.runId, project: o.project, version: o.version ?? 1, createdAt: log[0]?.at ?? new Date().toISOString(), run, log, files, settle, ...(o.question !== undefined ? { question: o.question } : {}) };
}

/** The open item of a kind in a run's log (its id), for a test to answer. */
export function asked(r: EngineRun, kind: 'gate' | 'question'): string {
  const answered = new Set(r.log.flatMap((e) => (e.type === 'Answered' ? [e.item] : [])));
  const it = [...r.log].reverse().find((e) => e.type === 'AskedPerson' && e.kind === kind && !answered.has(e.item));
  if (it?.type !== 'AskedPerson') throw new Error(`${r.runId} asks no ${kind}`);
  return it.item;
}

/** What the fake Gateway holds and what the page sent it. */
export interface GatewayState {
  person: string;
  runs: EngineRun[];
  commands: Array<{ runId: string; type: string; body: Record<string, unknown> }>;
  starts: Array<Record<string, unknown>>;
  /** What a start makes (default: none, and the start is refused). */
  onStart?: (body: Record<string, unknown>) => Promise<EngineRun>;
}

export const gatewayState = (person = 'e2e'): GatewayState => ({ person, runs: [], commands: [], starts: [] });

/**
 * The Gateway's routes for a browser context (`/__flowbench/gateway/v1/me` and `/v1/runs…`). A
 * command goes to the run as the engine takes it; the page reads what it changed again, as it does
 * after every action (the live stream, ADR-0050, brings nothing new here).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function gatewayRuns(ctx: any, st: GatewayState): Promise<void> {
  const status = (r: EngineRun): string => (r.log.some((e) => e.type === 'RunEnded') ? 'ended' : r.log.findLast((e) => e.type === 'Stopped' || e.type === 'Resumed')?.type === 'Stopped' ? 'stopped' : 'running');
  const mine = (r: EngineRun) => ({ runId: r.runId, project: r.project, version: r.version, createdAt: r.createdAt, engine: { runId: r.runId, status: status(r), seq: r.log.length, workflow: 'ship', project: r.project, startedAt: r.createdAt } });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await ctx.route('**/__flowbench/gateway/v1/me', (route: any) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ person: st.person, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }) }));
  // the live stream (ADR-0050), when the tab holds it (its SharedWorker's requests pass these routes by): held open, silent
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await ctx.route('**/__flowbench/gateway/v1/live', () => new Promise(() => undefined));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await ctx.route('**/__flowbench/gateway/v1/runs**', async (route: any) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^.*\/__flowbench\/gateway\/v1\/runs/, '');
    const json = (b: unknown, code = 200) => route.fulfill({ status: code, contentType: 'application/json', body: JSON.stringify(b) });
    const refuse = (code: string, message: string, http: number) => json({ code, message, retryable: false }, http);
    if (path === '' && req.method() === 'GET') return json({ runs: [...st.runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(mine) });
    if (path === '' && req.method() === 'POST') {
      const body = JSON.parse(req.postData() ?? '{}') as Record<string, unknown>;
      st.starts.push(body);
      if (!st.onStart) return refuse('refused', 'No run starts here.', 422);
      const r = await st.onStart(body);
      st.runs.push(r);
      return json({ runId: r.runId, seq: 1 });
    }
    const m = /^\/([^/]+)(\/.*)?$/.exec(path);
    const r = st.runs.find((x) => x.runId === decodeURIComponent(m?.[1] ?? ''));
    const rest = m?.[2] ?? '';
    if (!r) return refuse('not_found', 'This run is not one of yours, or it does not exist.', 404);
    if (rest === '' && req.method() === 'DELETE') {
      if (status(r) !== 'ended') return refuse('conflict', 'The run has not ended. Abandon it first, then delete it.', 409);
      st.runs.splice(st.runs.indexOf(r), 1);
      return json({ runId: r.runId, removed: { lines: r.log.length, files: false, branches: url.searchParams.get('branches') === 'true' ? [`flowbench/${r.runId}`] : [] } });
    }
    if (rest === '') return json(mine(r));
    // the run's files: what its turns wrote (as one line each); a folder lists them
    if (rest === '/files') {
      const want = url.searchParams.get('path') ?? '';
      // what its turns wrote, and the files a question shows (the agent wrote those too)
      const shown = r.log.flatMap((e) => (e.type === 'AskedPerson' ? e.show : []));
      const own = [...r.files.keys(), ...shown].map((p) => p.replace(/^\.work\/runs\/[^/]+\//, ''));
      const at = new Date().toISOString();
      if (own.includes(want)) return json({ kind: 'file', path: want, size: 12, mtime: at, text: r.question !== undefined && /(^|\/)questions\//.test(want) ? r.question : `# ${want}\n` });
      const under = own.filter((p) => want === '' || p.startsWith(`${want}/`));
      if (under.length) return json({ kind: 'folder', path: want, entries: under.map((p) => ({ path: p, kind: 'file', size: 12, mtime: at })) });
      return refuse('not_found', `The run has no file ${want}.`, 404);
    }
    if (rest === '/events') {
      const after = Number(url.searchParams.get('after') ?? '0');
      const limit = Number(url.searchParams.get('limit') ?? '1000');
      return json({ runId: r.runId, events: r.log.filter((e) => e.seq > after).slice(0, limit), last: r.log.length });
    }
    if (rest === '/commands' && req.method() === 'POST') {
      const { type, body } = JSON.parse(req.postData() ?? '{}') as { type: string; body: Record<string, unknown> };
      st.commands.push({ runId: r.runId, type, body });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b = body as any;
      if (type === 'answer') await r.run.answer({ ...b, by: st.person });
      else if (type === 'abandon') await r.run.abandon({ ...b, by: st.person });
      else if (type === 'message') await r.run.message({ ...b, by: st.person });
      else if (type === 'stop') await r.run.stop(b);
      else if (type === 'resume') await r.run.resume(b);
      else if (type === 'resumeHalt') await r.run.resumeHalt(b);
      await r.settle();
      return json({ runId: r.runId, seq: r.log.length });
    }
    return refuse('not_found', `No route ${String(req.method())} ${url.pathname}.`, 404);
  });
}
