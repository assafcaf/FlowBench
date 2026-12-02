/**
 * Review: a look back at what a run did (docs/runs-review.md). Pure. It reads only what every run
 * leaves, whatever its workflow or harness: log.md (fb.sh's own lines), the run's view (steps,
 * agents, requests, tokens), its transcript and the manifest it was compiled into. Three parts:
 *
 * - checks: the run held to its pinned definition (order, agents, loops, gates, outputs).
 *   A check that fails is the platform's to fix, never the workflow's;
 * - steps: each step as it actually ran (times started, working time, waits, tokens);
 * - notes: what is worth a look, each with its evidence. Observations, never a verdict: the
 *   workflow is the person's, and the platform runs it as written (assaf, 2026-12-02).
 *
 * Patterns: GitHub Actions' job summary and "Explain error" (the evidence first, then words),
 * LangSmith Insights (named kinds of problem over traces), Temporal's event history (what ran,
 * in order, as recorded).
 */
import type { Manifest, ManifestStep, ManifestWorkflow } from '@flowbench/schema';
import { stepOf } from './derive.js';
import type { LogInfo } from './fb.js';
import type { NeedsItem, ReviewCheck, ReviewNote, ReviewRef, ReviewStep, RunReview, RunView, TranscriptLine } from './types.js';

export interface ReviewInput {
  rid: string;
  manifest: Manifest;
  view: RunView;
  log: LogInfo;
  /** The whole transcript, every voice. */
  lines: TranscriptLine[];
  /** The model picked for the run, which every agent session asks its harness for (none: each agent's own). */
  model?: string;
  /** A loop's last feedback (`loops/<loop>.feedback`), by loop key. */
  feedback?: Record<string, string>;
  now: string;
}

/** Steps that end a step: a finish of any kind (a gate's decision, a halt). */
const ENDS = /^(?:STEP (\S+) (done|failed|rejected|blocked|skip)|GATE (\S+) (\S+)|HALTED (\S+))(?::|$| )/;
const STARTS = /^(?:STEP (\S+) start|WAIT (\S+) gate)(?::|$| )/;
/** Waking kinds: a step waits on the steps these come from (a loop goes back, it does not wake forward). */
const WAKES = new Set(['handoff', 'dispatch', 'message', 'after']);
/** One second of slack: log.md keeps time to the second. */
const SLACK = 1000;

const ms = (iso: string): number => Date.parse(iso);
/** Tokens as the run page counts them: in (with cache writes) and out; reads from the cache are most of a count and little of its cost. */
const spent = (t: { input: number; output: number; cacheWrite?: number } | undefined): number => (t ? t.input + (t.cacheWrite ?? 0) + t.output : 0);
const oneLine = (t: string): string => t.replace(/\s+/g, ' ').trim();
const cut = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
const wfOf = (m: Manifest, id: string): ManifestWorkflow | undefined => m.workflows.find((w) => w.id === id);
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const times = (n: number): string => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

/** The key of step `id` in the same workflow (and copy) as `key`. */
function sibling(m: Manifest, key: string, id: string): string {
  const s = stepOf(m, key);
  const wf = key.split('.')[0]!;
  return s.copy !== undefined ? `${wf}.${s.copy}.${id}` : `${wf}.${id}`;
}

/** The step a key names without its item (`main.build.2` → `main.build`). */
function stepKey(m: Manifest, key: string): string {
  const s = stepOf(m, key);
  return s.item !== undefined ? key.slice(0, key.lastIndexOf('.')) : key;
}

/** The step a lane works for, at the level of the run's own steps: a copy's or an item's work counts for the block that ran it. */
function rootStepOf(m: Manifest, rootWf: string, key: string): string | undefined {
  const parts = key.split('.');
  if (parts[0] === rootWf) return `${rootWf}.${parts[1]}`;
  // a nested workflow: the root step that runs it (directly, or as copies)
  const owner = (wfId: string, seen = new Set<string>()): string | undefined => {
    if (seen.has(wfId)) return undefined;
    seen.add(wfId);
    for (const w of m.workflows) {
      const s = w.steps.find((x) => x.kind === 'workflow' && x.workflow === wfId);
      if (!s) continue;
      if (w.id === rootWf) return `${rootWf}.${s.id}`;
      const up = owner(w.id, seen);
      if (up) return up;
    }
    return undefined;
  };
  return owner(parts[0]!);
}

interface Ev {
  at: string;
  t: number;
  text: string;
}

export function reviewRun(i: ReviewInput): RunReview {
  const { manifest: m, view: v, log } = i;
  const ev: Ev[] = log.events.map((e) => ({ ...e, t: ms(e.at) }));
  const recorded = ev.some((e) => STARTS.test(e.text));
  const end = v.endedAt ?? i.now;
  const total = v.startedAt ? Math.max(0, ms(end) - ms(v.startedAt)) : undefined;
  const items = v.items;
  const waited = (it: NeedsItem): number => Math.max(0, ms(it.answered?.at ?? (it.expired ? it.since : end)) - ms(it.since));
  const waitedMs = items.filter((it) => it.kind !== 'permission' || it.answered).reduce((a, it) => a + waited(it), 0);

  const checks = recorded ? checksOf(i, ev) : [];
  const steps = stepsOf(i, ev, waited);
  const notes = notesOf(i, ev, steps, waited, waitedMs, total);
  // each place named is opened at the run's own step it is part of
  for (const ref of [...checks.flatMap((c) => c.issues ?? []), ...notes.flatMap((n) => n.refs)]) {
    const key = ref.key ?? (ref.lane ? v.lanes.find((l) => l.id === ref.lane)?.key : undefined);
    const top = key ? rootStepOf(m, v.workflowId, key) : undefined;
    if (top) ref.top = top;
  }
  return {
    rid: i.rid,
    at: i.now,
    state: v.state,
    workflow: v.workflow,
    ...(v.version !== undefined ? { version: v.version } : {}),
    ...(total !== undefined ? { ms: total } : {}),
    waitedMs,
    ...(v.tokens ? { tokens: spent(v.tokens) } : {}),
    recorded,
    checks,
    steps,
    notes,
  };
}

/* ───────────────────────── Ran as defined ───────────────────────── */

function checksOf(i: ReviewInput, ev: Ev[]): ReviewCheck[] {
  const { manifest: m, view: v } = i;
  const out: ReviewCheck[] = [];
  const name = (key: string) => stepOf(m, key).name;

  // Order: each start came after at least one of the steps it waits on had finished.
  const ended = new Map<string, number>(); // key → first finish
  const order: ReviewRef[] = [];
  let starts = 0;
  for (const e of ev) {
    const st = e.text.match(STARTS);
    if (st) {
      const key = st[1] ?? st[2]!;
      const s = stepOf(m, key);
      const wf = s.wf;
      if (!wf) continue;
      const preds = wf.connections
        .filter((c) => c.to.step === s.id && WAKES.has(c.kind) && c.from.step !== s.id && !wf.loops.some((l) => l.connection === c.id))
        .map((c) => wf.steps.find((x) => x.id === c.from.step))
        .filter((x): x is ManifestStep => !!x);
      if (!preds.length) continue;
      starts++;
      // a trigger fires when its workflow starts: nothing records it
      if (preds.some((p) => p.kind === 'trigger')) continue;
      const ok = preds.some((p) => {
        const t = ended.get(sibling(m, stepKey(m, key), p.id));
        return t !== undefined && t <= e.t + SLACK;
      });
      if (!ok) order.push({ text: `${name(key)} started before ${preds.map((p) => p.name).join(' or ')} had finished`, key, at: e.at });
      continue;
    }
    const en = e.text.match(ENDS);
    if (en) {
      const key = en[1] ?? en[3] ?? en[5]!;
      // a halted step has not finished; a step whose items all end finishes on its own line
      if (en[5] || en[2] === 'blocked' || en[2] === 'failed') continue;
      if (!ended.has(key)) ended.set(key, e.t);
    }
  }
  out.push({ id: 'order', ok: !order.length, text: 'Every step started after the steps it waits on', checked: starts, ...(order.length ? { issues: order } : {}) });

  // Agents: the agent that worked at each agent step is the one the definition names there.
  const agentLanes = v.lanes.filter((l) => l.kind === 'agent');
  const wrongAgent: ReviewRef[] = [];
  let agents = 0;
  for (const l of agentLanes) {
    const s = stepOf(m, l.key);
    const def = s.wf?.steps.find((x) => x.id === s.id);
    if (!def || def.kind !== 'agent' || !def.agent) continue; // a subagent an agent started itself: its own choice
    agents++;
    if (l.who !== def.agent) wrongAgent.push({ text: `${l.who} worked at ${s.name}; the workflow names ${def.agent}`, key: l.key, lane: l.id });
  }
  out.push({ id: 'agents', ok: !wrongAgent.length, text: 'Each agent step was worked by the agent it names', checked: agents, ...(wrongAgent.length ? { issues: wrongAgent } : {}) });

  // Loops: no loop went round more often than its definition allows.
  const loops = new Map<string, { k: number; max: number; at: string }>();
  const overLoop: ReviewRef[] = [];
  for (const e of ev) {
    const a = e.text.match(/^ATTEMPT (\S+) (\d+)\/(\d+)/);
    if (a) {
      const [, key, k, max] = a;
      const l = loopOf(m, key!);
      const allowed = l?.maxAttempts ?? Number(max);
      loops.set(key!, { k: Number(k), max: allowed, at: e.at });
      if (Number(k) > allowed) overLoop.push({ text: `${loopWords(m, key!)}: try ${k}, the workflow allows ${allowed}`, at: e.at, ...(l ? { key: `${key!.split('.').slice(0, -1).join('.')}.${l.to}` } : {}) });
    }
    const r = e.text.match(/^RESET (\S+)/);
    if (r) loops.delete(r[1]!);
  }
  const attempts = ev.filter((e) => /^ATTEMPT /.test(e.text)).length;
  out.push({ id: 'loops', ok: !overLoop.length, text: 'No loop went round more often than it allows', checked: attempts, ...(overLoop.length ? { issues: overLoop } : {}) });

  // Gates: every decision is one the gate offers, and a person gave it.
  const badGate: ReviewRef[] = [];
  let gates = 0;
  for (const e of ev) {
    const g = e.text.match(/^GATE (\S+) ([^\s:]+)/);
    if (!g) continue;
    gates++;
    const [, key, decision] = g;
    const s = stepOf(m, key!);
    const def = s.wf?.gates.find((x) => x.step === s.id);
    if (def && !def.decisions.some((d) => d.decision === decision)) badGate.push({ text: `${s.name} was decided "${decision}", which it does not offer`, key: key!, at: e.at });
    const by = v.items.find((it) => it.kind === 'gate' && it.key === key && it.answered && Math.abs(ms(it.answered.at) - e.t) <= 5 * 60_000);
    const anyPerson = v.items.some((it) => it.kind === 'gate' && it.key === key && it.answered);
    if (!by && !anyPerson) badGate.push({ text: `${s.name} was decided "${decision}" with no answer from a person on record`, key: key!, at: e.at });
  }
  out.push({ id: 'gates', ok: !badGate.length, text: 'Every gate was decided by a person, with an answer it offers', checked: gates, ...(badGate.length ? { issues: badGate } : {}) });

  // Outputs: a step recorded done wrote what it promises.
  const missing: ReviewRef[] = [];
  let outs = 0;
  for (const r of v.steps) {
    if (r.status !== 'done' || !r.outputs?.length || r.kind === 'trigger') continue;
    outs++;
    const made = new Set(r.made ?? []);
    const not = r.outputs.filter((p) => !made.has(p) && !p.includes('*'));
    if (not.length && r.made !== undefined) missing.push({ text: `${r.name} is done without ${not.join(', ')}`, key: r.key, path: not[0]! });
  }
  out.push({ id: 'outputs', ok: !missing.length, text: 'Every finished step wrote the files it promises', checked: outs, ...(missing.length ? { issues: missing } : {}) });
  return out;
}

function loopOf(m: Manifest, key: string) {
  const parts = key.split('.');
  return wfOf(m, parts[0]!)?.loops.find((l) => l.connection === parts[parts.length - 1]);
}

/** "Review sent Implement back" for a loop key. */
function loopWords(m: Manifest, key: string): string {
  const l = loopOf(m, key);
  const wf = wfOf(m, key.split('.')[0]!);
  if (!l || !wf) return `Loop ${key}`;
  const n = (id: string) => wf.steps.find((s) => s.id === id)?.name ?? id;
  return `${n(l.from)} sent ${n(l.to)} back`;
}

/* ───────────────────────── What happened ───────────────────────── */

function stepsOf(i: ReviewInput, ev: Ev[], waited: (it: NeedsItem) => number): ReviewStep[] {
  const { manifest: m, view: v } = i;
  const root = v.workflowId;
  const tokens = new Map<string, number>();
  const agents = new Map<string, number>();
  for (const l of v.lanes) {
    const k = rootStepOf(m, root, l.key);
    if (!k) continue;
    if (l.kind === 'agent') agents.set(k, (agents.get(k) ?? 0) + 1);
    if (l.tokens) tokens.set(k, (tokens.get(k) ?? 0) + spent(l.tokens));
  }
  const out: ReviewStep[] = [];
  for (const r of v.steps) {
    if (r.depth !== 0) continue;
    const esc = r.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const start = new RegExp(`^(?:STEP ${esc} start|WAIT ${esc} gate)(?::|$| )`);
    const stop = new RegExp(`^(?:STEP ${esc} (?:done|failed|rejected|blocked|skip)|GATE ${esc} \\S+|HALTED ${esc})(?::|$| )`);
    let runs = 0;
    let work = 0;
    let from: number | undefined;
    let halts = 0;
    for (const e of ev) {
      if (start.test(e.text)) {
        // a gate logs its start and its wait: one start until it ends
        if (from === undefined) runs++;
        from ??= e.t;
      } else if (stop.test(e.text)) {
        if (e.text.startsWith('HALTED')) halts++;
        if (from !== undefined) work += Math.max(0, e.t - from);
        from = undefined;
      }
    }
    if (from !== undefined && (v.state === 'running' || v.state === 'needs-you')) work += Math.max(0, ms(i.now) - from);
    // the steps inside a nested workflow (or its copies) count for the block that runs it
    const mine = (key: string | undefined) => !!key && rootStepOf(m, root, key) === r.key;
    const asks = v.items.filter((it) => it.kind !== 'permission' && (mine(it.key) || (it.lane && mine(v.lanes.find((l) => l.id === it.lane)?.key))));
    const inner = ev.filter((e) => /^HALTED /.test(e.text) && mine(e.text.split(/[ :]/)[1]) && !e.text.startsWith(`HALTED ${r.key}`)).length;
    const tk = tokens.get(r.key);
    const w = asks.reduce((a, it) => a + waited(it), 0);
    out.push({
      key: r.key,
      name: r.name,
      kind: r.kind,
      depth: r.depth,
      ...(r.status ? { status: r.status } : {}),
      runs: runs || (r.status && r.kind === 'trigger' ? 1 : 0),
      ...(work ? { ms: work } : {}),
      ...(w ? { waitedMs: w } : {}),
      ...(tk ? { tokens: tk } : {}),
      agents: agents.get(r.key) ?? 0,
      halts: halts + inner,
      asked: asks.length,
    });
  }
  return out;
}

/* ───────────────────────── Worth a look ───────────────────────── */

const CONFLICT = /conflicts with work merged since it began(?: in (.+?))?\. Retry/;

function notesOf(i: ReviewInput, ev: Ev[], steps: ReviewStep[], waited: (it: NeedsItem) => number, waitedMs: number, total: number | undefined): ReviewNote[] {
  const { manifest: m, view: v } = i;
  const notes: ReviewNote[] = [];
  const covered = new Set<string>(); // halt lines another note already explains

  // Loops that went round: how often, and what the last feedback said.
  const loops = new Map<string, { k: number; max: number; at: string; exhausted?: string }>();
  for (const e of ev) {
    const a = e.text.match(/^ATTEMPT (\S+) (\d+)\/(\d+)/);
    if (a) loops.set(a[1]!, { ...(loops.get(a[1]!) ?? {}), k: Math.max(Number(a[2]), loops.get(a[1]!)?.k ?? 0), max: Number(a[3]), at: e.at });
    const x = e.text.match(/^EXHAUSTED (\S+) (\d+)\/(\d+)/);
    if (x) loops.set(x[1]!, { k: Number(x[3]), max: Number(x[3]), at: e.at, exhausted: e.at });
  }
  for (const [key, l] of loops) {
    if (l.k < 2 && !l.exhausted) continue;
    const def = loopOf(m, key);
    const wfKey = key.split('.').slice(0, -1).join('.');
    const target = def ? `${wfKey}.${def.to}` : undefined;
    const refs: ReviewRef[] = [];
    const fb = i.feedback?.[key];
    if (fb?.trim()) refs.push({ text: `Last feedback: ${cut(oneLine(fb), 240)}`, ...(target ? { key: target } : {}) });
    const tk = target ? v.lanes.filter((x) => x.key === target || x.key.startsWith(`${target}.`)).reduce((a, x) => a + spent(x.tokens), 0) : 0;
    if (tk) refs.push({ text: `${target ? stepOf(m, target).name : 'Its steps'} used ${tokWord(tk)} tokens over these tries`, ...(target ? { key: target } : {}) });
    const halt = ev.find((e) => /^HALTED /.test(e.text) && /no tries left/.test(e.text) && e.t >= ms(l.at) - SLACK);
    if (halt) covered.add(halt.text);
    notes.push({
      id: `loop:${key}`,
      kind: 'loop',
      title: l.exhausted || halt ? `${loopWords(m, key)} ${times(l.max)}; no tries were left` : `${loopWords(m, key)} ${times(l.k)} (it allows ${l.max})`,
      refs,
    });
  }

  // Merge conflicts: parallel work that changed the same files.
  const files = new Set<string>();
  const halts: ReviewRef[] = [];
  for (const e of ev) {
    const h = e.text.match(/^HALTED (\S+): (.*)$/);
    const c = h?.[2]!.match(CONFLICT);
    if (!h || !c) continue;
    covered.add(e.text);
    const these = (c[1] ?? '').split(/,\s*| and \d+ more/).map((x) => x.trim()).filter(Boolean);
    for (const f of these) files.add(f);
    const who = h[2]!.split(' conflicts ')[0]!;
    halts.push({ text: these.length ? `${who}: ${these.join(', ')}` : who, key: h[1]!, at: e.at });
  }
  if (halts.length) {
    const list = [...files];
    notes.push({
      id: 'conflict',
      kind: 'conflict',
      title: `Work done side by side changed the same ${list.length === 1 ? 'file' : 'files'}${list.length ? ` (${cut(list.slice(0, 3).join(', '), 120)}${list.length > 3 ? ` and ${list.length - 3} more` : ''})` : ''}: ${plural(halts.length, 'merge conflict')}`,
      refs: halts.slice(0, 8),
    });
  }

  // The same question again: a person answered and the same thing came back.
  const asked = new Map<string, NeedsItem[]>();
  for (const it of v.items) {
    if (it.kind !== 'question') continue;
    const k = `${it.step ?? ''}|${oneLine(it.question).toLowerCase().slice(0, 160)}`;
    asked.set(k, [...(asked.get(k) ?? []), it]);
  }
  for (const [k, list] of asked) {
    if (list.length < 2) continue;
    const it = list[0]!;
    notes.push({
      id: `repeat:${k}`,
      kind: 'repeat',
      title: `${it.asks ?? 'An agent'} asked the same thing ${times(list.length)}${it.step ? ` at ${it.step}` : ''}`,
      refs: [{ text: cut(oneLine(it.question), 240), ...(it.key ? { key: it.key } : {}), ...(it.lane ? { lane: it.lane } : {}), at: it.since }],
    });
  }
  for (const e of ev) if (/^HALTED \S+: .*asked the same thing/.test(e.text) && asked.size) covered.add(e.text);

  // Tool calls that failed the same way, again and again.
  const fails = new Map<string, { n: number; who: string; lane?: string; error: string; at: string }>();
  for (const l of i.lines) {
    if (l.kind !== 'tool' || l.ok !== false) continue;
    const err = oneLine((l.error ?? l.text).split(/\r?\n/).find((x) => x.trim()) ?? '');
    if (!err) continue;
    const shape = err.toLowerCase().replace(/\d+/g, '#').slice(0, 120);
    const k = `${l.lane ?? ''}|${shape}`;
    const f = fails.get(k);
    if (f) f.n++;
    else fails.set(k, { n: 1, who: l.by ?? 'The orchestrator', ...(l.lane ? { lane: l.lane } : {}), error: err, at: l.at });
  }
  for (const [k, f] of [...fails].sort((a, b) => b[1].n - a[1].n)) {
    if (f.n < 3) continue;
    notes.push({ id: `tools:${k}`, kind: 'tool-errors', title: `${f.who}: ${f.n} tool calls failed the same way`, refs: [{ text: cut(f.error, 240), ...(f.lane ? { lane: f.lane } : {}), at: f.at }] });
    if (notes.filter((n) => n.kind === 'tool-errors').length >= 3) break;
  }

  // Tokens: one step that used most of them.
  const withTk = steps.filter((s) => s.tokens);
  const sum = withTk.reduce((a, s) => a + s.tokens!, 0);
  if (withTk.length >= 2 && sum) {
    const top = [...withTk].sort((a, b) => b.tokens! - a.tokens!)[0]!;
    const share = top.tokens! / sum;
    if (share >= 0.5) notes.push({ id: 'tokens', kind: 'tokens', title: `${top.name} used ${Math.round(share * 100)}% of the run's tokens (${tokWord(top.tokens!)})`, refs: [{ text: `${plural(top.agents, 'agent session')}, started ${times(top.runs)}`, key: top.key }] });
  }

  // A model picked for the run, other than the one an agent's definition names: the person's pick, worth knowing.
  if (i.model) {
    const differ = new Map<string, { want: string; refs: ReviewRef[] }>();
    for (const l of v.lanes) {
      if (l.kind !== 'agent') continue;
      const s = stepOf(m, l.key);
      const def = s.wf?.steps.find((x) => x.id === s.id);
      const want = def?.agent === l.who ? m.agents.find((a) => a.name === l.who)?.model : undefined;
      if (!want || want === 'inherit' || i.model === want || i.model.toLowerCase().includes(String(want).toLowerCase())) continue;
      const d = differ.get(l.who) ?? { want: String(want), refs: [] };
      if (!d.refs.length) d.refs.push({ text: `${l.who} at ${s.name}`, key: l.key, lane: l.id });
      differ.set(l.who, d);
    }
    if (differ.size)
      notes.push({
        id: 'model',
        kind: 'model',
        title: `Agents ran on ${i.model}, the model picked for this run; ${[...differ].map(([who, d]) => `${who}’s definition says ${d.want}`).join(', ')}`,
        refs: [...differ.values()].flatMap((d) => d.refs).slice(0, 4),
      });
  }

  // Waiting on a person: a large share of the run.
  if (total && waitedMs >= 5 * 60_000 && waitedMs / total >= 0.25) {
    const longest = [...v.items].filter((it) => it.kind !== 'permission').sort((a, b) => waited(b) - waited(a))[0];
    notes.push({
      id: 'waits',
      kind: 'waits',
      title: `The run waited on a person for ${durWord(waitedMs)}, ${Math.round((waitedMs / total) * 100)}% of its time`,
      refs: longest ? [{ text: `Longest: ${longest.step ?? 'a request'}, ${durWord(waited(longest))}`, ...(longest.key ? { key: longest.key } : {}), at: longest.since }] : [],
    });
  }

  // Every other halt, in its own words.
  for (const e of ev) {
    const h = e.text.match(/^HALTED (\S+)(?:: (.*))?$/);
    if (!h || covered.has(e.text)) continue;
    notes.push({ id: `halt:${h[1]}:${e.at}`, kind: 'halt', title: `${stepOf(m, h[1]!).name} halted`, refs: [{ text: cut(h[2] ?? 'No reason was given.', 300), key: h[1]!, at: e.at }] });
  }

  // How it ended, when it did not finish.
  if (v.state === 'abandoned' || v.state === 'stopped' || v.state === 'failed') {
    const at = v.steps.find((s) => s.status === 'start' || s.status === 'blocked' || s.status === 'failed');
    notes.push({
      id: 'ended',
      kind: 'ended',
      title: v.state === 'abandoned' ? 'The run was abandoned' : v.state === 'stopped' ? 'The run was stopped' : 'The run failed',
      refs: [{ text: at ? `At ${at.name}${v.note ? `: ${v.note}` : ''}` : v.note || 'No reason was given.', ...(at ? { key: at.key } : {}) }],
    });
  }
  return notes;
}

export const tokWord = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

export function durWord(n: number): string {
  const s = Math.round(n / 1000);
  if (s < 60) return `${s} s`;
  const mi = Math.floor(s / 60);
  if (mi < 60) return `${mi} min`;
  const h = Math.floor(mi / 60);
  return `${h} h${mi % 60 ? ` ${mi % 60} min` : ''}`;
}
