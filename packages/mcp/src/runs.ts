/**
 * Run tools: drive FlowBench runs from any MCP client (Claude Code on the same machine). They are
 * a thin client of the app's own HTTP API (`/__flowbench/claude/runs…`, packages/studio/src/runs/
 * routes.ts), so a run started here is the run the app shows, with the same checks and refusals.
 * Design and the research behind it: docs/runs-mcp.md.
 *
 * - The app must be running on this machine: FLOWBENCH_URL, else the first app answering on
 *   localhost:5173–5179 (Vite's default port and the next ones it picks).
 * - One tool per action (stop, resume, restart, abandon), named verb_noun, so each carries its own
 *   annotations and a client can allow the read-only ones and ask for the rest.
 * - Answers are short JSON: ids, states and the next useful call; transcripts and files are cut.
 * - `wait_for_run` blocks on the app's event stream until the run needs someone, ends or stops,
 *   so an agent never has to poll.
 */
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { parseWorkflow, type WorkflowFile } from '@flowbench/schema';
import { buildIndex, digestText, entriesOf, type SearchEntry } from '@flowbench/core';

/* ───────── the app's shapes (packages/studio/src/runs/types.ts, the fields used here) ───────── */

type RunState = 'running' | 'needs-you' | 'stopped' | 'done' | 'failed' | 'abandoned';
interface AnswerOption { id: string; label: string; kind?: string; needsComment?: boolean; consequence?: string }
interface NeedsItem {
  id: string; rid: string; kind: 'gate' | 'halt' | 'question' | 'permission'; key?: string; step?: string; asks?: string;
  question: string; lane?: string; answers: AnswerOption[]; show: Array<{ path: string; name: string }>;
  tool?: { title: string; kind?: string; detail?: string }; since: string;
  answered?: { answer: string; label: string; comment?: string; at: string; by: string }; expired?: true;
}
interface RunSummary {
  rid: string; runId: string; folder: string; folderName: string; dir?: string; command: string; workflow: string;
  branch?: string; state: RunState; current?: string; note?: string; startedAt: string; endedAt?: string; open: number;
  costUsd?: number; project?: string; workflowId: string; version?: number; title?: string; n?: number;
  restartOf?: string; restartedAs?: string; continues?: string; continuedAs?: string; match?: { where: string; text: string };
}
interface StepRow { key: string; name: string; kind: string; depth: number; status?: string; waiting?: true; startedAt?: string; endedAt?: string; tries?: { k: number; max: number }; gate?: { decision: string; comment?: string }; outputs?: string[]; made?: string[] }
interface Lane { id: string; key: string; kind: string; who: string; title?: string; now?: string; state: string; result?: string; tally?: { unit: string; done: number; total?: number; failed?: number } }
interface RunView extends RunSummary { steps: StepRow[]; lanes: Lane[]; items: NeedsItem[]; files: Array<{ path: string; size: number }> }
interface TranscriptLine { at: string; kind: string; text: string; ok?: boolean; tool?: string; lane?: string; by?: string }
interface FolderInfo {
  path: string; name: string; dressed: boolean; git: { repo: boolean; branch?: string; dirty: number; base?: string };
  harness?: { name: string; version: string }; open?: { rid: string; state: RunState; count: number };
  commands: Array<{ command: string; workflow: string; workflowName: string; inputs: Array<{ port: string; artifact?: string; path: string; label: string }> }>;
}
interface LaunchStep { stage: string; state: string; text: string; fix?: string; output?: string }
interface CarryRow { key: string; name: string; depth: number; fate: string; why?: string; own?: true; forced?: true }
interface UpdatePlan { carried: number; startsAt?: string; dirty: number; blocked?: string; rows: CarryRow[] }
interface LaunchPlan { update?: UpdatePlan; settings?: Array<{ name: string }>; token: string; folder: string; harness: { name: string; version: string; hash: string }; command: string; workflowName: string; inputs: FolderInfo['commands'][number]['inputs']; dress: string; files: Array<{ path: string; action: string }>; commit?: { message: string; branch: string }; steps: LaunchStep[]; ok: boolean }

/* ───────── the client ───────── */

export const BASE = '/__flowbench/claude';
export const PORTS = [5173, 5174, 5175, 5176, 5177, 5178, 5179];
const FINISHED: RunState[] = ['done', 'failed', 'abandoned'];
const TEXT_MAX = 600;
const FILE_MAX = 30_000; // under Claude Code's 10k-token output warning

export class RunToolError extends Error {
  constructor(message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

export interface RunsCtx {
  /** Where relative workflow files resolve. */
  cwd: string;
  /** The app's address; default FLOWBENCH_URL, else found on localhost. */
  url?: string;
  fetch?: typeof fetch;
}

export interface Client {
  url(): Promise<string>;
  get<T>(path: string): Promise<T>;
  getText(path: string): Promise<string>;
  post<T>(path: string, body?: unknown): Promise<T>;
  /** The app's SSE events until `signal` aborts. */
  stream(onEvent: (e: Record<string, unknown>) => void, signal: AbortSignal): Promise<void>;
}

const notRunning = (tried: string[]) =>
  new RunToolError(
    `FlowBench is not running here (tried ${tried.join(', ')}). Start it (npm run dev in the FlowBench repo) or set FLOWBENCH_URL to its address, then call again.`,
  );

export function createClient(ctx: RunsCtx): Client {
  const f = ctx.fetch ?? fetch;
  let found: string | undefined = ctx.url ?? process.env.FLOWBENCH_URL?.replace(/\/+$/, '');
  const fixed = !!found;

  async function probe(u: string): Promise<boolean> {
    try {
      const r = await f(`${u}${BASE}/status`, { signal: AbortSignal.timeout(1500) });
      if (!r.ok) return false;
      const j = (await r.json()) as { ok?: boolean; version?: string };
      return j.ok === true && typeof j.version === 'string';
    } catch {
      return false;
    }
  }

  async function url(): Promise<string> {
    if (found) return found;
    const tries = PORTS.map((p) => `http://localhost:${p}`);
    for (const u of tries) if (await probe(u)) return (found = u);
    throw notRunning(tries);
  }

  async function call(path: string, init?: RequestInit): Promise<Response> {
    const u = await url();
    try {
      return await f(`${u}${BASE}${path}`, init);
    } catch {
      if (!fixed) found = undefined; // the app moved or stopped: look again next time
      throw notRunning([u]);
    }
  }

  async function jsonOf<T>(r: Response): Promise<T> {
    const text = await r.text();
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new RunToolError(`FlowBench answered ${r.status} without JSON: ${text.slice(0, 200)}`);
    }
    if (!r.ok || j.ok === false) {
      const { ok: _o, error, ...extra } = j;
      throw new RunToolError(typeof error === 'string' ? error : `FlowBench answered ${r.status}.`, extra);
    }
    return j as T;
  }

  return {
    url,
    get: async (path) => jsonOf(await call(path)),
    getText: async (path) => {
      const r = await call(path);
      if (r.headers.get('content-type')?.includes('application/json')) return JSON.stringify(await jsonOf(r));
      if (!r.ok) throw new RunToolError(`FlowBench answered ${r.status}.`);
      return r.text();
    },
    post: async (path, body = {}) => jsonOf(await call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })),
    async stream(onEvent, signal) {
      const r = await call('/runs/stream', { signal, headers: { accept: 'text/event-stream' } });
      if (!r.ok || !r.body) throw new RunToolError(`FlowBench's event stream answered ${r.status}.`);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = chunk.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
            if (data) {
              try {
                onEvent(JSON.parse(data) as Record<string, unknown>);
              } catch {
                /* a line we do not read */
              }
            }
          }
        }
      } catch (e) {
        if (signal.aborted) return;
        throw e;
      }
    },
  };
}

/* ───────── shaping: short answers an agent can act on ───────── */

const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim();
const cut = (t: string, n = TEXT_MAX) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
const isOpen = (i: NeedsItem) => !i.answered && !i.expired;
const enc = encodeURIComponent;

function runRow(s: RunSummary): Record<string, unknown> {
  return {
    rid: s.rid,
    ...(s.n ? { n: s.n } : {}),
    ...(s.title ? { title: s.title } : {}),
    workflow: s.workflow,
    command: s.command,
    repo: s.folderName,
    state: s.state,
    ...(s.current ? { at: s.current } : {}),
    ...(s.open ? { needsYou: s.open } : {}),
    ...(s.note ? { note: cut(s.note, 300) } : {}),
    ...(s.branch ? { branch: s.branch } : {}),
    startedAt: s.startedAt,
    ...(s.endedAt ? { endedAt: s.endedAt } : {}),
    ...(s.costUsd !== undefined ? { costUsd: Math.round(s.costUsd * 100) / 100 } : {}),
    ...(s.version !== undefined ? { version: s.version } : {}),
    ...(s.restartedAs ? { restartedAs: s.restartedAs } : {}),
    ...(s.match ? { match: s.match } : {}),
  };
}

export function needRow(i: NeedsItem, run?: RunSummary): Record<string, unknown> {
  return {
    item: i.id,
    rid: i.rid,
    ...(run ? { run: run.title ?? `${run.workflow} ${run.runId}` } : {}),
    kind: i.kind,
    ...(i.step ? { step: i.step } : {}),
    ...(i.asks ? { asks: i.asks } : {}),
    question: i.kind === 'question' ? cut(i.question, 4000) : cut(i.question, 1200),
    ...(i.tool ? { tool: { title: i.tool.title, ...(i.tool.detail ? { detail: cut(i.tool.detail, 1200) } : {}) } } : {}),
    answers: i.answers.map((a) => ({ id: a.id, label: a.label, ...(a.needsComment ? { needsComment: true } : {}), ...(a.consequence ? { consequence: a.consequence } : {}) })),
    ...(i.show.length ? { evidence: i.show.map((s) => s.path) } : {}),
    since: i.since,
  };
}

function stepLine(s: StepRow): string {
  const st = s.waiting ? 'waiting on a person' : (s.status ?? 'not started');
  const extra = [
    s.tries ? `try ${s.tries.k} of ${s.tries.max}` : '',
    s.gate ? `gate: ${s.gate.decision}${s.gate.comment ? ` (${cut(oneLine(s.gate.comment), 120)})` : ''}` : '',
    s.outputs?.length ? `writes ${s.outputs.join(', ')}` : '',
  ].filter(Boolean);
  return `${'  '.repeat(s.depth)}${s.name} [${s.key}]: ${st}${extra.length ? ` · ${extra.join(' · ')}` : ''}`;
}

function laneLine(l: Lane): string {
  const t = l.tally ? ` · ${l.tally.done}${l.tally.total ? `/${l.tally.total}` : ''} ${l.tally.unit}${l.tally.failed ? `, ${l.tally.failed} failed` : ''}` : '';
  return `${l.who}${l.title ? ` (${cut(oneLine(l.title), 80)})` : ''} [${l.id}]: ${l.state}${l.now ? ` · now: ${cut(oneLine(l.now), 120)}` : ''}${l.result ? ` · ${cut(oneLine(l.result), 160)}` : ''}${t}`;
}

function lineRow(l: TranscriptLine): string {
  const who = l.kind === 'you' ? 'you' : l.kind === 'notice' ? 'notice' : (l.by ?? (l.lane ? `agent ${l.lane}` : 'orchestrator'));
  const what = l.kind === 'tool' ? `[${l.tool ?? 'tool'}${l.ok === false ? ' failed' : ''}] ${oneLine(l.text)}` : oneLine(l.text);
  return `${l.at.slice(11, 19)} ${who}: ${cut(what, 400)}`;
}

/* ───────── helpers over the API ───────── */

async function folders(c: Client, project?: string): Promise<FolderInfo[]> {
  return (await c.get<{ folders: FolderInfo[] }>(`/runs/folders${project ? `?project=${enc(project)}` : ''}`)).folders;
}

async function repoOf(c: Client, repo: string, project?: string): Promise<FolderInfo> {
  const all = await folders(c, project);
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const hit = all.find((f) => norm(f.path) === norm(repo)) ?? all.filter((f) => f.name.toLowerCase() === repo.toLowerCase());
  const one = Array.isArray(hit) ? (hit.length === 1 ? hit[0] : undefined) : hit;
  if (one) return one;
  const names = all.map((f) => f.path);
  if (Array.isArray(hit) && hit.length > 1) throw new RunToolError(`More than one repo is named "${repo}". Pass its full path.`, { repos: names });
  throw new RunToolError(`FlowBench cannot run in "${repo}". It may use only these folders (FLOWBENCH_READ_DIRS, and repos added in the Run dialog):`, { repos: names });
}

/** A run by its rid, its fb.sh run id, or "#n" when one run has that number. */
async function ridOf(c: Client, ref: string): Promise<string> {
  const r = ref.trim();
  if (!r) throw new RunToolError('Pass the run (its rid from list_runs or start_run).');
  if (/^[0-9a-f]{6}-/.test(r)) return r;
  const runs = (await c.get<{ runs: RunSummary[] }>('/runs')).runs;
  const n = r.match(/^#?(\d+)$/)?.[1];
  const hits = runs.filter((x) => x.runId === r || (n !== undefined && String(x.n) === n));
  if (hits.length === 1) return hits[0]!.rid;
  if (hits.length > 1) throw new RunToolError(`"${ref}" names ${hits.length} runs. Pass the rid.`, { runs: hits.map(runRow) });
  throw new RunToolError(`There is no run "${ref}". list_runs shows them.`);
}

const view = async (c: Client, rid: string) => c.get<{ run: RunView; lines: TranscriptLine[] }>(`/runs/${enc(rid)}`);

/* ───────── the app's catalogue (packages/studio/src/find.ts) ───────── */

interface CatalogProject { id: string; name: string; version?: number; doc: WorkflowFile }
const catalog = async (c: Client) => (await c.get<{ projects: CatalogProject[]; at: string | null }>('/catalog'));

function readWorkflowFile(ctx: RunsCtx, file: string): WorkflowFile {
  try {
    const p = isAbsolute(file) ? file : resolve(ctx.cwd, file);
    const parsed = parseWorkflow(JSON.parse(readFileSync(p, 'utf8')));
    if (!parsed.ok) throw new Error(parsed.diagnostics.map((d) => d.message).join('; '));
    return parsed.value;
  } catch (e) {
    throw new RunToolError(`Could not read ${file}: ${(e as Error).message}`);
  }
}

/* ───────── tools ───────── */

export interface RunToolDef {
  name: string;
  title: string;
  description: string;
  input: z.ZodRawShape;
  readOnly: boolean;
  destructive?: boolean;
  idempotent?: boolean;
  run: (c: Client, ctx: RunsCtx, args: Record<string, unknown>, o: { signal?: AbortSignal; progress?: (p: number, msg: string) => void }) => Promise<Record<string, unknown>>;
}

const s = (a: Record<string, unknown>, k: string): string | undefined => (typeof a[k] === 'string' && (a[k] as string).trim() ? (a[k] as string).trim() : undefined);
const RID = z.string().describe('The run: its rid (from list_runs or start_run), its run id, or #n.');

export const RUN_TOOLS: RunToolDef[] = [
  {
    name: 'find_workflow',
    title: 'Find a workflow for a use case',
    description:
      "Find the workflows that fit a use case described in words (\"fix a flaky test\", \"ship a small feature with approvals\"), across every project in the FlowBench app (each at its newest saved version), plus a workflow.json when you pass file. Ranked by the words they share with the use case (stems and common synonyms), not by meaning: read each match's summary (steps, gates, loops, what it delivers) and decide which fits; pick only from the returned keys. When few or no words match, `others` lists the remaining startable workflows so you can still judge by meaning. To run one: start_run with repo, project and workflow from the match, after the person agrees.",
    input: {
      query: z.string().min(1).max(2000).describe('The use case, in words.'),
      project: z.string().optional().describe("Only this app project (its id). Usually omit."),
      file: z.string().optional().describe('Also search this workflow.json (relative to the server folder or absolute).'),
      limit: z.number().int().min(1).max(10).optional().describe('Matches to return. Default 5.'),
    },
    readOnly: true,
    idempotent: true,
    run: async (c, ctx, a) => {
      const file = s(a, 'file');
      const only = s(a, 'project');
      let projects: CatalogProject[] = [];
      let appError: string | undefined;
      try {
        projects = (await catalog(c)).projects;
      } catch (e) {
        if (!file) throw e;
        appError = (e as Error).message;
      }
      if (only) {
        projects = projects.filter((p) => p.id === only);
        if (!projects.length) throw new RunToolError(`The app has no project ${only}.`);
      }
      const entries: SearchEntry[] = projects.flatMap((p) => entriesOf(p.doc, { prefix: `${p.id}/`, project: { id: p.id, name: p.name } }));
      if (file) entries.push(...entriesOf(readWorkflowFile(ctx, file), { prefix: 'file/' }));
      if (!entries.length) return { matches: [], note: 'The app has no workflows yet (it sends them when it is open in a browser).' };
      const ix = buildIndex(entries);
      const hits = ix.search(String(a.query), { limit: typeof a.limit === 'number' ? a.limit : 5 });
      const ver = new Map(projects.map((p) => [p.id, p.version]));
      const shown = new Set(hits.map((h) => h.key));
      const strong = hits.filter((h) => h.coverage >= 0.5).length;
      const others = strong >= 2 ? [] : ix.all().filter((d) => d.startable && !shown.has(d.key)).slice(0, 15);
      return {
        matches: hits.map((h) => {
          const pid = h.entry.project?.id;
          const v = pid ? ver.get(pid) : undefined;
          return {
            key: h.key,
            ...(pid ? { project: pid, version: v ?? null } : { file }),
            workflow: h.digest.workflow,
            name: h.digest.name,
            ...(h.digest.command ? { command: h.digest.command } : { runs: 'only as a block inside another workflow' }),
            wordsMatched: `${Math.round(h.coverage * 100)}%`,
            why: h.reasons.map((r) => (r.snippet ? `${r.label}: ${r.snippet}` : r.label)),
            summary: digestText(h.digest),
          };
        }),
        ...(others.length ? { others: others.map((d) => digestText(d)) } : {}),
        ...(appError ? { app: `Not searched: ${appError}` } : {}),
        next: 'Pick by meaning from these keys only. To run one, ask the person, then start_run with repo, project and workflow (a file match: repo, file and workflow).',
      };
    },
  },
  {
    name: 'list_repos',
    title: 'Repos FlowBench can run in',
    description:
      'The repositories the running FlowBench app may start runs in, each with: whether it is dressed with a harness, the workflows ready to run there (command, workflow name, the inputs its Trigger asks for), its git branch and uncommitted changes, and its newest unfinished run. Start here before start_run.',
    input: { project: z.string().optional().describe("The app's project id: its recent repos come first. Usually omit.") },
    readOnly: true,
    run: async (c, _ctx, a) => {
      const all = await folders(c, s(a, 'project'));
      return {
        app: await c.url(),
        repos: all.map((f) => ({
          repo: f.name,
          path: f.path,
          dressed: f.dressed,
          ...(f.harness ? { harness: `${f.harness.name} ${f.harness.version}` } : {}),
          git: f.git.repo ? `${f.git.branch ?? 'detached'}${f.git.dirty ? `, ${f.git.dirty} uncommitted` : ''}${f.git.base ? ` (a run branch; base ${f.git.base})` : ''}` : 'not a git repo',
          workflows: f.commands.map((m) => ({ command: m.command, workflow: m.workflowName, inputs: m.inputs.map((i) => ({ port: i.port, label: i.label })) })),
          ...(f.open ? { openRun: { rid: f.open.rid, state: f.open.state, unfinished: f.open.count } } : {}),
        })),
      };
    },
  },
  {
    name: 'list_runs',
    title: 'List runs',
    description:
      'Runs, newest first, one short row each: rid, #n and title, workflow, repo, state (running, needs-you, stopped, done, failed, abandoned), the step it is at, how many things wait on a person, cost. Filter by state, or search words (the same search as the app: title, inputs, questions, answers, transcript).',
    input: {
      state: z.enum(['running', 'needs-you', 'stopped', 'done', 'failed', 'abandoned', 'unfinished']).optional().describe('Only runs in this state; "unfinished" = running, needs-you or stopped.'),
      q: z.string().optional().describe('Search words, as in the app.'),
      project: z.string().optional().describe("The app's project id: its runs plus runs that belong to none."),
      limit: z.number().int().min(1).max(100).optional().describe('Default 20.'),
    },
    readOnly: true,
    run: async (c, _ctx, a) => {
      const qs = new URLSearchParams();
      if (s(a, 'project')) qs.set('project', s(a, 'project')!);
      if (s(a, 'q')) qs.set('q', s(a, 'q')!);
      let runs = (await c.get<{ runs: RunSummary[] }>(`/runs${qs.size ? `?${qs}` : ''}`)).runs;
      const st = s(a, 'state');
      if (st === 'unfinished') runs = runs.filter((r) => !FINISHED.includes(r.state));
      else if (st) runs = runs.filter((r) => r.state === st);
      const limit = typeof a.limit === 'number' ? a.limit : 20;
      return { total: runs.length, runs: runs.slice(0, limit).map(runRow), ...(runs.length > limit ? { more: runs.length - limit } : {}) };
    },
  },
  {
    name: 'get_run',
    title: 'Get a run',
    description:
      "One run: its state and note, every step (status, tries, gate decisions, files it writes), who works inside the steps now (agents and scripts, what each is doing), what waits on a person (with answer options), its files, and the last transcript lines. detail \"summary\" (default) leaves out steps not started yet, finished lanes and the file list.",
    input: {
      run: RID,
      detail: z.enum(['summary', 'full']).optional(),
      transcript: z.number().int().min(0).max(200).optional().describe('How many of the last transcript lines (default 15).'),
    },
    readOnly: true,
    run: async (c, _ctx, a) => {
      const rid = await ridOf(c, String(a.run ?? ''));
      const { run: v, lines } = await view(c, rid);
      const full = a.detail === 'full';
      const n = typeof a.transcript === 'number' ? a.transcript : 15;
      const open = v.items.filter(isOpen);
      return {
        ...runRow(v),
        repoPath: v.folder,
        ...(v.dir ? { worktree: v.dir } : {}),
        steps: v.steps.filter((x) => full || x.status || x.waiting).map(stepLine),
        lanes: v.lanes.filter((l) => full || l.state === 'running' || l.state === 'waiting').map(laneLine),
        needsYou: open.map((i) => needRow(i)),
        ...(full ? { files: v.files.map((f) => f.path), answered: v.items.filter((i) => i.answered).map((i) => `${i.step ?? i.kind}: ${i.answered!.label}${i.answered!.comment ? ` (${cut(oneLine(i.answered!.comment), 160)})` : ''}`) } : { files: v.files.length }),
        transcript: n ? lines.slice(-n).map(lineRow) : [],
        next: open.length ? 'answer_need answers what waits; wait_for_run waits for the next change.' : FINISHED.includes(v.state) ? 'The run has ended.' : v.state === 'stopped' ? 'resume_run carries on.' : 'wait_for_run waits until it needs someone or ends.',
      };
    },
  },
  {
    name: 'list_needs',
    title: 'What waits on a person',
    description:
      'Everything open across runs (or in one run) that waits on a person: gates to approve or reject, halted steps (retry or abandon), questions an agent or the orchestrator asked, and permission requests for a tool call. Each item has its id, the question, evidence files and the answer options for answer_need.',
    input: { run: RID.optional() },
    readOnly: true,
    run: async (c, _ctx, a) => {
      const one = s(a, 'run');
      const rids = one ? [await ridOf(c, one)] : (await c.get<{ runs: RunSummary[] }>('/runs')).runs.filter((r) => r.open > 0).map((r) => r.rid);
      const out: Record<string, unknown>[] = [];
      for (const rid of rids) {
        const { run: v } = await view(c, rid);
        for (const i of v.items.filter(isOpen)) out.push(needRow(i, v));
      }
      return { open: out.length, items: out };
    },
  },
  {
    name: 'answer_need',
    title: 'Answer what waits',
    description:
      'Answer one item from list_needs or get_run: `answer` is one of its answer option ids (a gate decision such as approve or reject, retry or abandon for a halt, an option id for a permission). A question takes your reply as `comment` (or as `answer`). Give `comment` when the option needsComment. The answer goes to the run exactly as the app would send it.',
    input: {
      item: z.string().describe('The item id.'),
      answer: z.string().optional().describe('An answer option id. For a question: your reply.'),
      comment: z.string().optional().describe('Why (a gate), the reason (abandon), or the reply (a question).'),
    },
    readOnly: false,
    run: async (c, _ctx, a) => {
      const id = String(a.item ?? '');
      const rid = id.split(':')[0] ?? '';
      if (!rid) throw new RunToolError('Pass the item id from list_needs.');
      const { run: v } = await view(c, rid);
      const it = v.items.find((i) => i.id === id);
      if (!it) throw new RunToolError('There is no such item in that run. list_needs shows what is open.');
      if (!isOpen(it)) throw new RunToolError(it.expired ? 'That request expired (its turn ended). list_needs shows what is open.' : `That was answered already: ${it.answered!.label}.`);
      let answer = s(a, 'answer');
      let comment = typeof a.comment === 'string' ? a.comment : undefined;
      if (it.kind === 'question' && !it.answers.some((o) => o.id === answer)) {
        comment = comment ?? answer;
        answer = 'reply';
      }
      const opt = it.answers.find((o) => o.id === answer) ?? it.answers.find((o) => o.label.toLowerCase() === (answer ?? '').toLowerCase());
      if (!opt) throw new RunToolError(`Pick one of: ${it.answers.map((o) => `${o.id} (${o.label})`).join(', ')}.`);
      if (opt.needsComment && !comment?.trim()) throw new RunToolError(`${opt.label} needs a comment.`);
      await c.post(`/runs/${enc(rid)}/answer`, { item: id, answer: opt.id, ...(comment !== undefined ? { comment } : {}) });
      return { did: `${opt.label}${opt.consequence ? ` · ${opt.consequence}` : ''}`, rid, next: 'wait_for_run waits for what comes next.' };
    },
  },
  {
    name: 'start_run',
    title: 'Start a run',
    description:
      'Start a workflow run, the same way the app does; the run shows in the app at once. Two ways:\n' +
      '- In a dressed repo (list_repos): pass `repo` and, when it has more than one workflow, `command`.\n' +
      '- From an app project (find_workflow names them): pass `repo`, `project` and `workflow`; it runs that project\'s newest saved version, the way the app\'s Run does.\n' +
      '- From a workflow file: pass `repo` and `file` (a flowbench.workflow/v1 workflow.json, e.g. one you built with the authoring tools). The app compiles it, checks the repo, dresses it, commits exactly what the dress wrote, runs preflight and starts. Use dryRun first to see the six stages and the files it would write.\n' +
      "`inputs` fills the Trigger's inputs by port (list_repos names them); `input` is enough when it has one. Each run works in its own git worktree on its own branch.",
    input: {
      repo: z.string().describe('The repo: a name or a path from list_repos.'),
      command: z.string().optional().describe('The workflow command, e.g. /feature.'),
      input: z.string().optional().describe("The text for the Trigger's only input (the ticket, the request)."),
      inputs: z.record(z.string(), z.string()).optional().describe('Input text by port, when the Trigger has several.'),
      file: z.string().optional().describe('A workflow.json to compile, dress into the repo and run (relative to the server folder or absolute).'),
      workflow: z.string().optional().describe('With file or project: the workflow id (find_workflow gives it).'),
      project: z.string().optional().describe("The app's project id: with workflow, run that project's newest saved version; with file, the run shows under that project only."),
      dryRun: z.boolean().optional().describe('Check and plan only: nothing is written or started.'),
    },
    readOnly: false,
    run: async (c, ctx, a) => {
      const repo = await repoOf(c, String(a.repo ?? ''), s(a, 'project'));
      const file = s(a, 'file');
      const fromProject = !file && s(a, 'project') && s(a, 'workflow') ? s(a, 'project') : undefined;
      const fill = (ports: Array<{ port: string; label: string }>): Record<string, string> => {
        const given = (a.inputs && typeof a.inputs === 'object' ? a.inputs : {}) as Record<string, string>;
        const out = { ...given };
        const single = s(a, 'input');
        if (single !== undefined) {
          const left = ports.filter((p) => !out[p.port]?.trim());
          if (left.length !== 1) throw new RunToolError(left.length ? `This workflow asks for several inputs (${ports.map((p) => p.port).join(', ')}): pass inputs by port.` : 'Every input is given already; drop input.');
          out[left[0]!.port] = single;
        }
        return out;
      };
      if (!file && !fromProject) {
        if (!repo.dressed) throw new RunToolError(`${repo.name} is not dressed with a harness yet. Pass file (a workflow.json) to dress it and run, or dress it from the app.`);
        const want = s(a, 'command');
        const cmd = want ? repo.commands.find((m) => m.command === want || m.command === `/${want.replace(/^\//, '')}`) : repo.commands.length === 1 ? repo.commands[0] : undefined;
        if (!cmd) throw new RunToolError(want ? `${repo.name} has no command ${want}.` : `${repo.name} has ${repo.commands.length} workflows: pass command.`, { commands: repo.commands.map((m) => `${m.command} (${m.workflowName})`) });
        const inputs = fill(cmd.inputs);
        const missing = cmd.inputs.filter((p) => !inputs[p.port]?.trim()).map((p) => `${p.port} (${p.label})`);
        if (a.dryRun === true) return { wouldStart: cmd.command, workflow: cmd.workflowName, repo: repo.path, inputs: cmd.inputs, ...(missing.length ? { missing } : {}), ...(repo.open ? { openRun: repo.open } : {}) };
        if (missing.length) throw new RunToolError(`Give the input first: ${missing.join(', ')}.`);
        const { rid } = await c.post<{ rid: string }>('/runs', { folder: repo.path, command: cmd.command, inputs });
        return { rid, started: `${cmd.command} in ${repo.name}`, app: `${await c.url()}`, next: 'wait_for_run follows it until it needs someone or ends.' };
      }
      // From a workflow file: plan (compile, check, dress, commit, preflight, start), then launch.
      let doc: WorkflowFile;
      const source = file ?? `project ${fromProject}`;
      if (fromProject) {
        const p = (await catalog(c)).projects.find((x) => x.id === fromProject);
        if (!p) throw new RunToolError(`The app has no project ${fromProject}. find_workflow lists them.`);
        if (p.version === undefined) throw new RunToolError(`${p.name} has no saved version yet: save one in the app first.`);
        doc = p.doc;
      } else doc = readWorkflowFile(ctx, file!);
      const withCommand = (doc.workflows ?? []).filter((w) => w.steps.some((st) => st.kind === 'trigger' && (st as { command?: string }).command));
      const wfId = s(a, 'workflow') ?? (withCommand.length === 1 ? withCommand[0]!.id : undefined);
      if (!wfId) throw new RunToolError(`${source} has ${withCommand.length} workflows with a command: pass workflow.`, { workflows: withCommand.map((w) => w.id) });
      const body = { workflow: wfId, doc, folder: repo.path, ...(s(a, 'project') ? { project: s(a, 'project') } : {}) };
      const { plan } = await c.post<{ plan: LaunchPlan }>('/runs/launch/plan', body);
      const stages = plan.steps.map((x) => `${x.stage}: ${x.state}${x.text ? ` · ${x.text}` : ''}${x.fix ? ` (fix: ${x.fix})` : ''}${x.output ? `\n${cut(x.output, 1500)}` : ''}`);
      const inputs = fill(plan.inputs);
      const missing = plan.inputs.filter((p) => !inputs[p.port]?.trim()).map((p) => `${p.port} (${p.label})`);
      const shape = { command: plan.command, workflow: plan.workflowName, harness: `${plan.harness.name} ${plan.harness.version} #${plan.harness.hash.slice(0, 8)}`, dress: plan.dress, files: plan.files.map((x) => `${x.action} ${x.path}`), ...(plan.commit ? { commit: `${plan.commit.message} on ${plan.commit.branch}` } : {}), stages };
      if (a.dryRun === true) return { ok: plan.ok, ...shape, inputs: plan.inputs.map((p) => ({ port: p.port, label: p.label })), ...(missing.length ? { missing } : {}) };
      if (!plan.ok) throw new RunToolError('The run cannot start.', shape);
      if (missing.length) throw new RunToolError(`Give the input first: ${missing.join(', ')}.`);
      const r = await c.post<{ ok: boolean; rid?: string; error?: string; steps?: LaunchStep[] }>('/runs/launch', { token: plan.token, command: plan.command, inputs });
      if (!r.rid) throw new RunToolError(r.error ?? 'The run did not start.', { stages: (r.steps ?? []).map((x) => `${x.stage}: ${x.state} · ${x.text}`) });
      return { rid: r.rid, started: `${plan.command} in ${repo.name}`, dress: plan.dress, files: plan.files.length, next: 'wait_for_run follows it until it needs someone or ends.' };
    },
  },
  {
    name: 'wait_for_run',
    title: 'Wait for a run',
    description:
      'Block until the run needs someone (a gate, a halt, a question, a permission), stops or ends, or until timeoutSec passes; then answer its state and what waits. Returns at once when that is already true. With `until: "change"` it returns on any step or state change instead. Without `run`, it waits for any unfinished run to need someone or end. Use it instead of polling get_run.',
    input: {
      run: RID.optional(),
      until: z.enum(['needs-you', 'change']).optional().describe('Default needs-you (which also returns when it stops or ends).'),
      timeoutSec: z.number().int().min(5).max(600).optional().describe('Default 90. Claude Code moves a call past about 2 minutes to the background, so wait in short calls and call again.'),
    },
    readOnly: true,
    run: async (c, _ctx, a, o) => {
      const ref = s(a, 'run');
      const rid = ref ? await ridOf(c, ref) : undefined;
      const change = a.until === 'change';
      const timeout = (typeof a.timeoutSec === 'number' ? a.timeoutSec : 90) * 1000;
      const settled = (r: Pick<RunSummary, 'state' | 'open'>) => r.state !== 'running' || r.open > 0;
      const answer = async (why: string, which?: string) => {
        if (!which) return { returned: why, runs: (await c.get<{ runs: RunSummary[] }>('/runs')).runs.filter((r) => !FINISHED.includes(r.state)).map(runRow) };
        const { run: v } = await view(c, which);
        return {
          returned: why,
          ...runRow(v),
          needsYou: v.items.filter(isOpen).map((i) => needRow(i)),
          lanes: v.lanes.filter((l) => l.state === 'running' || l.state === 'waiting').map(laneLine),
        };
      };
      // Already there?
      if (rid && !change) {
        const { run: v } = await view(c, rid);
        if (settled(v)) return answer('already', rid);
      }
      if (!rid) {
        const runs = (await c.get<{ runs: RunSummary[] }>('/runs')).runs;
        const hit = runs.find((r) => !FINISHED.includes(r.state) && r.open > 0);
        if (hit && !change) return answer('already', hit.rid);
        if (!runs.some((r) => !FINISHED.includes(r.state))) return { returned: 'nothing running', runs: [] };
      }
      const ctl = new AbortController();
      const stopOuter = () => ctl.abort();
      o.signal?.addEventListener('abort', stopOuter);
      const started = Date.now();
      let hit: { why: string; rid: string } | undefined;
      const tick = setInterval(() => o.progress?.(Math.round((Date.now() - started) / 1000), 'waiting'), 20_000);
      const timer = setTimeout(() => ctl.abort(), timeout);
      try {
        await c.stream((e) => {
          if (hit) return;
          if (e.type === 'summary') {
            const r = e.run as RunSummary;
            if (rid && r.rid !== rid) return;
            if (change || settled(r)) hit = { why: FINISHED.includes(r.state) ? 'ended' : r.state === 'stopped' ? 'stopped' : r.open > 0 ? 'needs someone' : 'changed', rid: r.rid };
          } else if (change && e.type === 'activity' && (!rid || e.rid === rid)) hit = { why: 'changed', rid: String(e.rid) };
          if (hit) ctl.abort();
        }, ctl.signal);
      } finally {
        clearTimeout(timer);
        clearInterval(tick);
        o.signal?.removeEventListener('abort', stopOuter);
      }
      if (hit) return answer(hit.why, hit.rid);
      return { ...(await answer('timeout', rid)), next: 'Still going. Call wait_for_run again to keep waiting.' };
    },
  },
  {
    name: 'message_run',
    title: 'Message a run',
    description:
      "Tell a run's orchestrator something (steer it: a correction, more context, a new priority), or one agent working inside it (`agent`: a lane id from get_run). By default it is delivered at the next turn boundary; now: true interrupts the current turn. Answers sent, queued or interrupted.",
    input: { run: RID, text: z.string().describe('What to tell it.'), agent: z.string().optional().describe('A lane id from get_run (an agent inside a step). Omit for the orchestrator.'), now: z.boolean().optional() },
    readOnly: false,
    run: async (c, _ctx, a) => {
      const rid = await ridOf(c, String(a.run ?? ''));
      const r = await c.post<{ sent: string }>(`/runs/${enc(rid)}/message`, { text: String(a.text ?? ''), ...(a.now === true ? { now: true } : {}), ...(s(a, 'agent') ? { lane: s(a, 'agent') } : {}) });
      return { rid, delivery: r.sent };
    },
  },
  {
    name: 'read_run_file',
    title: 'Read a run file',
    description: "A file the run wrote (get_run detail full lists them: spec, plan, review, log.md…), or a folder's listing. Paths are relative to the repo, as get_run gives them. Long files are cut; pass offset to read on.",
    input: { run: RID, path: z.string(), offset: z.number().int().min(0).optional().describe('Characters to skip.') },
    readOnly: true,
    run: async (c, _ctx, a) => {
      const rid = await ridOf(c, String(a.run ?? ''));
      const text = await c.getText(`/runs/${enc(rid)}/file?path=${enc(String(a.path ?? ''))}`);
      const off = typeof a.offset === 'number' ? a.offset : 0;
      const part = text.slice(off, off + FILE_MAX);
      return { path: a.path, size: text.length, ...(off ? { offset: off } : {}), text: part, ...(off + FILE_MAX < text.length ? { more: `Cut at ${off + FILE_MAX} of ${text.length} characters: pass offset ${off + FILE_MAX} to read on.` } : {}) };
    },
  },
  {
    name: 'stop_run',
    title: 'Stop a run',
    description: 'Stop the run\'s current turn. Nothing is lost: resume_run carries on from where it stopped.',
    input: { run: RID },
    readOnly: false,
    idempotent: true,
    run: async (c, _ctx, a) => {
      const rid = await ridOf(c, String(a.run ?? ''));
      await c.post(`/runs/${enc(rid)}/stop`);
      return { rid, did: 'Stopped. resume_run carries on.' };
    },
  },
  {
    name: 'resume_run',
    title: 'Resume a run',
    description: 'Carry on a stopped or interrupted run from where it was (answers given meanwhile go with it).',
    input: { run: RID },
    readOnly: false,
    idempotent: true,
    run: async (c, _ctx, a) => {
      const rid = await ridOf(c, String(a.run ?? ''));
      await c.post(`/runs/${enc(rid)}/resume`);
      return { rid, did: 'Resumed.', next: 'wait_for_run follows it.' };
    },
  },
  {
    name: 'restart_run',
    title: 'Restart a run',
    description: 'Start the run over from scratch as a new, linked run with the same inputs (the old one stays in history). Answers the new rid.',
    input: { run: RID },
    readOnly: false,
    run: async (c, _ctx, a) => {
      const rid = await ridOf(c, String(a.run ?? ''));
      const r = await c.post<{ rid: string }>(`/runs/${enc(rid)}/restart`);
      return { rid: r.rid, restartOf: rid, next: 'wait_for_run follows the new run.' };
    },
  },
  {
    name: 'continue_run',
    title: 'Continue a run on a newer version',
    description:
      "Continue an unfinished run on a newer version of its workflow (docs/runs-update.md), the way the app's \"Continue on vN\" does: a new, linked run on a new branch with the old run's committed work and the finished steps that still hold (unchanged, and nothing before them changed); every step after a change runs again. The old run stays as it is and can still resume on its own version. " +
      "By default it takes the run's project's newest saved version; `file` takes a workflow.json instead. Use dryRun first: it lists each step as keep, again (with why), new or gone, and where the new run picks up. `keep` keeps steps that changed themselves (their key from the dry run) when the change does not affect their finished work. The run must not be working: stop_run first.",
    input: {
      run: RID,
      file: z.string().optional().describe('A workflow.json holding the new version (default: the project\'s newest saved version).'),
      keep: z.array(z.string()).optional().describe('Step keys to keep although they changed (from the dry run).'),
      dryRun: z.boolean().optional().describe('Plan only: nothing is written or started.'),
    },
    readOnly: false,
    run: async (c, ctx, a) => {
      const rid = await ridOf(c, String(a.run ?? ''));
      const { run: v } = await view(c, rid);
      const file = s(a, 'file');
      let doc: WorkflowFile;
      let version: number | undefined;
      if (file) doc = readWorkflowFile(ctx, file);
      else {
        const p = v.project ? (await catalog(c)).projects.find((x) => x.id === v.project) : undefined;
        if (!p || p.version === undefined) throw new RunToolError(v.project ? `Project ${v.project} has no saved version the app has sent yet: open it in the app, or pass file.` : 'This run belongs to no project: pass file (the new workflow.json).');
        doc = p.doc;
        version = p.version;
      }
      const keep = Array.isArray(a.keep) ? (a.keep as unknown[]).filter((k): k is string => typeof k === 'string') : [];
      const body = { workflow: v.workflowId, doc, folder: v.folder, continues: rid, ...(v.project ? { project: v.project } : {}), ...(version !== undefined ? { version } : {}), ...(keep.length ? { force: keep } : {}) };
      const { plan } = await c.post<{ plan: LaunchPlan }>('/runs/launch/plan', body);
      const u = plan.update;
      const shape = {
        ...(u?.blocked ? { blocked: u.blocked } : {}),
        ...(u?.startsAt ? { picksUpAt: u.startsAt } : {}),
        carried: u?.carried ?? 0,
        steps: (u?.rows ?? []).filter((r) => r.fate !== 'todo' || r.why).map((r) => `${r.fate} ${r.key} (${r.name})${r.why ? ` · ${r.why}` : ''}${r.own && r.fate === 'again' ? ' · keepable' : ''}`),
        ...(u?.dirty ? { uncommittedStay: u.dirty } : {}),
        stages: plan.steps.map((x) => `${x.stage}: ${x.state}${x.text ? ` · ${x.text}` : ''}${x.fix ? ` (fix: ${x.fix})` : ''}`),
      };
      if (a.dryRun === true) return { ok: plan.ok, ...shape };
      if (!plan.ok) throw new RunToolError(u?.blocked ?? 'The run cannot continue.', shape);
      if (plan.settings?.length) throw new RunToolError(`The repo leaves settings empty that the harness needs (${plan.settings.map((x) => x.name).join(', ')}): continue it from the app, which asks for them.`);
      const r = await c.post<{ ok: boolean; rid?: string; error?: string; steps?: LaunchStep[] }>('/runs/launch', { token: plan.token, inputs: {} });
      if (!r.rid) throw new RunToolError(r.error ?? 'The run did not continue.', { stages: (r.steps ?? []).map((x) => `${x.stage}: ${x.state} · ${x.text}`) });
      return { rid: r.rid, continues: rid, carried: shape.carried, ...(u?.startsAt ? { picksUpAt: u.startsAt } : {}), next: 'wait_for_run follows the new run.' };
    },
  },
  {
    name: 'abandon_run',
    title: 'Abandon a run',
    description: 'End the run for good, with a reason. It cannot be resumed afterwards (restart_run starts it over). Its branch and files stay.',
    input: { run: RID, reason: z.string().describe('Why: kept with the run.') },
    readOnly: false,
    destructive: true,
    run: async (c, _ctx, a) => {
      const rid = await ridOf(c, String(a.run ?? ''));
      const reason = s(a, 'reason');
      if (!reason) throw new RunToolError('Say why (reason).');
      await c.post(`/runs/${enc(rid)}/abandon`, { reason });
      return { rid, did: 'Abandoned.' };
    },
  },
];

export async function callRunTool(c: Client, ctx: RunsCtx, name: string, args: Record<string, unknown> = {}, o: Parameters<RunToolDef['run']>[3] = {}): Promise<{ ok: boolean; [k: string]: unknown }> {
  const t = RUN_TOOLS.find((x) => x.name === name);
  if (!t) return { ok: false, error: `There is no tool "${name}".`, validNames: RUN_TOOLS.map((x) => x.name) };
  try {
    return { ok: true, ...(await t.run(c, ctx, args, o)) };
  } catch (e) {
    if (e instanceof RunToolError) return { ok: false, error: e.message, ...e.extra };
    return { ok: false, error: (e as Error).message };
  }
}
