/**
 * An old run → its imported log (docs/cutover-spec.md §6, "Converting old runs"). Pure: the same
 * old run and plan give the same events. Everything it writes is something the old files say;
 * what they hold that it cannot carry is named in `lost` (CONV6), and nothing is filled in.
 */
import {
  IMPORT_CONTRACT,
  IMPORT_LIMITS,
  ImportedLines,
  RunImported,
  check,
  fail,
  ok,
  type ImportedEventBody,
  type ImportedItem,
  type ImportedLine,
  type ImportedStep,
  type Result,
  type RunPlanContract,
} from '@flowbench/contracts';
import { branchInLog, isStatus, keysInLog, parseLog, parseWait, readRecord, readTranscript, timingOf, type LogInfo, type OldRecord, type OldRun } from './old.js';

/** The run's plan, compiled from its `definition.json` by today's compiler, or why there is none. */
export type PlanOutcome = { compiled: true; plan: RunPlanContract } | { compiled: false; why: string };

/** The engine's id for an imported run (CONV4): `imported-` and the rid, each character outside letters, digits and "-" written `_xx`. One rid, one id; two rids never share one. */
export function importedRunId(rid: string): string {
  let out = 'imported-';
  for (const ch of rid) out += /[A-Za-z0-9-]/.test(ch) ? ch : `_${(ch.codePointAt(0) ?? 0).toString(16).padStart(2, '0')}`;
  return out;
}

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;
const isIso = (s: unknown): s is string => typeof s === 'string' && ISO.test(s);

class Notes {
  readonly lost: string[] = [];
  private cuts = 0;
  add(s: string): void {
    if (this.lost.length < IMPORT_LIMITS.lost) this.lost.push(s);
  }
  /** A text within the bound; a longer one is cut and counted. */
  cut(s: string): string {
    if (s.length <= IMPORT_LIMITS.textChars) return s;
    this.cuts++;
    return s.slice(0, IMPORT_LIMITS.textChars);
  }
  done(): string[] {
    if (this.cuts) this.add(`${String(this.cuts)} texts longer than ${String(IMPORT_LIMITS.textChars)} characters were cut to that length.`);
    return this.lost;
  }
}

/** What the plan says of a step key `<workflow>.<id>[.<n>]`. */
function placeOf(key: string, plan: PlanOutcome, root: string): { name: string; kind: string; depth: number; order: number } {
  const [wf = '', id = '', n] = key.split('.');
  const depth = (wf === root ? 0 : 1) + (n !== undefined ? 1 : 0);
  if (plan.compiled) {
    const w = plan.plan.workflows[wf];
    const s = w?.steps[id];
    if (w !== undefined && s !== undefined) {
      const ids = [...w.stages.flat(), ...Object.keys(w.steps)];
      const wi = Object.keys(plan.plan.workflows).indexOf(wf);
      const order = (wf === root ? 0 : 1 + wi) * 1e6 + ids.indexOf(id) * 1e3 + (n !== undefined ? Number(n) || 0 : 0);
      return n !== undefined ? { name: `${s.name} · ${n}`, kind: 'item', depth, order } : { name: s.name, kind: s.kind, depth, order };
    }
  }
  return { name: n !== undefined ? `${id} · ${n}` : id || key, kind: n !== undefined ? 'item' : 'step', depth, order: Number.MAX_SAFE_INTEGER };
}

/** The root workflow's id: the plan's entry for the record's command, else the plan's root, else the record's. */
function rootOf(rec: OldRecord | undefined, plan: PlanOutcome): string {
  if (plan.compiled) {
    const cmd = rec?.command.replace(/^\//, '');
    const entry = plan.plan.entries.find((e) => e.command === cmd);
    if (entry) return entry.workflow;
    const root = Object.values(plan.plan.workflows).find((w) => w.isRoot);
    if (root) return root.id;
  }
  return rec?.workflowId ?? '';
}

function stepsOf(run: OldRun, log: LogInfo, plan: PlanOutcome, root: string, notes: Notes): ImportedStep[] {
  const dir = run.dir;
  if (dir === undefined) return [];
  const keys: string[] = [];
  const add = (k: string): void => {
    if (!keys.includes(k)) keys.push(k);
  };
  // the plan's root steps first, so the page shows the whole workflow (CONV2: from the plan, not made up)
  if (plan.compiled) {
    const w = plan.plan.workflows[root];
    if (w) for (const id of [...w.stages.flat(), ...Object.keys(w.steps)]) add(`${root}.${id}`);
  }
  for (const k of [...Object.keys(dir.steps), ...Object.keys(dir.gates), ...Object.keys(dir.waits), ...keysInLog(log)]) add(k);
  const rows = keys.map((key) => {
    const p = placeOf(key, plan, root);
    const raw = dir.steps[key]?.trim();
    const t = timingOf(log, key);
    const g = dir.gates[key];
    if (raw !== undefined && !isStatus(raw)) notes.add(`The status of ${key} reads "${notes.cut(raw)}", which is not a status: it is shown as not started.`);
    const row: ImportedStep = {
      key,
      name: notes.cut(p.name).slice(0, 512),
      kind: p.kind,
      depth: p.depth,
      ...(raw !== undefined && isStatus(raw) ? { status: raw } : {}),
      ...(t.startedAt !== undefined ? { startedAt: t.startedAt } : {}),
      ...(t.endedAt !== undefined ? { endedAt: t.endedAt } : {}),
      ...(g !== undefined && g.decision.trim() !== '' ? { gate: { decision: g.decision.trim().slice(0, 512), ...(g.comment !== undefined && g.comment.trim() !== '' ? { comment: notes.cut(g.comment.trim()) } : {}) } } : {}),
    };
    return { row, order: p.order };
  });
  // the plan's order where it names the step, else the order the old files first named it
  return rows
    .map((r, i) => ({ ...r, i }))
    .sort((a, b) => a.order - b.order || a.i - b.i)
    .map((r) => r.row);
}

const KINDS = new Set(['gate', 'halt', 'question', 'permission']);

/** The record's items, each proven field by field; one that is not an item is counted (CONV6). */
function recordItems(rec: OldRecord, notes: Notes): ImportedItem[] {
  const out: ImportedItem[] = [];
  let bad = 0;
  for (const x of rec.items) {
    const v = x as Record<string, unknown>;
    if (typeof v !== 'object' || typeof v['id'] !== 'string' || v['id'] === '' || !KINDS.has(String(v['kind'])) || typeof v['question'] !== 'string' || !isIso(v['since'])) {
      bad++;
      continue;
    }
    const answers = Array.isArray(v['answers'])
      ? (v['answers'] as Array<Record<string, unknown>>)
          .filter((a) => typeof a['id'] === 'string' && a['id'] !== '')
          .map((a) => ({ id: String(a['id']).slice(0, 512), label: (typeof a['label'] === 'string' && a['label'] !== '' ? a['label'] : String(a['id'])).slice(0, 512) }))
          .slice(0, 100)
      : [];
    const an = v['answered'] as Record<string, unknown> | undefined;
    const answered =
      an !== undefined && typeof an['answer'] === 'string' && an['answer'] !== '' && isIso(an['at'])
        ? {
            answer: an['answer'].slice(0, 512),
            label: (typeof an['label'] === 'string' && an['label'] !== '' ? an['label'] : an['answer']).slice(0, 512),
            ...(typeof an['comment'] === 'string' && an['comment'] !== '' ? { comment: notes.cut(an['comment']) } : {}),
            at: an['at'],
            by: an['by'] === 'you' ? ('you' as const) : ('elsewhere' as const),
          }
        : undefined;
    out.push({
      id: v['id'].slice(0, 512),
      kind: v['kind'] as ImportedItem['kind'],
      ...(typeof v['key'] === 'string' && v['key'] !== '' ? { key: v['key'].slice(0, 512) } : {}),
      ...(typeof v['step'] === 'string' && v['step'] !== '' ? { step: v['step'].slice(0, 512) } : {}),
      question: notes.cut(v['question']),
      answers,
      since: v['since'],
      ...(answered ? { answered } : {}),
    });
  }
  if (bad) notes.add(`${String(bad)} of the record's questions could not be read and are left out.`);
  return out;
}

/** A run folder alone: its open waits and the gates it decided (who decided is not kept: `elsewhere`). */
function folderItems(run: OldRun, log: LogInfo, steps: ImportedStep[], startedAt: string, notes: Notes): ImportedItem[] {
  const out: ImportedItem[] = [];
  const nameOf = (key: string): string => steps.find((s) => s.key === key)?.name ?? key;
  const dir = run.dir;
  if (dir === undefined) return out;
  for (const [key, text] of Object.entries(dir.waits)) {
    const w = parseWait(key, text);
    if (w === null) continue;
    const since = isIso(w.since) ? w.since : startedAt;
    out.push({ id: `${run.rid}:${w.kind}:${key}:${since}`, kind: w.kind, key, step: nameOf(key), question: notes.cut(w.question), answers: w.answers.slice(0, 100).map((a) => ({ id: a.slice(0, 512), label: a.slice(0, 512) })), since });
  }
  for (const [key, g] of Object.entries(dir.gates)) {
    const decision = g.decision.trim();
    if (decision === '') continue;
    const line = [...log.events].reverse().find((e) => e.text.startsWith(`GATE ${key} `));
    const at = line?.at ?? startedAt;
    const comment = g.comment?.trim();
    out.push({
      id: `${run.rid}:gate:${key}:${at}`,
      kind: 'gate',
      key,
      step: nameOf(key),
      question: `${nameOf(key)}: decided`,
      answers: [{ id: decision.slice(0, 512), label: decision.slice(0, 512) }],
      since: at,
      answered: { answer: decision.slice(0, 512), label: decision.slice(0, 512), ...(comment ? { comment: notes.cut(comment) } : {}), at, by: 'elsewhere' },
    });
  }
  return out;
}

const LINE_KINDS = new Set(['text', 'thought', 'tool', 'notice', 'you', 'milestone']);

function linesOf(run: OldRun, log: LogInfo, notes: Notes): ImportedLine[] {
  const out: ImportedLine[] = [];
  if (run.transcript !== undefined && run.transcript.trim() !== '') {
    const t = readTranscript(run.transcript);
    let bad = t.bad;
    for (const l of t.lines) {
      if (!isIso(l['at']) || !LINE_KINDS.has(String(l['kind'])) || typeof l['text'] !== 'string') {
        bad++;
        continue;
      }
      const w = (k: string): Record<string, string> => (typeof l[k] === 'string' && l[k] !== '' ? { [k]: l[k].slice(0, 512) } : {});
      out.push({ at: l['at'], kind: l['kind'] as ImportedLine['kind'], text: notes.cut(l['text']), ...(typeof l['ok'] === 'boolean' ? { ok: l['ok'] } : {}), ...w('tool'), ...w('lane'), ...w('by') });
    }
    if (bad) notes.add(`${String(bad)} transcript lines could not be read and are left out.`);
    notes.add("Each line's details (the files a tool touched, its error, the agent's plan) are not carried: only what it said.");
  } else {
    // a run folder alone: log.md's own lines, as milestones
    for (const e of log.events) out.push({ at: e.at, kind: 'milestone', text: notes.cut(e.text) });
  }
  if (out.length > IMPORT_LIMITS.lines) {
    notes.add(`The oldest ${String(out.length - IMPORT_LIMITS.lines)} transcript lines are left out (an imported run keeps the newest ${String(IMPORT_LIMITS.lines)}).`);
    return out.slice(out.length - IMPORT_LIMITS.lines);
  }
  return out;
}

function tokensOf(v: unknown): RunImported['tokens'] {
  if (typeof v !== 'object' || v === null) return undefined;
  const t = v as Record<string, unknown>;
  const n = (k: string): number | undefined => (typeof t[k] === 'number' && Number.isFinite(t[k]) && t[k] >= 0 ? t[k] : undefined);
  const input = n('input');
  const output = n('output');
  const total = n('total');
  if (input === undefined || output === undefined || total === undefined) return undefined;
  const cr = n('cacheRead');
  const cw = n('cacheWrite');
  return { input, output, total, ...(cr !== undefined ? { cacheRead: cr } : {}), ...(cw !== undefined ? { cacheWrite: cw } : {}) };
}

/**
 * The imported log of one old run (CONV1–CONV6): `RunImported`, then its transcript in chunks.
 * Refused, saying why, when the files do not make a run: a record that is not one, or no time it
 * started.
 */
export function oldRunToEvents(run: OldRun, plan: PlanOutcome): Result<ImportedEventBody[]> {
  const notes = new Notes();
  let rec: OldRecord | undefined;
  if (run.record !== undefined) {
    const r = readRecord(run.record);
    if (typeof r === 'string') return fail('invalid', `${run.rid}: ${r}.`);
    rec = r;
  }
  const log = parseLog(run.dir?.log ?? '');
  const startedAt = rec?.startedAt ?? log.startedAt ?? log.events[0]?.at;
  if (startedAt === undefined || !isIso(startedAt)) return fail('invalid', `${run.rid}: neither a record nor log.md says when the run started.`);

  const root = rootOf(rec, plan);
  const steps = stepsOf(run, log, plan, root, notes);
  if (steps.length > IMPORT_LIMITS.steps) return fail('invalid', `${run.rid}: ${String(steps.length)} steps, more than an imported run holds (${String(IMPORT_LIMITS.steps)}).`);
  const items = rec !== undefined ? recordItems(rec, notes) : folderItems(run, log, steps, startedAt, notes);
  if (items.length > IMPORT_LIMITS.items) return fail('invalid', `${run.rid}: ${String(items.length)} questions, more than an imported run holds (${String(IMPORT_LIMITS.items)}).`);
  const lines = linesOf(run, log, notes);

  // how it ended: what its own files say, nothing more (CONV2)
  const abandonedWhy = run.dir?.abandoned?.trim() || log.abandoned?.reason;
  let end: RunImported['end'];
  let endedAt: string | undefined;
  let result: string | undefined;
  let note: string | undefined;
  if (run.dir?.abandoned !== undefined || log.abandoned !== undefined) {
    end = 'abandoned';
    endedAt = log.abandoned?.at ?? rec?.endedAt;
    note = abandonedWhy;
  } else if (log.finished !== undefined) {
    end = /failure|cancel/i.test(log.finished.result) ? 'failed' : 'done';
    endedAt = log.finished.at;
    result = log.finished.result;
  } else {
    end = 'unfinished';
    const halted = [...log.events].reverse().find((e) => e.text.startsWith('HALTED '));
    note = rec?.note ?? (halted ? halted.text.replace(/^HALTED \S+:? ?/, '') || halted.text : undefined);
  }
  if (endedAt !== undefined && !isIso(endedAt)) endedAt = undefined;

  if (!plan.compiled) notes.add(`The step list is what the old files name, not the whole workflow: its definition did not compile here (${plan.why}).`);
  if (run.dir === undefined) notes.add(`The run folder ${run.folder}/.work/runs/${run.runId}/ is gone: steps and their times are not known.`);
  if (rec?.lanes?.length) notes.add(`Who worked in each step (${String(rec.lanes.length)} agent or script lanes: their tools, tokens and plans) is not carried.`);
  if (run.dir !== undefined && Object.keys(run.dir.loops).length) notes.add(`Loop counts (${Object.keys(run.dir.loops).join(', ')}) are not shown as tries: the old files do not say each loop's limit.`);
  if (steps.some((s) => s.kind === 'item')) notes.add('Copies of a nested workflow run once per item are shown as step rows, not as copies.');
  if (run.dir?.files.length) notes.add(`${String(run.dir.files.length)} run files stay on disk in ${run.folder}/.work/runs/${run.runId}/; the imported run does not serve them.`);
  if (run.talks) notes.add(`${String(run.talks)} talks beside the run are not carried.`);
  if (run.repo === undefined) notes.add(`${run.folder} is not named in FLOWBENCH_ENGINE_REPOS: the run names no repository.`);

  const request = rec?.inputs !== undefined ? Object.values(rec.inputs).find((v) => v.trim() !== '') : undefined;
  const workflowName = plan.compiled ? (plan.plan.workflows[root]?.name ?? root) : (rec?.workflow ?? root);
  const branch = branchInLog(log);
  const tokens = tokensOf(rec?.tokens);
  const opt = <K extends string, V>(k: K, v: V | undefined): Partial<Record<K, V>> => (v === undefined ? {} : ({ [k]: v } as Record<K, V>));
  const body = {
    type: 'RunImported' as const,
    contract: IMPORT_CONTRACT,
    runId: importedRunId(run.rid),
    from: { kind: run.kind, rid: run.rid, runId: run.runId, folder: run.folder },
    ...opt('repo', run.repo),
    workflow: (workflowName || run.runId).slice(0, 512),
    workflowId: (root || run.runId).slice(0, 512),
    command: (rec?.command ?? '').slice(0, 512),
    ...opt('project', rec?.project),
    ...opt('version', rec?.version !== undefined && Number.isInteger(rec.version) && rec.version > 0 ? rec.version : undefined),
    ...opt('harnessHash', rec?.harnessHash?.slice(0, 512)),
    ...opt('title', rec?.title !== undefined ? notes.cut(rec.title) : undefined),
    ...opt('request', request !== undefined ? notes.cut(request) : undefined),
    ...opt('n', rec?.n !== undefined && Number.isInteger(rec.n) && rec.n > 0 ? rec.n : undefined),
    plan: plan.compiled ? { compiled: true as const, plan: plan.plan } : { compiled: false as const, why: notes.cut(plan.why) },
    startedAt,
    ...opt('endedAt', endedAt),
    end,
    ...opt('result', result !== undefined ? notes.cut(result) : undefined),
    ...opt('note', note !== undefined && note !== '' ? notes.cut(note) : undefined),
    ...opt('branch', branch?.slice(0, 512)),
    steps,
    items,
    ...opt('costUsd', rec?.costUsd !== undefined && rec.costUsd >= 0 ? rec.costUsd : undefined),
    ...opt('tokens', tokens),
    ...opt('restartOf', rec?.restartOf),
    ...opt('restartedAs', rec?.restartedAs),
    ...opt('continues', rec?.continues),
    ...opt('continuedAs', rec?.continuedAs),
    lines: lines.length,
    lost: notes.done(),
  };
  const first = check(RunImported, body);
  if (!first.ok) return fail('invalid', `${run.rid}: the imported run does not hold (${first.error.message}).`);
  const events: ImportedEventBody[] = [first.value];
  for (let i = 0; i < lines.length; i += IMPORT_LIMITS.chunk) {
    const chunk = check(ImportedLines, { type: 'ImportedLines', from: i, lines: lines.slice(i, i + IMPORT_LIMITS.chunk) });
    if (!chunk.ok) return fail('invalid', `${run.rid}: transcript lines from ${String(i)} do not hold (${chunk.error.message}).`);
    events.push(chunk.value);
  }
  return ok(events);
}
