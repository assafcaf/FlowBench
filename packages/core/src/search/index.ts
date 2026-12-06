/**
 * Find a workflow by describing a use case (docs/search.md). Pure: the app, the MCP server and the
 * agent rerank all read the same digest and the same ranking.
 *
 * Ranking is lexical and instant: BM25-style term weights over the workflow's own words, in
 * fields with weights (name and command first, then description, the workflow's shape, its step
 * names, then the text inside steps, agents and skills). Query words are stemmed and expanded with
 * a small table of SDLC synonyms ("fix" also finds "bug"), and the word being typed matches as a
 * prefix. Every hit says why it matched: the places its words were found, in plain words.
 *
 * Meaning beyond words is the agent's job: `rerankPrompt` hands the candidates (never anything
 * else) to an agent, and `parseRerank` keeps only picks that name a candidate.
 */
import type { AgentStep, GateStep, Slug, Step, TriggerStep, Workflow, WorkflowFile } from '@flowbench/schema';
import { must } from '../fault.js';
import { shownName, withStepNames } from '../graph/names.js';

/* ───────── what is searched ───────── */

/** One workflow to search, with where it lives. `key` is unique across all entries. */
export interface SearchEntry {
  key: string;
  doc: WorkflowFile;
  workflow: Slug;
  /** The project it belongs to (the app's projects), shown with the hit. */
  project?: { id: string; name: string };
}

export type SearchField = 'name' | 'command' | 'description' | 'traits' | 'steps' | 'detail' | 'agents' | 'skills' | 'inputs';

const WEIGHT: Record<SearchField, number> = { name: 3, command: 2.5, description: 2, traits: 1.6, steps: 1.4, inputs: 1, agents: 1.1, detail: 1, skills: 0.8 };

/** A place a word can be found: a label a person reads ("Gate: Approve design") and its text. */
interface Item {
  field: SearchField;
  label: string;
  text: string;
  /** Show the text with the label (a description, a task); otherwise the label says it all. */
  quote: boolean;
  stems: string[];
}

/** What a workflow is, in a few lines: for a result row, an MCP answer and the agent prompt. */
export interface Digest {
  key: string;
  workflow: Slug;
  name: string;
  description: string;
  project?: { id: string; name: string };
  /** The slash command when people start it; undefined when it only runs as a block. */
  command?: string;
  startable: boolean;
  /** What the Trigger asks for, by port. */
  inputs: Array<{ port: string; hint?: string }>;
  /** The steps in order, as "Agent step Plan (planner)", without Trigger and End. */
  steps: string[];
  agents: string[];
  gates: string[];
  loops: number;
  parallel: boolean;
  /** What the End delivers, in words, when it says. */
  delivers?: string;
  /** Shape facts in words: "1 approval gate", "retries up to 3 times", "runs work in parallel". */
  traits: string[];
}

const KIND_WORD: Record<Step['kind'], string> = { trigger: 'Trigger', agent: 'Agent step', script: 'Script', check: 'Check', gate: 'Gate', workflow: 'Workflow', end: 'End' };
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Steps in a readable order: by canvas position when there is one (left to right), else as written. */
function ordered(wf: Workflow): Step[] {
  const pos = wf.layout?.positions ?? {};
  const has = wf.steps.every((s) => pos[s.id]);
  if (!has) return wf.steps;
  return [...wf.steps].sort((a, b) => must(pos[a.id], 'pos[a.id]').x - must(pos[b.id], 'pos[b.id]').x || must(pos[a.id], 'pos[a.id]').y - must(pos[b.id], 'pos[b.id]').y);
}

/** True when people start it (a Trigger that is not `called`). */
const startedBy = (wf: Workflow): TriggerStep | undefined => wf.steps.find((s): s is TriggerStep => s.kind === 'trigger' && s.on !== 'called');

export function digestOf(e: SearchEntry): Digest {
  const wf = withStepNames(e.doc).workflows.find((w) => w.id === e.workflow);
  if (!wf) throw new Error(`No workflow ${e.workflow}.`);
  const trig = startedBy(wf);
  const ns = e.doc.harness.namespace ?? '';
  const work = ordered(wf).filter((s) => s.kind !== 'trigger' && s.kind !== 'end');
  const gates = work.filter((s): s is GateStep => s.kind === 'gate');
  const loops = wf.connections.filter((c) => c.kind === 'loop');
  const parallel = wf.connections.some((c) => c.kind === 'dispatch' && ((c.fanOut ?? 1) > 1 || !!c.forEach));
  const agents = [...new Set(work.filter((s): s is AgentStep => s.kind === 'agent').map((s) => s.agent))];
  const nested = work.filter((s) => s.kind === 'workflow').map((s) => shownName(s));
  const end = wf.steps.find((s) => s.kind === 'end' && s.deliver);
  const traits: string[] = [];
  if (gates.length) traits.push(gates.length === 1 ? 'a human approval gate' : `${gates.length} human approval gates`);
  if (loops.length) {
    const max = Math.max(...loops.map((c) => c.maxAttempts ?? 1));
    traits.push(`retries up to ${max} times`);
  }
  if (parallel) traits.push('runs work in parallel');
  if (nested.length) traits.push(`runs ${nested.join(', ')} inside`);
  const startInputs = trig?.outputs ?? [];
  return {
    key: e.key,
    workflow: wf.id,
    name: wf.name,
    description: wf.description,
    ...(e.project ? { project: e.project } : {}),
    ...(trig ? { command: `/${ns}${trig.command ?? trig.id}` } : {}),
    startable: !!trig,
    inputs: startInputs.map((p, i) => ({ port: p.name, ...(i === 0 && trig?.argumentHint ? { hint: trig.argumentHint } : {}) })),
    steps: work.map((s) => `${KIND_WORD[s.kind]} ${shownName(s)}${s.kind === 'agent' ? ` (${s.agent})` : ''}`),
    agents,
    gates: gates.map((g) => shownName(g)),
    loops: loops.length,
    parallel,
    ...(end && end.kind === 'end' && end.deliver ? { delivers: end.deliver } : {}),
    traits: [...traits, plural(work.length, 'step')],
  };
}

/** The searchable items of a workflow. */
function itemsOf(e: SearchEntry, d: Digest): Item[] {
  const wf = must(withStepNames(e.doc).workflows.find((w) => w.id === e.workflow), 'e.doc.workflows.find((w) => w.id === e.workflow)');
  const L = e.doc.library;
  const out: Item[] = [];
  const add = (field: SearchField, label: string, text: string, quote: boolean, extra = '') => {
    if (!text.trim() && !extra) return;
    out.push({ field, label, text, quote, stems: tokens(`${text} ${extra}`).map((t) => t.stem) });
  };
  add('name', d.name, d.name, false);
  if (d.command) add('command', d.command, d.command, false);
  add('description', 'Description', d.description, true);
  // The shape in words, with the words people use for it.
  const gates = wf.steps.filter((s) => s.kind === 'gate');
  const work = wf.steps.filter((s) => s.kind !== 'trigger' && s.kind !== 'end').length;
  if (gates.length) add('traits', `Has ${d.traits[0]}`, '', false, 'approval approve human gate sign off decision');
  if (d.loops) add('traits', `It ${d.traits.find((t) => t.startsWith('retries'))}`, '', false, 'retry loop until again repeat attempt');
  if (d.parallel) add('traits', 'It runs work in parallel', '', false, 'parallel fan out concurrent many');
  if (work <= 4) add('traits', `Small: ${plural(work, 'step')}`, '', false, 'small quick simple short light');
  if (work >= 8) add('traits', `Thorough: ${plural(work, 'step')}`, '', false, 'thorough full large complete');
  for (const s of wf.steps) {
    if (s.kind === 'end') {
      if (s.deliver) add('detail', `${shownName(s)} delivers`, s.deliver, true);
      continue;
    }
    if (s.kind === 'trigger') {
      for (const p of s.outputs ?? []) add('inputs', `Asks for ${p.name}`, p.name.replace(/[-_]/g, ' '), false, p.artifact ?? '');
      if (s.argumentHint) add('inputs', `Asks for ${s.argumentHint}`, s.argumentHint, false);
      continue;
    }
    add('steps', `${KIND_WORD[s.kind]}: ${shownName(s)}`, shownName(s), false);
    if (s.description) add('detail', shownName(s), s.description, true);
    if (s.kind === 'agent') {
      add('detail', shownName(s), s.task, true);
      for (const w of s.doneWhen ?? []) add('detail', `${shownName(s)} is done when`, w.text, true);
      const a = L.agents.find((x) => x.name === s.agent);
      add('agents', `Agent ${s.agent}`, a?.description ?? '', !!a?.description, s.agent);
      for (const k of new Set([...(a?.skills ?? []), ...(s.skills ?? [])])) {
        const sk = L.skills.find((x) => x.name === k);
        add('skills', `Skill ${k}`, sk?.description ?? '', !!sk?.description, k);
      }
    }
    if (s.kind === 'gate') add('detail', `${shownName(s)} asks`, s.question, true);
    if (s.kind === 'script' || s.kind === 'check') {
      const sc = L.scripts.find((x) => x.name === s.script);
      add('detail', `${shownName(s)} runs ${s.script}`, sc?.description ?? '', !!sc?.description, s.script);
    }
    if (s.kind === 'workflow') {
      const inner = e.doc.workflows.find((w) => w.id === s.workflow);
      if (inner) add('detail', `${shownName(s)} runs ${inner.name}`, inner.description, !!inner.description, inner.name);
    }
  }
  // Same label twice (an agent used by two steps): keep one.
  const seen = new Set<string>();
  return out.filter((i) => {
    const k = `${i.field}\u0000${i.label}\u0000${i.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/* ───────── words ───────── */

const STOP = new Set(
  'a an the and or of to for in on at by with from into onto as is are be been it its this that these those i me my we our you your want need needs like some any so do does done how what which when where who why can could should would will just then than also very please workflow workflows flow use using one thing something get make let'.split(' '),
);

/** A light English stemmer: enough for "tests/testing/tested", "reviewer", "approval". */
export function stem(w: string): string {
  let s = w;
  if (s.length <= 3) return s;
  if (s.endsWith('ies') && s.length > 4) s = s.slice(0, -3) + 'y';
  else if (/(ss|us)$/.test(s)) {
    /* class, status */
  } else if (/(sh|ch|x|ss)es$/.test(s)) s = s.slice(0, -2);
  else if (s.endsWith('s')) s = s.slice(0, -1);
  if (s.endsWith('ing') && s.length > 5) s = s.slice(0, -3);
  else if (s.endsWith('ed') && s.length > 4) s = s.slice(0, -2);
  else if (s.endsWith('er') && s.length > 5) s = s.slice(0, -2);
  else if (s.endsWith('al') && s.length > 6) s = s.slice(0, -2);
  else if (s.endsWith('ion') && s.length > 6) s = s.slice(0, -3);
  if (/([b-df-hj-np-tv-z])\1$/.test(s) && !/(ll|ss|zz)$/.test(s)) s = s.slice(0, -1);
  if (s.endsWith('e') && s.length > 4) s = s.slice(0, -1);
  return s;
}

export interface Token {
  word: string;
  stem: string;
}

/** Words of a text: lower case, split at punctuation, kebab, snake and camel case; no stop words. */
export function tokens(text: string): Token[] {
  const words = text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP.has(w));
  return words.map((word) => ({ word, stem: stem(word) }));
}

/** Words that mean the same thing in a software team. A word may sit in two groups. */
const GROUPS: string[][] = [
  ['bug', 'fix', 'bugfix', 'defect', 'hotfix', 'patch', 'broken', 'regression', 'error', 'crash', 'repair', 'issue'],
  ['test', 'qa', 'unit', 'e2e', 'coverage', 'suite', 'verify'],
  ['flaky', 'flake', 'intermittent', 'unstable', 'nondeterministic'],
  ['approve', 'approval', 'signoff', 'gate', 'human', 'consent', 'accept', 'decision', 'sign'],
  ['review', 'critique', 'inspect', 'audit', 'feedback'],
  ['ship', 'release', 'deploy', 'deliver', 'publish', 'merge', 'pr', 'launch', 'rollout'],
  ['feature', 'implement', 'build', 'develop', 'enhancement', 'story', 'code', 'coding'],
  ['plan', 'design', 'architect', 'architecture', 'proposal', 'spec'],
  ['research', 'investigate', 'explore', 'analyse', 'analyze', 'study', 'triage', 'diagnose'],
  ['doc', 'docs', 'documentation', 'readme', 'guide', 'write'],
  ['refactor', 'cleanup', 'restructure', 'tidy', 'rewrite', 'simplify'],
  ['ticket', 'issue', 'jira', 'story', 'task', 'request'],
  ['parallel', 'fan', 'fanout', 'concurrent', 'dispatch', 'batch'],
  ['retry', 'loop', 'again', 'repeat', 'attempt', 'iterate', 'until'],
  ['security', 'vulnerability', 'cve', 'secure', 'exploit'],
  ['migrate', 'migration', 'upgrade', 'port', 'bump'],
  ['dependency', 'deps', 'package', 'library', 'bump'],
  ['performance', 'perf', 'speed', 'slow', 'latency', 'optimize', 'fast'],
  ['incident', 'outage', 'oncall', 'postmortem', 'urgent', 'hotfix'],
  ['small', 'quick', 'tiny', 'minor', 'simple', 'light', 'short'],
  ['data', 'dataset', 'schema', 'database', 'db'],
  ['ui', 'frontend', 'interface', 'screen', 'page', 'css', 'design'],
];
const SYN = new Map<string, Set<string>>();
for (const g of GROUPS) {
  const stems = g.map(stem);
  for (const s of stems) {
    const set = SYN.get(s) ?? new Set<string>();
    stems.forEach((x) => x !== s && set.add(x));
    SYN.set(s, set);
  }
}

/* ───────── ranking ───────── */

export interface Reason {
  field: SearchField;
  /** Where, in words: "Gate: Approve design", "Agent tester", "Description". */
  label: string;
  /** A short window of the text around the match; absent when the label says it all. */
  snippet?: string;
  /** The words of label + snippet that matched, as written there (for highlighting). */
  marks: string[];
}

export interface SearchHit {
  key: string;
  entry: SearchEntry;
  digest: Digest;
  score: number;
  /** Share of the query's words found (0..1). */
  coverage: number;
  /** Why it matched, strongest first, at most three. */
  reasons: Reason[];
}

interface Indexed {
  entry: SearchEntry;
  digest: Digest;
  items: Item[];
  /** stem → weighted, saturated term frequency over the fields. */
  tf: Map<string, number>;
}

const K1 = 1.2;
const sat = (tf: number) => (tf * (K1 + 1)) / (tf + K1);

function indexOne(entry: SearchEntry): Indexed {
  const digest = digestOf(entry);
  const items = itemsOf(entry, digest);
  const per = new Map<string, Map<SearchField, number>>();
  for (const it of items)
    for (const s of it.stems) {
      const m = per.get(s) ?? new Map<SearchField, number>();
      m.set(it.field, (m.get(it.field) ?? 0) + 1);
      per.set(s, m);
    }
  const tf = new Map<string, number>();
  for (const [s, m] of per) {
    let v = 0;
    for (const [f, n] of m) v += WEIGHT[f] * sat(n);
    tf.set(s, v);
  }
  return { entry, digest, items, tf };
}

/** An index over entries; build it once per catalogue, query it as people type. */
export interface SearchIndex {
  size: number;
  search: (query: string, o?: { limit?: number; typing?: boolean }) => SearchHit[];
  /** Every entry's digest, startable first (what to show before anything is typed). */
  all: () => Digest[];
}

export function buildIndex(entries: SearchEntry[]): SearchIndex {
  const idx: Indexed[] = [];
  for (const e of entries) {
    try {
      idx.push(indexOne(e));
    } catch {
      /* a workflow id that is not in its file: nothing to find */
    }
  }
  const df = new Map<string, number>();
  for (const x of idx) for (const s of x.tf.keys()) df.set(s, (df.get(s) ?? 0) + 1);
  const N = idx.length;
  const idf = (s: string) => {
    const n = df.get(s) ?? 0;
    return Math.log(1 + (N - n + 0.5) / (n + 0.5));
  };
  const vocab = [...df.keys()];

  return {
    size: N,
    all: () => [...idx].sort((a, b) => Number(b.digest.startable) - Number(a.digest.startable)).map((x) => x.digest),
    search(query, o = {}) {
      const q = tokens(query);
      // One concept per distinct stem; the last word may still be being typed.
      const concepts: Array<{ word: string; alts: Array<{ s: string; w: number }> }> = [];
      const seen = new Set<string>();
      q.forEach((t, i) => {
        if (seen.has(t.stem)) return;
        seen.add(t.stem);
        const alts = new Map<string, number>([[t.stem, 1]]);
        for (const s of SYN.get(t.stem) ?? []) if (!alts.has(s)) alts.set(s, 0.6);
        if (o.typing && i === q.length - 1 && t.word.length >= 2)
          for (const v of vocab) if (v !== t.stem && v.startsWith(t.word) && !alts.has(v)) alts.set(v, 0.7);
        concepts.push({ word: t.word, alts: [...alts].map(([s, w]) => ({ s, w })) });
      });
      if (!concepts.length) return [];
      const hits: SearchHit[] = [];
      for (const x of idx) {
        let score = 0;
        let found = 0;
        const matched = new Map<string, number>(); // stem → weight it counted with
        for (const c of concepts) {
          let best = 0;
          let bestS: string | undefined;
          for (const a of c.alts) {
            const tf = x.tf.get(a.s);
            if (!tf) continue;
            const v = a.w * idf(a.s) * tf;
            if (v > best) {
              best = v;
              bestS = a.s;
            }
          }
          if (bestS) {
            found++;
            score += best;
            matched.set(bestS, Math.max(matched.get(bestS) ?? 0, best));
          }
        }
        if (!found) continue;
        const coverage = found / concepts.length;
        score *= 0.35 + 0.65 * coverage;
        if (x.digest.startable) score *= 1.1;
        // Typing a workflow's name or command finds it first.
        const whole = query.trim().toLowerCase().replace(/^\//, '');
        if (whole && (x.digest.name.toLowerCase() === whole || x.digest.command?.slice(1).toLowerCase() === whole || x.entry.workflow === whole)) score += 100;
        hits.push({ key: x.entry.key, entry: x.entry, digest: x.digest, score, coverage, reasons: reasonsOf(x.items, matched) });
      }
      hits.sort((a, b) => b.score - a.score || a.digest.name.localeCompare(b.digest.name));
      return hits.slice(0, o.limit ?? 20);
    },
  };
}

/** Rank `entries` for `query` (builds the index each time; use buildIndex for typing). */
export function searchWorkflows(query: string, entries: SearchEntry[], o: { limit?: number; typing?: boolean } = {}): SearchHit[] {
  return buildIndex(entries).search(query, o);
}

/** The places that matched, strongest first: each item scores the matched stems it holds. */
function reasonsOf(items: Item[], matched: Map<string, number>): Reason[] {
  const scored = items
    .map((it) => {
      const has = [...new Set(it.stems.filter((s) => matched.has(s)))];
      return { it, has, v: has.reduce((n, s) => n + must(matched.get(s), 'matched.get(s)'), 0) * WEIGHT[it.field] };
    })
    .filter((x) => x.has.length)
    .sort((a, b) => b.v - a.v || b.has.length - a.has.length);
  const out: Reason[] = [];
  const covered = new Set<string>();
  for (const x of scored) {
    // A place adds a reason only when it shows a word no stronger place showed.
    if (x.has.every((s) => covered.has(s)) && out.length) continue;
    x.has.forEach((s) => covered.add(s));
    const stems = new Set(x.has);
    const snippet = x.it.quote ? windowOf(x.it.text, stems) : undefined;
    const marks = [...new Set([...tokens(x.it.label), ...(snippet ? tokens(snippet) : [])].filter((t) => stems.has(t.stem)).map((t) => t.word))];
    out.push({ field: x.it.field, label: x.it.label, ...(snippet ? { snippet } : {}), marks });
    if (out.length === 3) break;
  }
  return out;
}

/** About `size` characters of `text` around its first matching word, cut at word edges. */
export function windowOf(text: string, stems: Set<string>, size = 110): string {
  const flat = text.replace(/\s+/g, ' ').replace(/[#*`_>]/g, '').trim();
  if (flat.length <= size) return flat;
  const re = /[A-Za-z0-9]+/g;
  let at = 0;
  for (let m = re.exec(flat); m; m = re.exec(flat)) {
    if (tokens(m[0]).some((t) => stems.has(t.stem))) {
      at = m.index;
      break;
    }
  }
  let start = Math.max(0, at - Math.floor(size / 3));
  if (start > 0) start = flat.indexOf(' ', start) + 1 || start;
  let end = Math.min(flat.length, start + size);
  if (end < flat.length) end = flat.lastIndexOf(' ', end) > start ? flat.lastIndexOf(' ', end) : end;
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

/* ───────── the agent's rerank ───────── */

/** The candidates in a few lines each, for an agent (or an MCP client) to read. */
export function digestText(d: Digest): string {
  const where = d.project ? ` (project ${d.project.name})` : '';
  const how = d.command ? `Started with ${d.command}` : 'Runs only as a block inside another workflow';
  const lines = [
    `[${d.key}] ${d.name}${where}`,
    d.description ? `  ${d.description.replace(/\s+/g, ' ').slice(0, 300)}` : '',
    `  ${how}${d.inputs.length ? `; asks for ${d.inputs.map((i) => i.hint ?? i.port).join(', ')}` : ''}.`,
    d.steps.length ? `  Steps: ${d.steps.join(' → ')}.` : '',
    d.traits.length ? `  Shape: ${d.traits.join('; ')}.` : '',
    d.delivers ? `  Delivers: ${d.delivers.replace(/\s+/g, ' ').slice(0, 160)}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

export const RERANK_MAX = 30;

/** The whole prompt: the use case and the candidates; the answer is JSON. */
export function rerankPrompt(query: string, candidates: Digest[]): string {
  return [
    'Pick the workflows that best fit a use case. Use ONLY the workflows listed below, by their key in brackets. Do not use any tools.',
    'Answer with JSON only, no prose around it:',
    '{"picks":[{"key":"<key>","why":"<one short sentence in plain words: what in this workflow fits the use case>"}],"none":"<only when nothing fits well: one sentence saying what is missing>"}',
    'At most 3 picks, best first. Leave out workflows that do not fit. Prefer workflows people can start over ones that only run inside another.',
    '',
    `Use case: ${query.trim()}`,
    '',
    'Workflows:',
    ...candidates.slice(0, RERANK_MAX).map(digestText),
  ].join('\n');
}

export interface RerankResult {
  picks: Array<{ key: string; why: string }>;
  none?: string;
}

/** The agent's answer, keeping only picks that name a candidate (never an invented workflow). */
export function parseRerank(text: string, keys: string[]): RerankResult {
  const at = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (at < 0 || end <= at) throw new Error('The agent did not answer with a pick.');
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(at, end + 1));
  } catch {
    throw new Error('The agent did not answer with a pick.');
  }
  const r = raw as { picks?: unknown; none?: unknown };
  const ok = new Set(keys);
  const seen = new Set<string>();
  const picks = (Array.isArray(r.picks) ? r.picks : [])
    .map((p) => p as { key?: unknown; why?: unknown })
    .filter((p) => typeof p.key === 'string' && ok.has(p.key) && !seen.has(p.key) && (seen.add(p.key), true))
    .slice(0, 3)
    .map((p) => ({ key: p.key as string, why: typeof p.why === 'string' ? p.why.trim().slice(0, 240) : '' }));
  const none = typeof r.none === 'string' && r.none.trim() ? r.none.trim().slice(0, 240) : undefined;
  return { picks, ...(none ? { none } : {}) };
}

/** Every workflow of a file as entries (keys `<prefix><workflow id>`). */
export function entriesOf(doc: WorkflowFile, o: { prefix?: string; project?: { id: string; name: string } } = {}): SearchEntry[] {
  return doc.workflows.map((w) => ({ key: `${o.prefix ?? ''}${w.id}`, doc, workflow: w.id, ...(o.project ? { project: o.project } : {}) }));
}
