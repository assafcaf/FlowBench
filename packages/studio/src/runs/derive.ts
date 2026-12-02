/**
 * Pure: a run's view from what fb.sh keeps on disk plus the server's own record. State is read,
 * never kept twice (design §3.5): nothing here writes, and the record never holds step status.
 */
import { posix } from 'node:path';
import type { Manifest, ManifestWorkflow } from '@flowbench/schema';
import { copyKey, wfTree } from './copies.js';
import { itemTitle } from './activity.js';
import { timingOf, type FbState, type LogInfo } from './fb.js';
import type { AnswerOption, NeedsItem, RunRecord, RunState, StepRow, StepStatus, WaitFile } from './types.js';

export const ORCHESTRATOR = 'the orchestrator';

const wfOf = (m: Manifest, id: string): ManifestWorkflow | undefined => m.workflows.find((w) => w.id === id);

/** The step a state key names: `<wf>.<id>` or `<wf>.<id>.<n>`. */
export function stepOf(m: Manifest, key: string): { wf?: ManifestWorkflow; id: string; name: string; item?: number; copy?: string } {
  const parts = key.split('.');
  const wf = wfOf(m, parts[0] ?? '');
  const find = (id: string | undefined) => (id === undefined ? undefined : wf?.steps.find((x) => x.id === id));
  // `<workflow>.<step>[.<item>]`, or a copy's `<workflow>.<copy>.<step>[.<item>]` (drive.ts `scoped`)
  let at = 1;
  let copy: string | undefined;
  if (!find(parts[1])) for (let i = 2; i < parts.length; i++) if (find(parts[i])) {
    copy = parts.slice(1, i).join('.');
    at = i;
    break;
  }
  const id = parts[at] ?? '';
  const s = find(id);
  const n = parts[at + 1];
  const item = n !== undefined && /^\d+$/.test(n) ? Number(n) : undefined;
  const name = s ? `${s.name}${copy !== undefined ? ` (copy ${copy})` : ''}${item !== undefined ? ` · ${item}` : ''}` : key;
  return { ...(wf ? { wf } : {}), id, name, ...(item !== undefined ? { item } : {}), ...(copy !== undefined ? { copy } : {}) };
}

/** One row per step in stage order, nested workflows and dispatched items indented under theirs.
 *  `copy`: the rows of one copy of a dispatched workflow, whose files are in its own folder
 *  (`{copy}` in a path); without it, a path of no single copy (`{copy}`, `copies/*`) is left out. */
export function stepRows(m: Manifest, workflowId: string, fb: FbState, log: LogInfo, targets: Record<string, string> = {}, runId?: string, copy?: string): StepRow[] {
  const out: StepRow[] = [];
  const loopTarget = (loop: string): string | undefined => {
    if (targets[loop]) return targets[loop];
    const [wfId = '', conn] = loop.split('.');
    const l = wfOf(m, wfId)?.loops.find((x) => x.connection === conn);
    return l ? `${wfId}.${l.to}` : undefined;
  };
  const waiting = new Set(fb.waits.map((w) => w.key));
  // an item or a copy says which item it works on (`STEP <key>.<n> start: <item line>`)
  const itemOf = new Map<string, string>();
  for (const e of log.events) {
    const im = e.text.match(/^STEP (\S+\.\d+) start: (.+)$/);
    if (im) itemOf.set(im[1]!, im[2]!);
  }
  const short = (t: string): string => (t.length > 60 ? `${t.slice(0, 59)}…` : t);
  const row = (key: string, name: string, kind: string, depth: number, outs: string[] = []): StepRow => {
    // An item writes its own file of a {item} path; the step itself lists only the paths all items share.
    const n = kind === 'item' ? key.split('.').pop()! : undefined;
    outs = n ? outs.filter((p) => p.includes('{item}')).map((p) => p.replaceAll('{item}', n)) : outs.filter((p) => !p.includes('{item}'));
    const t = timingOf(log, key);
    // An open wait means the step is under way and waits on a person (fb.sh records no start for a gate).
    const wait = waiting.has(key);
    // The root trigger fired when the run began: nothing records it, and the run exists.
    const fired = depth === 0 && kind === 'trigger' && !fb.steps[key];
    const status: StepStatus | undefined = wait ? 'start' : fired ? 'done' : fb.steps[key];
    if (fired && log.startedAt) t.startedAt = t.endedAt = log.startedAt;
    const retry = fb.retries.find((r) => loopTarget(r.loop) === key);
    const gate = fb.gates[key];
    return {
      key,
      name,
      kind,
      depth,
      ...(status ? { status } : {}),
      ...(wait ? { waiting: true as const } : {}),
      ...(status && t.startedAt ? { startedAt: t.startedAt } : {}),
      ...(status && status !== 'start' && t.endedAt ? { endedAt: t.endedAt } : {}),
      ...(retry ? { tries: { k: retry.k, max: retry.max, loop: retry.loop } } : {}),
      ...(gate ? { gate } : {}),
      ...(outs.length ? { outputs: outs } : {}),
    };
  };
  // a gate passes one file on by each of its answers: listed once
  const outputsOf = (s: Manifest['workflows'][number]['steps'][number]): string[] => [
    ...new Set(
      s.outputs
        .map((p) => p.path)
        .filter((p): p is string => !!p && !p.includes('*') && (copy !== undefined || !p.includes('{copy}')))
        .map((p) => (runId ? p.replaceAll('{run}', runId) : p))
        .map((p) => (copy !== undefined ? p.replaceAll('{copy}', copy) : p)),
    ),
  ];
  const walk = (wfId: string, depth: number, seen: Set<string>) => {
    const wf = wfOf(m, wfId);
    if (!wf || seen.has(wfId)) return;
    seen.add(wfId);
    const order = wf.stages.flat();
    const steps = [...wf.steps].sort((a, b) => a.stage - b.stage || order.indexOf(a.id) - order.indexOf(b.id));
    for (const s of steps) {
      const key = `${wfId}.${s.id}`;
      out.push(row(key, s.name, s.kind, depth, outputsOf(s)));
      const items = Object.keys(fb.steps)
        .map((k) => k.match(new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(\\d+)$`)))
        .filter((x): x is RegExpMatchArray => !!x)
        .map((x) => Number(x[1]))
        .sort((a, b) => a - b);
      const copied = wf.connections.some((c) => c.kind === 'dispatch' && c.to.step === s.id);
      // a copy whose own step halted waits on the person, whatever the copy's own mark says
      const halted = new Set<string>();
      if (copied && s.workflow) {
        const wfs = wfTree(m, s.workflow);
        for (const [k, v] of Object.entries(fb.steps)) {
          const c = v === 'blocked' ? copyKey(k, wfs) : undefined;
          if (c) halted.add(c.copy.split('-')[0]!);
        }
      }
      const parent = out[out.length - 1]!;
      const rows = items.map((n) => {
        const label = itemOf.get(`${key}.${n}`);
        const r = row(`${key}.${n}`, `${s.name} · ${label ? short(itemTitle(label)) : n}`, 'item', depth + 1, outputsOf(s));
        return halted.has(String(n)) && r.status !== 'done' ? { ...r, status: 'blocked' as const } : r;
      });
      out.push(...rows);
      // the block itself waits on the person once every copy not done is halted
      const open = rows.filter((r) => r.status !== 'done');
      if (open.length && open.every((r) => r.status === 'blocked') && parent.status !== 'done') parent.status = 'blocked';
      // a block run as copies has no rows of its own inside: each copy's are in its copy (copies.ts)
      if (s.kind === 'workflow' && s.workflow && !copied) walk(s.workflow, depth + 1, seen);
    }
  };
  walk(workflowId, 0, new Set());
  return out;
}

const labelOf = (decision: string): string => {
  const t = decision.replace(/[-_]+/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

export const itemId = (rid: string, kind: NeedsItem['kind'], key: string | number, since: string): string => `${rid}:${kind}:${key}:${since}`;

/** The answers of a gate wait with what each one does next (manifest decisions + loop counts). */
export function gateAnswers(m: Manifest, w: WaitFile, fb: FbState): AnswerOption[] {
  const { wf, id } = stepOf(m, w.key);
  const gate = wf?.gates.find((g) => g.step === id);
  const answers = w.answers.length ? w.answers : (gate?.decisions.map((d) => d.decision) ?? []);
  return answers.map((a) => {
    const d = gate?.decisions.find((x) => x.decision === a);
    const toName = d && wf ? (wf.steps.find((s) => s.id === d.to)?.name ?? d.to) : undefined;
    let consequence: string | undefined;
    if (d && toName) {
      const loop = wf!.loops.find((l) => l.connection === d.connection);
      if (loop && !d.advances) {
        const c = fb.loops[`${wf!.id}.${loop.connection}`] ?? 0;
        consequence = c >= loop.maxAttempts ? `Back to ${toName} · no tries left: the run halts` : `Back to ${toName} · try ${c + 1} of ${loop.maxAttempts}`;
      } else consequence = `On to ${toName}`;
    }
    return { id: a, label: labelOf(a), ...(w.comment.includes(a) ? { needsComment: true } : {}), ...(consequence ? { consequence } : {}) };
  });
}

/** A needs-you item for one wait file. */
export function waitItem(rid: string, m: Manifest, w: WaitFile, fb: FbState): NeedsItem {
  const step = stepOf(m, w.key).name;
  const paths = [...new Set(w.show)];
  // files of the same name (one per copy) are told apart by as much of their folder as it takes
  const nameOf = (p: string): string => {
    const parts = p.split(/[\\/]/);
    for (let k = 1; k <= parts.length; k++) {
      const n = parts.slice(-k).join('/');
      if (paths.filter((q) => q.split(/[\\/]/).slice(-k).join('/') === n).length === 1) return n;
    }
    return posix.basename(p);
  };
  const show = paths.map((p) => ({ path: p, name: nameOf(p) }));
  if (w.kind === 'halt') {
    return {
      id: itemId(rid, 'halt', w.key, w.since),
      rid,
      kind: 'halt',
      key: w.key,
      step,
      asks: ORCHESTRATOR,
      question: w.question || `The run halted at ${step}.`,
      answers: [
        { id: 'retry', label: 'Retry', consequence: `Runs ${step} again` },
        { id: 'abandon', label: 'Abandon…', needsComment: true, consequence: 'Ends the run for good' },
      ],
      show,
      since: w.since,
    };
  }
  return { id: itemId(rid, 'gate', w.key, w.since), rid, kind: 'gate', key: w.key, step, ...(w.ask ? { asks: w.ask } : {}), question: w.question, answers: gateAnswers(m, w, fb), show, since: w.since };
}

export const isOpen = (i: NeedsItem): boolean => !i.answered && !i.expired;

/** Newest first, open ones first. */
export const sortItems = (items: NeedsItem[]): NeedsItem[] => [...items].sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.since.localeCompare(a.since));

/** Second precision, like log.md, so a log line in the same second as an answer counts as after it. */
const sec = (iso: string): string => `${iso.slice(0, 19)}Z`;

/**
 * The item a person already answered in the app for this wait, when the wait is still the one they
 * answered: no GATE / HALTED / STEP start line for its key in log.md since the answer. A re-asked
 * gate (`fb.sh wait` writes a new `since`) is then the same question, not a new one.
 */
export function answeredHere(record: RunRecord, w: WaitFile, log: LogInfo): NeedsItem | undefined {
  const it = [...record.items].filter((i) => i.kind === w.kind && i.key === w.key && i.answered?.by === 'you').sort((a, b) => b.answered!.at.localeCompare(a.answered!.at))[0];
  if (!it) return undefined;
  const after = sec(it.answered!.at);
  const esc = w.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const closes = new RegExp(`^(?:GATE ${esc} \\S+|HALTED ${esc}|STEP ${esc} start)(?::|$| )`);
  return log.events.some((e) => e.at >= after && closes.test(e.text)) ? undefined : it;
}

/** Waits on disk whose answer the person gave in the app but the run has not taken yet. */
export const untakenAnswers = (record: RunRecord, waits: WaitFile[], log: LogInfo): Array<{ wait: WaitFile; item: NeedsItem }> =>
  waits.flatMap((w) => {
    if (record.items.some((i) => i.kind === w.kind && i.key === w.key && isOpen(i))) return [];
    const item = answeredHere(record, w, log);
    return item ? [{ wait: w, item }] : [];
  });

/**
 * The record's items after reading the disk: one item per open wait. A wait whose key already has
 * an open item keeps that item (same id) even when `since` changed; a re-asked wait the person
 * already answered here stays answered; an open gate or halt item whose wait file is gone was
 * answered elsewhere.
 */
export function mergeItems(record: RunRecord, m: Manifest, fb: FbState, waits: WaitFile[], o: { now: string; abandoned?: boolean; log?: LogInfo }): NeedsItem[] {
  const items = record.items.map((i) => ({ ...i }));
  const onDisk = new Set<string>();
  const log = o.log ?? { events: [] };
  for (const w of waits) {
    const it = waitItem(record.rid, m, w, fb);
    if (record.driver === 'engine' && it.asks === ORCHESTRATOR) it.asks = 'the run'; // no orchestrator: the app halted it
    // an exhausted loop's Retry gives it one more try from its target, not the halted step again
    const loop = w.kind === 'halt' ? record.engine?.halts[w.key]?.loop : undefined;
    const back = loop?.resets[0];
    // the loop's count starts over: as many tries again as it had
    if (back) it.answers = it.answers.map((a) => (a.id === 'retry' ? { ...a, consequence: `Back to ${stepOf(m, back).name} · ${loop.max === 1 ? 'one more try' : `${loop.max} more tries`}` } : a));
    // an answered item with this id is the same wait only while the run has not taken the answer:
    // a gate asked again within the same second (a fast loop) gets an id of its own
    const byId = items.find((i) => i.id === it.id);
    const same = (byId && isOpen(byId) ? byId : undefined) ?? items.find((i) => i.kind === it.kind && i.key === it.key && isOpen(i));
    if (same) {
      onDisk.add(same.id);
      continue;
    }
    const answered = answeredHere(record, w, log);
    if (answered) {
      onDisk.add(answered.id);
      continue;
    }
    if (byId) {
      let k = 2;
      while (items.some((i) => i.id === `${it.id}~${k}`)) k++;
      it.id = `${it.id}~${k}`;
    }
    onDisk.add(it.id);
    items.push(it);
  }
  for (const i of items) {
    if ((i.kind !== 'gate' && i.kind !== 'halt') || !isOpen(i) || onDisk.has(i.id)) continue;
    if (i.kind === 'gate') {
      const g = i.key ? fb.gates[i.key] : undefined;
      const answer = g?.decision ?? (o.abandoned ? 'abandon' : 'answered');
      i.answered = { answer, label: i.answers.find((a) => a.id === answer)?.label ?? labelOf(answer), ...(g?.comment ? { comment: g.comment } : {}), at: o.now, by: 'elsewhere' };
    } else {
      const answer = o.abandoned ? 'abandon' : 'retry';
      i.answered = { answer, label: answer === 'abandon' ? 'Abandon' : 'Retry', at: o.now, by: 'elsewhere' };
    }
  }
  return sortItems(items);
}

export interface Derived {
  state: RunState;
  note?: string;
  current?: string;
  endedAt?: string;
  branch?: string;
  steps: StepRow[];
  items: NeedsItem[];
  open: number;
}

/** The first rule that matches wins (design §3.5). */
export function deriveRun(record: RunRecord, fbState: FbState, log: LogInfo, waits: WaitFile[], ctx: { manifest: Manifest; abandoned?: { at: string; reason?: string }; targets?: Record<string, string>; now?: string }): Derived {
  const m = ctx.manifest;
  const abandoned = ctx.abandoned ?? log.abandoned;
  const items = mergeItems(record, m, fbState, waits, { now: ctx.now ?? new Date().toISOString(), abandoned: !!abandoned, log });
  const steps = stepRows(m, record.workflowId, fbState, log, ctx.targets, record.runId);
  const root = wfOf(m, record.workflowId);
  const end = root?.steps.filter((s) => s.kind === 'end').map((s) => steps.find((r) => r.key === `${root.id}.${s.id}`)).find((r) => r?.status === 'done');
  const open = items.filter(isOpen);
  let state: RunState;
  if (abandoned) state = 'abandoned';
  else if (end) state = log.finished && /failure|cancelled/i.test(log.finished.result) ? 'failed' : 'done';
  else if (record.turn) state = open.some((i) => i.kind === 'permission') ? 'needs-you' : 'running';
  else if (open.length) state = 'needs-you';
  else state = 'stopped';
  const finished = state === 'done' || state === 'failed' || state === 'abandoned';
  const note = abandoned ? abandoned.reason : !finished && fbState.halted?.reason ? fbState.halted.reason : record.note;
  const endedAt = abandoned?.at || (finished ? (log.finished?.at ?? end?.endedAt ?? record.endedAt) : undefined);
  const current = steps.find((s) => s.status === 'start')?.name;
  return {
    state,
    ...(note ? { note } : {}),
    ...(current && !finished ? { current } : {}),
    ...(endedAt ? { endedAt } : {}),
    ...(fbState.branch ? { branch: fbState.branch } : {}),
    steps,
    items,
    open: finished ? 0 : open.length,
  };
}
