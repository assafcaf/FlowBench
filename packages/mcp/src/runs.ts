/**
 * Run tools: drive FlowBench runs from any MCP client (Claude Code on the same machine). They are
 * a thin client of the app running here, so a run started here is the run the app shows, with the
 * same checks and refusals. Design and the research behind it: docs/runs-mcp.md.
 *
 * - Runs are the engine's, read and steered through the Gateway (docs/cutover-spec.md §1): the app's
 *   door (`/__flowbench/gateway`) signs in as the person and holds the session, so this server holds
 *   no credential. A run's page is the same fold of its event log the app draws (@flowbench/runs-client).
 * - Repositories, workflow files and starting a run go through the app's own routes
 *   (`/__flowbench/claude/runs…`), which check the repository through the Gateway's preflight, then start there; the repository itself is never written (ADR-0048).
 *
 * - The app must be running on this machine: FLOWBENCH_URL, else the first app answering on
 *   localhost:5173–5179 (Vite's default port and the next ones it picks).
 * - One tool per action (stop, resume, restart, abandon), named verb_noun, so each carries its own
 *   annotations and a client can allow the read-only ones and ask for the rest.
 * - Answers are short JSON: ids, states and the next useful call; transcripts and files are cut.
 * - `wait_for_run` blocks on the run's own event stream until it needs someone, ends or stops, so
 *   an agent never has to poll.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { parseWorkflow, type FolderInfo, type Lane, type LaunchPlan, type LaunchStep, type NeedsItem, type StepRow, type RunState, type RunSummary, type RunView, type TranscriptLine, type WorkflowFile } from '@flowbench/schema';
import { buildIndex, digestText, entriesOf } from '@flowbench/core';
import { GatewayClient } from '@flowbench/gateway-client';
import { RunsError, RunsSource, runPath, type Gateway } from '@flowbench/runs-client';

/* ───────── the app's shapes: @flowbench/schema's runs types, as the server answers with them ───────── */

/* ───────── the client ───────── */

export const BASE = '/__flowbench/claude';
/** The app's door to the Gateway (packages/stack door.ts). */
export const DOOR = '/__flowbench/gateway';
/** How often `wait_for_run` without a run looks at the list again (there is no stream of every run). */
export const LIST_EVERY_MS = 3000;
export const PORTS = [5173, 5174, 5175, 5176, 5177, 5178, 5179];
const FINISHED: RunState[] = ['done', 'failed', 'cancelled', 'abandoned'];
const TEXT_MAX = 600;
/** How much of a run file one read_run_file answers. */
const FILE_CUT = 20_000;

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
  /** The Gateway to read runs, the catalog and Find from; default the app's door. Tests pass a fake. */
  gateway?: Door;
}

export interface Client {
  url(): Promise<string>;
  get<T>(path: string): Promise<T>;
  getText(path: string): Promise<string>;
  post<T>(path: string, body?: unknown): Promise<T>;
  /** The person's runs, through the app's door to the Gateway. */
  runs(): Promise<RunsSource>;
  /** The Gateway itself, through the app's door: the Registry's catalog and the Library's Find. */
  door(): Promise<Door>;
}

/** What the run tools ask the Gateway: runs, and the Registry's catalog and the Library's Find. */
export type Door = Gateway & Pick<GatewayClient, 'catalogList' | 'findWorkflows' | 'resultRecord' | 'resultWithdraw' | 'resultSummary' | 'resultList'>;

const notRunning = (tried: string[]) =>
  new RunToolError(
    `FlowBench is not running here (tried ${tried.join(', ')}). Start it (npm run dev in the FlowBench repo) or set FLOWBENCH_URL to its address, then call again.`,
  );

export function createClient(ctx: RunsCtx): Client {
  const f = ctx.fetch ?? fetch;
  let found: string | undefined = ctx.url ?? process.env.FLOWBENCH_URL?.replace(/\/+$/, '');
  const fixed = !!found;
  let source: { at: string; s: RunsSource } | undefined;
  let door: { at: string; d: Door } | undefined;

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

  async function doorOf(): Promise<Door> {
    if (ctx.gateway) return ctx.gateway;
    const at = await url();
    if (door?.at !== at) door = { at, d: new GatewayClient({ url: `${at}${DOOR}`, client: 'mcp', fetch: (u, init) => f(u, init) }) };
    return door.d;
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
    door: doorOf,
    async runs() {
      const d = await doorOf();
      const at = door?.at ?? '';
      // the app moved: its runs are read afresh from the new address
      if (source?.at !== at) source = { at, s: new RunsSource(d) };
      return source.s;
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
    ...(s.costUsd !== undefined ? { costUsd: Math.round(s.costUsd * 10000) / 10000 } : {}),
    ...(s.tokens ? { tokens: s.tokens } : {}),
    ...(s.version !== undefined ? { version: s.version } : {}),
    ...(s.restartedAs ? { restartedAs: s.restartedAs } : {}),
    ...(s.match ? { match: s.match } : {}),
  };
}

/** An item's id for answer_need: the run's id, ":", the item's own id (a run id holds no ":"). */
export const itemRef = (i: Pick<NeedsItem, 'id' | 'rid'>): string => (i.id.startsWith(`${i.rid}:`) ? i.id : `${i.rid}:${i.id}`);

export function needRow(i: NeedsItem, run?: RunSummary): Record<string, unknown> {
  return {
    item: itemRef(i),
    rid: i.rid,
    ...(run ? { run: run.title ?? `${run.workflow} ${run.runId}` } : {}),
    kind: i.kind,
    ...(i.step ? { step: i.step } : {}),
    ...(i.asks ? { asks: i.asks } : {}),
    question: i.kind === 'question' ? cut(i.question, 4000) : cut(i.question, 1200),
    ...(i.tool ? { tool: { title: i.tool.title, ...(i.tool.detail ? { detail: cut(i.tool.detail, 1200) } : {}) } } : {}),
    answers: i.answers.map((a) => ({ id: a.id, label: a.label, ...(a.needsComment ? { needsComment: true } : {}), ...(a.takesNote ? { takesNote: true } : {}), ...(a.consequence ? { consequence: a.consequence } : {}) })),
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
  const what = l.kind === 'tool' ? `[${l.tool ?? 'tool'}${l.ok === false ? ' failed' : ''}] ${oneLine(l.text)}` : l.kind === 'milestone' ? `[run${l.ok === false ? ' failed' : ''}] ${oneLine(l.text)}` : oneLine(l.text);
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

/** The Gateway's refusals in the run tools' words (a source error keeps its message). */
async function runsOf<T>(c: Client, f: (s: RunsSource) => Promise<T>): Promise<T> {
  try {
    return await f(await c.runs());
  } catch (e) {
    if (e instanceof RunsError) throw new RunToolError(e.message, { code: e.code });
    throw e;
  }
}

const listOf = (c: Client, project?: string): Promise<RunSummary[]> => runsOf(c, (s) => s.list(project));

/** A run by its rid, or "#n" when one run has that number. */
async function ridOf(c: Client, ref: string): Promise<string> {
  const r = ref.trim();
  if (!r) throw new RunToolError('Pass the run (its rid from list_runs or start_run).');
  const runs = await listOf(c);
  const n = r.match(/^#?(\d+)$/)?.[1];
  const hits = runs.filter((x) => x.rid === r || x.runId === r || (n !== undefined && String(x.n) === n));
  if (hits.length === 1) return hits[0]!.rid;
  if (hits.length > 1) throw new RunToolError(`"${ref}" names ${hits.length} runs. Pass the rid.`, { runs: hits.map(runRow) });
  // an older run than the list holds: the Gateway says whether it is one of yours
  if (n === undefined) return r;
  throw new RunToolError(`There is no run "${ref}". list_runs shows them.`);
}

const view = (c: Client, rid: string): Promise<{ run: RunView; lines: TranscriptLine[] }> => runsOf(c, (s) => s.get(rid));

/** The words of a run the list's search looks in (the app's own search, apps/web runs/api.ts). */
const searchText = (r: RunSummary): string => [r.title, r.workflow, r.folderName, r.branch, `is:${r.state}`, r.command].filter(Boolean).join(' ').toLowerCase();

/* ───────── the Registry's catalog: every project at its newest version ───────── */

interface CatalogProject { id: string; name: string; version: number; doc: WorkflowFile }
/** At most this many pages of 100 projects are read (the Library's Find reads at most 1,000, L15). */
const CATALOG_PAGES = 10;
async function catalog(c: Client): Promise<{ projects: CatalogProject[] }> {
  const d = await c.door();
  const projects: CatalogProject[] = [];
  let after: string | undefined;
  for (let i = 0; i < CATALOG_PAGES; i++) {
    const r = await d.catalogList({ limit: 100, ...(after !== undefined ? { after } : {}) });
    if (!r.ok) throw new RunToolError(`The app's projects could not be read: ${r.error.message}`);
    for (const e of r.value.items) projects.push({ id: e.project, name: e.name, version: e.version, doc: e.doc as unknown as WorkflowFile });
    after = r.value.next;
    if (after === undefined) break;
  }
  return { projects };
}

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

/** The repo settings a launch plan asks for (config.env leaves them empty), as a client reads them: a need lists its choices and the one the repo already points at. */
function askedSettings(plan: LaunchPlan): Array<Record<string, unknown>> {
  return (plan.settings ?? []).map((x) => ({ name: x.name, ...(x.description ? { description: x.description } : {}), ...(x.need ? { need: x.need, choices: (x.choices ?? []).map((c) => c.name), ...(x.hint ? { hint: x.hint } : {}) } : {}) }));
}

/**
 * The values for every setting the plan asks for, from `given` (the tool's `settings`): each
 * one line, a need's value one of its choices. Anything missing or wrong is one error naming
 * every setting still to give, with its choices, so the caller can pass them all at once.
 */
function settingsFor(plan: LaunchPlan, given: unknown): Record<string, string> {
  const g = given !== null && typeof given === 'object' && !Array.isArray(given) ? (given as Record<string, unknown>) : {};
  const out: Record<string, string> = {};
  const wrong: string[] = [];
  for (const x of plan.settings ?? []) {
    const v = typeof g[x.name] === 'string' ? (g[x.name] as string).trim() : '';
    const names = (x.choices ?? []).map((c) => c.name);
    if (x.need ? names.includes(v) : v !== '' && !v.includes('\n')) out[x.name] = v;
    else wrong.push(x.need ? `${x.name} (the ${x.need} this repo uses: ${names.join(' or ') || 'no Library plugin provides one'}${x.hint ? `; it points at ${x.hint}` : ''})` : `${x.name}${x.description ? ` (${x.description})` : ''}`);
  }
  if (wrong.length) throw new RunToolError(`The repo leaves settings empty that the run needs. Pass settings with ${wrong.join(', ')}; they travel with the run, and the repository is not written.`, { settings: askedSettings(plan) });
  return out;
}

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
      const limit = typeof a.limit === 'number' ? a.limit : 5;
      const query = String(a.query);
      // the app's projects: the Registry's catalog for what each workflow is, the Library's Find for the ranking
      let projects: CatalogProject[] = [];
      let found: Array<{ project: string; workflow: string; version: number; coverage: number; why: string[] }> = [];
      let appError: string | undefined;
      try {
        projects = (await catalog(c)).projects;
        if (only && !projects.some((p) => p.id === only)) throw new RunToolError(`The app has no project ${only}.`);
        const r = await (await c.door()).findWorkflows({ query, limit, ...(only ? { project: only } : {}) });
        if (!r.ok) throw new RunToolError(`The Library could not search: ${r.error.message}`);
        found = r.value.items.map((h) => ({ project: h.project, workflow: h.workflow, version: h.version, coverage: h.coverage, why: h.reasons.map((x) => (x.snippet ? `${x.label}: ${x.snippet}` : x.label)) }));
      } catch (e) {
        if (!file || (only && e instanceof RunToolError && e.message.startsWith('The app has no project'))) throw e;
        appError = (e as Error).message;
      }
      if (only) projects = projects.filter((p) => p.id === only);
      const appIx = buildIndex(projects.flatMap((p) => entriesOf(p.doc, { prefix: `${p.id}/`, project: { id: p.id, name: p.name } })));
      const digests = new Map(appIx.all().map((d) => [d.key, d]));
      const fileIx = file ? buildIndex(entriesOf(readWorkflowFile(ctx, file), { prefix: 'file/' })) : undefined;
      if (!digests.size && !fileIx?.all().length) return { matches: [], note: 'The app has no saved workflows yet.' };
      const appMatches = found.flatMap((h) => {
        const d = digests.get(`${h.project}/${h.workflow}`);
        return d ? [{ key: d.key, digest: d, coverage: h.coverage, why: h.why, project: h.project, version: h.version }] : [];
      });
      const fileMatches = (fileIx?.search(query, { limit }) ?? []).map((h) => ({ key: h.key, digest: h.digest, coverage: h.coverage, why: h.reasons.map((r) => (r.snippet ? `${r.label}: ${r.snippet}` : r.label)), project: undefined, version: undefined }));
      const hits = [...appMatches, ...fileMatches].sort((x, y) => y.coverage - x.coverage).slice(0, limit);
      const shown = new Set(hits.map((h) => h.key));
      const strong = hits.filter((h) => h.coverage >= 0.5).length;
      const others = strong >= 2 ? [] : [...appIx.all(), ...(fileIx?.all() ?? [])].filter((d) => d.startable && !shown.has(d.key)).slice(0, 15);
      return {
        matches: hits.map((h) => ({
          key: h.key,
          ...(h.project !== undefined ? { project: h.project, version: h.version } : { file }),
          workflow: h.digest.workflow,
          name: h.digest.name,
          ...(h.digest.command ? { command: h.digest.command } : { runs: 'only as a block inside another workflow' }),
          wordsMatched: `${Math.round(h.coverage * 100)}%`,
          why: h.why,
          summary: digestText(h.digest),
        })),
        ...(others.length ? { others: others.map((d) => digestText(d)) } : {}),
        ...(appError ? { app: `Not searched: ${appError}` } : {}),
        next: 'Pick by meaning from these keys only. To run one, ask the person, then start_run with repo, project and workflow (a file match: repo, file and workflow).',
      };
    },
  },
  {
    name: 'record_result',
    title: 'Record a result against a version',
    description:
      "Record what a published version's harness achieved on one task: trials tried, successes, and optionally its cost, a note and a link to the evidence. Works for any run, on FlowBench's engine or anywhere else (an installed harness run by hand, a script, an evaluation harness). It is kept under the version's harness pin, so versions with the same harness share it. Say what ran (ran_form, ran_hash): 'build' is the version's own build, whose hash must be its pin; 'installed' is a harness compiled at install time, whose hash is in its harness.lock.json and is kept as said. Put what the pin leaves out but the result depends on in context (runner, model, kit version, repository settings, commit), so results can be split by it. key is required: the same key on a retry records once. A wrong result can be withdrawn with withdraw_result.",
    input: {
      project: z.string().min(1).describe("The app's project id."),
      version: z.number().int().min(1).describe('The published version whose harness ran.'),
      task: z.string().min(1).max(200).describe('What was tried, in your words; the same words each time for the same task.'),
      trials: z.number().int().min(1).describe('How many tries.'),
      successes: z.number().int().min(0).describe('How many of them succeeded.'),
      key: z.string().min(1).max(200).describe('An idempotency key for this result, e.g. your run id and task: the same key on a retry records it once.'),
      ran_form: z.enum(['build', 'installed']).optional().describe("What ran: the version's own build, or a harness installed in a repository."),
      ran_hash: z.string().optional().describe('Its hash (sha256:…): the pin for a build, the lock file’s hash for an installed harness.'),
      ran_compiler: z.string().optional().describe('The compiler that made it, if known (from the lock file).'),
      context: z.record(z.string(), z.string()).optional().describe('What the pin leaves out, e.g. {"runner": "claude-code 2.1", "model": "claude-opus-5-5", "commit": "abc123"}. Keys: lower-case letters, digits, "_" or "-"; at most 20.'),
      tokens: z.number().int().min(0).optional().describe('Tokens all the trials used.'),
      usd: z.number().min(0).optional().describe('What all the trials cost, in US dollars.'),
      note: z.string().max(2000).optional(),
      link: z.string().optional().describe('An http(s) address where the evidence lives.'),
    },
    readOnly: false,
    idempotent: true,
    run: async (c, _ctx, a) => {
      const tokens = typeof a.tokens === 'number' ? a.tokens : undefined;
      const usd = typeof a.usd === 'number' ? a.usd : undefined;
      const cost = tokens === undefined && usd === undefined ? undefined : { ...(tokens === undefined ? {} : { tokens }), ...(usd === undefined ? {} : { usd }) };
      const form = s(a, 'ran_form');
      const hash = s(a, 'ran_hash');
      const compiler = s(a, 'ran_compiler');
      if ((form === undefined) !== (hash === undefined)) throw new RunToolError('Give ran_form and ran_hash together, or neither.');
      const kind: 'build' | 'installed' | undefined = form === 'build' ? 'build' : form === 'installed' ? 'installed' : undefined;
      if (form !== undefined && kind === undefined) throw new RunToolError("ran_form is 'build' or 'installed'.");
      const ran = kind === undefined || hash === undefined ? undefined : { form: kind, hash, ...(compiler === undefined ? {} : { compiler }) };
      const context = typeof a.context === 'object' && a.context !== null ? Object.fromEntries(Object.entries(a.context).map(([k, v]) => [k, String(v)])) : undefined;
      const note = s(a, 'note');
      const link = s(a, 'link');
      const key = s(a, 'key');
      if (key === undefined) throw new RunToolError('Give key: the same key on a retry records the result once.');
      const project = String(a.project);
      const version = Number(a.version);
      const r = await (await c.door()).resultRecord(key, {
        project,
        version,
        task: String(a.task),
        trials: Number(a.trials),
        successes: Number(a.successes),
        ...(ran === undefined ? {} : { ran }),
        ...(context === undefined ? {} : { context }),
        ...(cost === undefined ? {} : { cost }),
        ...(note === undefined ? {} : { note }),
        ...(link === undefined ? {} : { link }),
      });
      if (!r.ok) throw new RunToolError(r.error.message, r.error.details === undefined ? {} : { details: r.error.details });
      return { recorded: r.value, next: `get_results with project ${project} and version ${String(version)} shows every task's rate.` };
    },
  },
  {
    name: 'withdraw_result',
    title: 'Withdraw a result',
    description: 'Withdraw a result recorded by mistake (its id from record_result or get_results), with a reason. It stays listed, marked withdrawn, and no summary counts it. It cannot be put back: record it again instead.',
    input: {
      project: z.string().min(1).describe("The app's project id."),
      result: z.number().int().min(1).describe("The result's id."),
      reason: z.string().min(1).max(2000).describe('Why, in a sentence.'),
    },
    readOnly: false,
    idempotent: true,
    run: async (c, _ctx, a) => {
      const project = String(a.project);
      const result = Number(a.result);
      const r = await (await c.door()).resultWithdraw(randomUUID(), { project, result, reason: String(a.reason) });
      if (!r.ok) throw new RunToolError(r.error.message);
      return { withdrawn: r.value };
    },
  },
  {
    name: 'get_results',
    title: "A version's results",
    description:
      "What a published version's harness achieved: per task, the results recorded, trials, successes, the success rate and its 95% interval (low, high), costs over the trials that reported them, and how many ran an installed harness; then the same over all tasks, and the newest results themselves. Withdrawn results are listed but not counted. by splits each task by a context key (e.g. model). To compare two versions, call it for each: rates whose intervals overlap may not differ.",
    input: {
      project: z.string().min(1).describe("The app's project id."),
      version: z.number().int().min(1).describe('The published version.'),
      by: z.string().optional().describe('A context key to split each task by, e.g. "model".'),
      newest: z.number().int().min(0).max(100).optional().describe('How many of the newest results to list too. Default 10.'),
    },
    readOnly: true,
    idempotent: true,
    run: async (c, _ctx, a) => {
      const door = await c.door();
      const project = String(a.project);
      const version = Number(a.version);
      const summary = await door.resultSummary(project, version, s(a, 'by'));
      if (!summary.ok) throw new RunToolError(summary.error.message);
      const newest = typeof a.newest === 'number' ? a.newest : 10;
      if (newest === 0) return { ...summary.value };
      const list = await door.resultList({ project, version, limit: newest });
      if (!list.ok) throw new RunToolError(list.error.message);
      return { ...summary.value, newest: list.value.items, ...(list.value.next === undefined ? {} : { more: true }) };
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
      'Runs, newest first, one short row each: rid, #n and title, workflow, repo, state (running, needs-you, stopped, done, failed, abandoned), the step it is at, how many things wait on a person. Filter by state, or search words (the same search as the app: title, workflow, repo, branch, command; is:failed names a state).',
    input: {
      state: z.enum(['running', 'needs-you', 'stopped', 'done', 'failed', 'cancelled', 'abandoned', 'unfinished']).optional().describe('Only runs in this state; "unfinished" = running, needs-you or stopped.'),
      q: z.string().optional().describe('Search words, as in the app.'),
      project: z.string().optional().describe("The app's project id: its runs plus runs that belong to none."),
      limit: z.number().int().min(1).max(100).optional().describe('Default 20.'),
    },
    readOnly: true,
    run: async (c, _ctx, a) => {
      let runs = await listOf(c, s(a, 'project'));
      const words = (s(a, 'q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      if (words.length) runs = runs.filter((r) => words.every((w) => searchText(r).includes(w)));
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
      'Everything open across runs (or in one run) that waits on a person: gates to approve or reject, halted steps (retry, continue in the agent session, or abandon), questions an agent asked, and permission requests for a tool call. Each item has its id, the question, evidence files and the answer options for answer_need.',
    input: { run: RID.optional() },
    readOnly: true,
    run: async (c, _ctx, a) => {
      const one = s(a, 'run');
      const rids = one ? [await ridOf(c, one)] : (await listOf(c)).filter((r) => r.open > 0).map((r) => r.rid);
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
      'Answer one item from list_needs or get_run: `answer` is one of its answer option ids (a gate decision such as approve or reject, retry, continue or abandon for a halt, an option id for a permission). A question takes your reply as `comment` (or as `answer`). Give `comment` when the option needsComment (continue and abandon); a halt retry takes it as a note for the agent when the option says takesNote. The answer goes to the run exactly as the app would send it.',
    input: {
      item: z.string().describe('The item id.'),
      answer: z.string().optional().describe('An answer option id. For a question: your reply.'),
      comment: z.string().optional().describe('Why (a gate), the reason (abandon), or the reply (a question).'),
    },
    readOnly: false,
    run: async (c, _ctx, a) => {
      const ref = String(a.item ?? '');
      const cut_ = ref.indexOf(':');
      const rid = cut_ > 0 ? ref.slice(0, cut_) : '';
      if (!rid) throw new RunToolError('Pass the item id from list_needs.');
      const { run: v } = await view(c, rid);
      const it = v.items.find((i) => itemRef(i) === ref);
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
      await runsOf(c, (src) => src.answer(rid, it.id, opt.id, comment));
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
      '- From a workflow file: pass `repo`, `file` (a flowbench.workflow/v1 workflow.json, e.g. one you built with the authoring tools) and dryRun: the app compiles it, checks the repo and lists the four stages (compile, agents ready, check, start) and the files the harness lays on the run\'s own branch. A run itself starts only from a saved version of an app project.\n' +
      "`inputs` fills the Trigger's inputs by port (list_repos names them); `input` is enough when it has one. Each run works in its own git worktree on its own branch.",
    input: {
      repo: z.string().describe('The repo: a name or a path from list_repos.'),
      command: z.string().optional().describe('The workflow command, e.g. /feature.'),
      input: z.string().optional().describe("The text for the Trigger's only input (the ticket, the request)."),
      inputs: z.record(z.string(), z.string()).optional().describe('Input text by port, when the Trigger has several.'),
      file: z.string().optional().describe('A workflow.json to compile and check against the repo (relative to the server folder or absolute).'),
      workflow: z.string().optional().describe('With file or project: the workflow id (find_workflow gives it).'),
      project: z.string().optional().describe("The app's project id: with workflow, run that project's newest saved version; with file, the run shows under that project only."),
      dryRun: z.boolean().optional().describe('Check and plan only: nothing is written or started.'),
      settings: z.record(z.string(), z.string()).optional().describe("Repo settings the run asks for (dryRun lists them under settings), by name, e.g. {\"use_tracker\": \"jira\"} to pick the Library plugin a step's need uses in this repo. They travel with the run; the repository is not written."),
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
        // runs start from a saved version of a project (the engine runs what was published)
        if (a.dryRun !== true) throw new RunToolError('Runs start from a saved version of a project now: pass project and workflow (find_workflow names them) with repo.');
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
      // From a workflow file or a project: plan (compile, check, start), then launch.
      let doc: WorkflowFile;
      let version: number | undefined;
      const source = file ?? `project ${fromProject}`;
      if (fromProject) {
        const p = (await catalog(c)).projects.find((x) => x.id === fromProject);
        if (!p) throw new RunToolError(`The app has no project ${fromProject}. find_workflow lists them.`);
        if (p.version === undefined) throw new RunToolError(`${p.name} has no saved version yet: save one in the app first.`);
        doc = p.doc;
        version = p.version;
      } else doc = readWorkflowFile(ctx, file!);
      const withCommand = (doc.workflows ?? []).filter((w) => w.steps.some((st) => st.kind === 'trigger' && (st as { command?: string }).command));
      const wfId = s(a, 'workflow') ?? (withCommand.length === 1 ? withCommand[0]!.id : undefined);
      if (!wfId) throw new RunToolError(`${source} has ${withCommand.length} workflows with a command: pass workflow.`, { workflows: withCommand.map((w) => w.id) });
      const body = { workflow: wfId, doc, folder: repo.path, ...(s(a, 'project') ? { project: s(a, 'project') } : {}), ...(version !== undefined ? { version } : {}) };
      const { plan } = await c.post<{ plan: LaunchPlan }>('/runs/launch/plan', body);
      const stages = plan.steps.map((x) => `${x.stage}: ${x.state}${x.text ? ` · ${x.text}` : ''}${x.fix ? ` (fix: ${x.fix.text})` : ''}${x.output ? `\n${cut(x.output, 1500)}` : ''}${x.note ? `\nnote: ${cut(x.note, 1500)}` : ''}`);
      const inputs = fill(plan.inputs);
      const missing = plan.inputs.filter((p) => !inputs[p.port]?.trim()).map((p) => `${p.port} (${p.label})`);
      const shape = { command: plan.command, workflow: plan.workflowName, harness: `${plan.harness.name} ${plan.harness.version} #${plan.harness.hash.slice(0, 8)}`, files: plan.files.map((x) => `${x.action} ${x.path}`), ...(plan.base ? { base: plan.base } : {}), stages };
      if (a.dryRun === true) return { ok: plan.ok, ...shape, inputs: plan.inputs.map((p) => ({ port: p.port, label: p.label })), ...(missing.length ? { missing } : {}), ...(plan.settings?.length ? { settings: askedSettings(plan) } : {}) };
      if (!plan.ok) throw new RunToolError('The run cannot start.', shape);
      if (missing.length) throw new RunToolError(`Give the input first: ${missing.join(', ')}.`);
      const settings = settingsFor(plan, a.settings);
      const r = await c.post<{ ok: boolean; rid?: string; error?: string; steps?: LaunchStep[] }>('/runs/launch', { token: plan.token, command: plan.command, inputs, ...(Object.keys(settings).length ? { settings } : {}) });
      if (!r.rid) throw new RunToolError(r.error ?? 'The run did not start.', { stages: (r.steps ?? []).map((x) => `${x.stage}: ${x.state} · ${x.text}`) });
      return { rid: r.rid, started: `${plan.command} in ${repo.name}`, files: plan.files.length, next: 'wait_for_run follows it until it needs someone or ends.' };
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
      const why = (r: Pick<RunSummary, 'state' | 'open'>) => (FINISHED.includes(r.state) ? 'ended' : r.state === 'stopped' ? 'stopped' : r.open > 0 ? 'needs someone' : 'changed');
      const answer = async (said: string, which?: string) => {
        if (!which) return { returned: said, runs: (await listOf(c)).filter((r) => !FINISHED.includes(r.state)).map(runRow) };
        const { run: v } = await view(c, which);
        return {
          returned: said,
          ...runRow(v),
          needsYou: v.items.filter(isOpen).map((i) => needRow(i)),
          lanes: v.lanes.filter((l) => l.state === 'running' || l.state === 'waiting').map(laneLine),
        };
      };
      // Already there?
      let before: RunSummary[] = [];
      if (rid && !change) {
        const { run: v } = await view(c, rid);
        if (settled(v)) return answer('already', rid);
      }
      if (!rid) {
        before = await listOf(c);
        const hit = before.find((r) => !FINISHED.includes(r.state) && r.open > 0);
        if (hit && !change) return answer('already', hit.rid);
        if (!before.some((r) => !FINISHED.includes(r.state))) return { returned: 'nothing running', runs: [] };
      }
      const ctl = new AbortController();
      const stopOuter = () => ctl.abort();
      o.signal?.addEventListener('abort', stopOuter);
      const started = Date.now();
      let hit: { why: string; rid: string } | undefined;
      const tick = setInterval(() => o.progress?.(Math.round((Date.now() - started) / 1000), 'waiting'), 20_000);
      const timer = setTimeout(() => ctl.abort(), timeout);
      try {
        if (rid) {
          // the run's own stream: each event is folded, then its summary read
          await runsOf(c, async (src) => {
            await src.follow(
              rid,
              ctl.signal,
              () => {
                const r = src.foldOf(rid)?.summary();
                if (hit || !r) return;
                if (change || settled(r)) {
                  hit = { why: why(r), rid };
                  ctl.abort();
                }
              },
              () => undefined,
            );
          });
        } else {
          // no stream of every run: the list, looked at again every few seconds
          const sig = (r: RunSummary) => `${r.state}/${String(r.open)}/${r.current ?? ''}`;
          const was = new Map(before.map((r) => [r.rid, r]));
          while (!hit && !ctl.signal.aborted) {
            await new Promise<void>((done) => {
              const w = setTimeout(done, LIST_EVERY_MS);
              ctl.signal.addEventListener('abort', () => {
                clearTimeout(w);
                done();
              }, { once: true });
            });
            if (ctl.signal.aborted) break;
            for (const r of await listOf(c)) {
              const prev = was.get(r.rid);
              was.set(r.rid, r);
              if (prev && sig(prev) === sig(r)) continue;
              // a change, or a run that came to need someone, stop or end since the last look
              if (change || (settled(r) && !(prev && settled(prev)))) {
                hit = { why: why(r), rid: r.rid };
                break;
              }
            }
          }
        }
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
      "Tell an agent of a run something while it works (a correction, more context, a new priority): it goes into that agent's own session (`agent`: a lane id from get_run) and it reads it mid-turn. Without `agent` it goes to the first agent at work. It fails when no agent is working (answer what waits with answer_need instead).",
    input: { run: RID, text: z.string().describe('What to tell it.'), agent: z.string().optional().describe('A lane id from get_run (an agent inside a step). Omit for the agent at work.') },
    readOnly: false,
    run: async (c, _ctx, a) => {
      const rid = await ridOf(c, String(a.run ?? ''));
      const text = String(a.text ?? '');
      if (!text.trim()) throw new RunToolError('Say what to tell it (text).');
      await runsOf(c, (src) => src.message(rid, text, s(a, 'agent')));
      return { rid, delivery: 'sent' };
    },
  },
  {
    name: 'read_run_file',
    title: 'Read a run file',
    description: "A file the run wrote (as text), or a folder's entries. path is relative to the run's files (get_run lists them; .work/runs/<run>/ in front is dropped); leave it empty for the top folder. Long files are cut: offset reads on.",
    input: { run: RID, path: z.string().optional(), offset: z.number().int().min(0).optional().describe('Characters to skip.') },
    readOnly: true,
    run: async (c, _ctx, a) => {
      const rid = await ridOf(c, String(a.run ?? ''));
      const path = runPath(s(a, 'path') ?? '');
      const f = await runsOf(c, (src) => src.files(rid, path));
      if (f.kind === 'folder') return { rid, path: f.path, folder: f.entries.map((e) => (e.kind === 'folder' ? `${e.path}/` : e.path)), ...(f.next !== undefined ? { more: true } : {}) };
      const from = typeof a.offset === 'number' ? a.offset : 0;
      const text = f.text.slice(from, from + FILE_CUT);
      const rest = f.text.length - from - text.length;
      return { rid, path: f.path, size: f.size, text, ...(rest > 0 ? { more: rest, next: `offset ${from + text.length} reads on.` } : {}) };
    },
  },
  {
    name: 'delete_run',
    title: 'Delete a run',
    description: 'Delete an ended run for good: its record and files, and with branches true its run branch too. A run still going is refused: abandon_run it first. Ask the person before calling this.',
    input: { run: RID, branches: z.boolean().optional().describe("Also delete the run's branch (default false: it stays).") },
    readOnly: false,
    destructive: true,
    run: async (c, _ctx, a) => {
      const rid = await ridOf(c, String(a.run ?? ''));
      const r = await runsOf(c, (src) => src.delete(rid, a.branches === true));
      return { rid, did: 'Deleted.', removed: { events: r.removed.lines, files: r.removed.files, branches: r.removed.branches } };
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
      await runsOf(c, (src) => src.command(rid, 'stop', {}));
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
      await runsOf(c, (src) => src.command(rid, 'resume', {}));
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
      const fresh = await runsOf(c, (src) => src.restart(rid));
      return { rid: fresh, restartOf: rid, next: 'wait_for_run follows the new run.' };
    },
  },
  {
    name: 'continue_run',
    title: 'Continue a run on a newer version',
    description:
      "Continue a run on a newer version of its workflow (docs/runs-update.md, ADR-0059), the way the app's \"Continue on vN\" does, whether the run stopped or ended (done, failed, cancelled, abandoned): a new, linked run on a new branch, from the old run's last commit, carrying the finished steps that still hold (the compiled step unchanged, and every input it read carried); every step after a change runs again. The old run stays as it is. " +
      "It takes the run's project's newest saved version. Use dryRun first: it lists each step as keep, again (with why), new or gone, and where the new run picks up. `rerun` runs kept steps again anyway (their key from the dry run), and what follows them; nothing makes a step carry that the rule runs again. The run must not be working: stop_run first.",
    input: {
      run: RID,
      rerun: z.array(z.string()).optional().describe('Step keys of kept steps to run again anyway (from the dry run); what follows them runs again too.'),
      dryRun: z.boolean().optional().describe('Plan only: nothing is written or started.'),
      settings: z.record(z.string(), z.string()).optional().describe("Repo settings the run asks for (dryRun lists them under settings), by name, e.g. {\"use_tracker\": \"jira\"} to pick the Library plugin a step's need uses in this repo. They travel with the run; the repository is not written."),
    },
    readOnly: false,
    run: async (c, _ctx, a) => {
      const rid = await ridOf(c, String(a.run ?? ''));
      const { run: v } = await view(c, rid);
      // a run is pinned to a published version: it continues on its project's newest one
      const p = v.project ? (await catalog(c)).projects.find((x) => x.id === v.project) : undefined;
      if (!p || p.version === undefined) throw new RunToolError(v.project ? `Project ${v.project} has no saved version the app has sent yet: open it in the app first.` : 'This run belongs to no project, so there is no newer version to continue on.');
      const rerun = Array.isArray(a.rerun) ? (a.rerun as unknown[]).filter((k): k is string => typeof k === 'string') : [];
      const body = { project: p.id, version: p.version, workflow: v.workflowId, doc: p.doc, folder: v.folder, continues: rid, ...(rerun.length ? { rerun } : {}) };
      const { plan } = await c.post<{ plan: LaunchPlan }>('/runs/launch/plan', body);
      const u = plan.update;
      const shape = {
        to: `v${String(p.version)}`,
        ...(u?.blocked ? { blocked: u.blocked } : {}),
        ...(u?.startsAt ? { picksUpAt: u.startsAt } : {}),
        carried: u?.carried ?? 0,
        steps: (u?.rows ?? []).filter((r) => r.fate !== 'todo' || r.why).map((r) => `${r.fate} ${r.key} (${r.name})${r.why ? ` · ${r.why}` : ''}${r.fate === 'keep' ? ' · can run again' : ''}`),
        stages: plan.steps.map((x) => `${x.stage}: ${x.state}${x.text ? ` · ${x.text}` : ''}${x.fix ? ` (fix: ${x.fix.text})` : ''}`),
      };
      if (a.dryRun === true) return { ok: plan.ok, ...shape, ...(plan.settings?.length ? { settings: askedSettings(plan) } : {}) };
      if (!plan.ok) throw new RunToolError(u?.blocked ?? 'The run cannot continue.', shape);
      const settings = settingsFor(plan, a.settings);
      const r = await c.post<{ ok: boolean; rid?: string; error?: string; steps?: LaunchStep[] }>('/runs/launch', { token: plan.token, inputs: {}, ...(Object.keys(settings).length ? { settings } : {}) });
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
      await runsOf(c, (src) => src.command(rid, 'abandon', { why: reason }));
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
