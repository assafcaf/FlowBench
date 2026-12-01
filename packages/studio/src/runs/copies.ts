/**
 * Copies of a nested workflow (docs/runs-copies.md): a workflow block that a dispatch connection
 * runs once per item starts one copy per item, each run by its own `workflow-runner`. A copy
 * writes its fb.sh keys with its copy id after the workflow id (`<wf>.<copy>.<step>`; a copy a
 * copy starts is `<outer>-<n>`), and the parent marks each item `<wf>.<block>.<n>` (its start
 * line carries the item). Everything here is read from log.md, which keeps every pass: the
 * status files of an earlier pass are cleared when a loop runs the block again.
 *
 * Generic: nothing names a workflow. Each copy's rows are the nested workflow's own rows
 * (`stepRows` on the copy's events with its id taken out), so any shape, any depth, any loop.
 * Pure.
 */
import type { Manifest, ManifestWorkflow } from '@flowbench/schema';
import { stepRows } from './derive.js';
import type { FbState, LogInfo } from './fb.js';
import type { CopyPass, CopyRow, CopySet, StepRow, StepStatus } from './types.js';

const STATUSES = new Set(['start', 'done', 'failed', 'rejected', 'blocked', 'skip']);
const COPY = /^\d+(?:-\d+)*$/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wfOf = (m: Manifest, id: string): ManifestWorkflow | undefined => m.workflows.find((w) => w.id === id);

/** A workflow and every workflow it runs, at any depth. */
export function wfTree(m: Manifest, id: string, seen = new Set<string>()): Set<string> {
  if (seen.has(id)) return seen;
  seen.add(id);
  for (const s of wfOf(m, id)?.steps ?? []) if (s.kind === 'workflow' && s.workflow) wfTree(m, s.workflow, seen);
  return seen;
}

/** A state key of a copy: `<wf>.<copy>.<rest>` → its parts; undefined for any other key. */
export function copyKey(key: string, wfs: Set<string>): { wf: string; copy: string; rest: string } | undefined {
  const m = key.match(/^([A-Za-z0-9_-]+)\.(\d+(?:-\d+)*)\.([A-Za-z0-9._-]+)$/);
  if (!m || !wfs.has(m[1]!) || !COPY.test(m[2]!)) return undefined;
  return { wf: m[1]!, copy: m[2]!, rest: m[3]! };
}

/**
 * The events of one copy, its id taken out of every key (`build.3.brief` → `build.brief`,
 * `build.3-2.x` → `build.2.x`): the copy then reads like a run of the nested workflow alone.
 * Events of the parent and of other copies are left out.
 */
export function scopeLog(log: LogInfo, copy: string, wfs: Set<string>): LogInfo {
  const events: LogInfo['events'] = [];
  for (const e of log.events) {
    let mine = false;
    let other = false;
    const text = e.text.replace(/[A-Za-z0-9_-]+\.\d+(?:-\d+)*\.[A-Za-z0-9._-]+/g, (tok) => {
      const k = copyKey(tok.replace(/[.]+$/, ''), wfs);
      if (!k) return tok;
      const tail = tok.slice(k.wf.length + 1 + k.copy.length + 1 + k.rest.length);
      if (k.copy === copy) {
        mine = true;
        return `${k.wf}.${k.rest}${tail}`;
      }
      if (k.copy.startsWith(`${copy}-`)) {
        mine = true;
        return `${k.wf}.${k.copy.slice(copy.length + 1)}.${k.rest}${tail}`;
      }
      other = true;
      return tok;
    });
    if (mine && !other) events.push({ at: e.at, text });
  }
  return { events };
}

/** What `fb.sh state` would have printed for these events (status files are not kept per pass). */
export function stateFromLog(log: LogInfo): FbState & { targets: Record<string, string> } {
  const s: FbState & { targets: Record<string, string> } = { steps: {}, gates: {}, loops: {}, retries: [], waits: [], targets: {} };
  const clear = (k: string) => {
    for (const x of Object.keys(s.steps)) if (x === k || x.startsWith(`${k}.`)) delete s.steps[x];
    for (const x of Object.keys(s.gates)) if (x === k || x.startsWith(`${k}.`)) delete s.gates[x];
  };
  for (const { text } of log.events) {
    let m: RegExpMatchArray | null;
    if ((m = text.match(/^STEP (\S+) (\S+?)(?::|$)/)) && STATUSES.has(m[2]!)) s.steps[m[1]!] = m[2] as StepStatus;
    else if ((m = text.match(/^(?:CHECK|SCRIPT) (\S+) started\b/))) s.steps[m[1]!] = 'start';
    else if ((m = text.match(/^(?:VERDICT PASS|SCRIPT OK) (\S+)/))) s.steps[m[1]!] = 'done';
    else if ((m = text.match(/^(?:VERDICT FAIL|SCRIPT FAILED) (\S+)/))) s.steps[m[1]!] = 'failed';
    else if ((m = text.match(/^WAIT (\S+) gate$/))) s.waits.push({ key: m[1]!, kind: 'gate', question: '' });
    else if ((m = text.match(/^GATE (\S+) (\S+)(?:: (.*))?$/))) {
      s.gates[m[1]!] = { decision: m[2]!, ...(m[3] ? { comment: m[3] } : {}) };
      s.waits = s.waits.filter((w) => w.key !== m![1]);
    } else if ((m = text.match(/^HALTED (\S+)(?:: (.*))?$/))) {
      // fb.sh halt marks the step blocked as it writes this line
      s.halted = { key: m[1]!, ...(m[2] ? { reason: m[2] } : {}) };
      s.steps[m[1]!] = 'blocked';
    }
    else if ((m = text.match(/^ATTEMPT (\S+) (\d+)\/(\d+)(?: \(re-runs: ?(.*)\))?$/))) {
      const loop = m[1]!;
      const resets = (m[4] ?? '').split(/\s+/).filter(Boolean);
      for (const k of resets) clear(k);
      s.loops[loop] = Number(m[2]);
      s.retries = [...s.retries.filter((r) => r.loop !== loop), { loop, k: Number(m[2]), max: Number(m[3]) }];
      if (resets[0]) s.targets[loop] = resets[0];
      delete s.halted;
    } else if ((m = text.match(/^RESET (\S+)$/))) {
      delete s.loops[m[1]!];
      s.retries = s.retries.filter((r) => r.loop !== m![1]);
      delete s.halted;
    }
  }
  // RETRY shows only until the step it went back to is done again.
  s.retries = s.retries.filter((r) => s.steps[s.targets[r.loop] ?? ''] !== 'done');
  return s;
}

/** "- T3: Lists can be renamed" → id "T3", title "Lists can be renamed"; a line with no id keeps its text as the title. */
export function labelOf(item: string | undefined, n: string): { label: string; title?: string } {
  const line = (item ?? '').replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/^\[[ xX]\]\s+/, '').trim();
  if (!line) return { label: n };
  const m = line.match(/^([#A-Za-z]{0,6}[-_]?\d+[A-Za-z0-9._-]*)\s*(?:[:.)]|\s[-–—])\s*(.+)$/);
  if (m) return { label: m[1]!, title: m[2]!.trim() };
  return { label: n, title: line };
}

/** A copy's state from its rows when the parent wrote nothing for it yet. */
function copyStatus(rows: StepRow[]): StepStatus | undefined {
  if (!rows.some((r) => r.status && r.kind !== 'trigger')) return undefined;
  if (rows.some((r) => r.kind === 'end' && r.status === 'done')) return 'done';
  if (rows.some((r) => r.status === 'blocked')) return 'blocked';
  return 'start';
}

/** The blocks of a workflow that run a nested workflow once per item (the root's own and those of workflows it runs in place). */
function dispatchedBlocks(m: Manifest, wfId: string, seen = new Set<string>()): Array<{ key: string; workflow: string }> {
  const wf = wfOf(m, wfId);
  if (!wf || seen.has(wfId)) return [];
  seen.add(wfId);
  const out: Array<{ key: string; workflow: string }> = [];
  for (const s of wf.steps) {
    if (s.kind !== 'workflow' || !s.workflow) continue;
    if (wf.connections.some((c) => c.kind === 'dispatch' && c.to.step === s.id)) out.push({ key: `${wfId}.${s.id}`, workflow: s.workflow });
    else out.push(...dispatchedBlocks(m, s.workflow, seen));
  }
  return out;
}

export interface CopiesOptions {
  runId?: string;
  /** The items of a block's list as it is on disk now, for copies whose start line named none (runs from before the kit wrote it). */
  items?: (blockKey: string) => string[] | undefined;
  /** The full id of the copy these copies run in (theirs is `<within>-<n>`). */
  within?: string;
}

/** Every block of the workflow that ran copies, with each pass of it and the copies of that pass. */
export function copiesOf(m: Manifest, workflowId: string, log: LogInfo, o: CopiesOptions = {}): CopySet[] {
  const out: CopySet[] = [];
  for (const b of dispatchedBlocks(m, workflowId)) {
    const passes = passesOf(m, b, log, o);
    if (passes.length) out.push({ key: b.key, workflow: b.workflow, passes });
  }
  return out;
}

function passesOf(m: Manifest, b: { key: string; workflow: string }, log: LogInfo, o: CopiesOptions): CopyPass[] {
  const wfs = wfTree(m, b.workflow);
  const k = esc(b.key);
  const blockStart = new RegExp(`^STEP ${k} start(?::|$)`);
  const itemLine = new RegExp(`^STEP ${k}\\.(\\d+) (\\S+?)(?:: (.*))?$`);
  // Each start of the block opens a pass; events before the first start belong to the first.
  const cuts: number[] = [];
  log.events.forEach((e, i) => blockStart.test(e.text) && cuts.push(i));
  if (!cuts.length) cuts.push(0);
  const passes: CopyPass[] = [];
  cuts.forEach((from, p) => {
    const to = cuts[p + 1] ?? log.events.length;
    const events = log.events.slice(p === 0 ? 0 : from, to);
    const found = new Map<number, { item?: string; status?: StepStatus; startedAt?: string; endedAt?: string }>();
    const get = (n: number) => found.get(n) ?? found.set(n, {}).get(n)!;
    for (const e of events) {
      const im = e.text.match(itemLine);
      if (im && STATUSES.has(im[2]!)) {
        const c = get(Number(im[1]));
        c.status = im[2] as StepStatus;
        if (im[2] === 'start') {
          c.startedAt ??= e.at;
          if (im[3]) c.item = im[3].trim();
        } else c.endedAt = e.at;
        continue;
      }
      for (const tok of e.text.match(/[A-Za-z0-9_-]+\.\d+(?:-\d+)*\.[A-Za-z0-9._-]+/g) ?? []) {
        const ck = copyKey(tok.replace(/[.]+$/, ''), wfs);
        if (!ck) continue;
        const c = get(Number(ck.copy.split('-')[0]));
        c.startedAt ??= e.at;
      }
    }
    if (!found.size) return;
    const last = p === cuts.length - 1;
    const listed = last ? o.items?.(b.key) : undefined;
    const copies: CopyRow[] = [...found.keys()].sort((a, c) => a - c).map((n) => {
      const f = found.get(n)!;
      const id = String(n);
      // its files are in its own folder, named by its full id (a copy in copy 2 is `2-1`)
      const full = o.within ? `${o.within}-${id}` : id;
      const scoped = scopeLog({ events }, id, wfs);
      const st = stateFromLog(scoped);
      const steps = stepRows(m, b.workflow, st, scoped, st.targets, o.runId, full);
      const inner = copiesOf(m, b.workflow, scoped, { ...(o.runId ? { runId: o.runId } : {}), within: full });
      const item = f.item ?? listed?.[n - 1];
      const { label, title } = labelOf(item, id);
      const status = f.status ?? copyStatus(steps);
      const times = scoped.events;
      const startedAt = f.startedAt ?? times[0]?.at;
      const endedAt = status && status !== 'start' ? (f.endedAt ?? times[times.length - 1]?.at) : undefined;
      return {
        id,
        label,
        ...(title ? { title } : {}),
        ...(item ? { item: item.trim() } : {}),
        ...(status ? { status } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(endedAt ? { endedAt } : {}),
        steps,
        ...(inner.length ? { copies: inner } : {}),
      };
    });
    passes.push({ n: passes.length + 1, ...(events[0] ? { startedAt: events[0].at } : {}), copies });
  });
  return passes;
}

/** The items of a list file, numbered in file order: the lines that match `re`, else markdown list lines. */
export function listItems(text: string, re?: string): string[] {
  let rx: RegExp | undefined;
  try {
    rx = re ? new RegExp(re) : undefined;
  } catch {
    rx = undefined;
  }
  return text.split(/\r?\n/).filter((l) => (rx ? rx.test(l) : /^\s*(?:[-*+]|\d+[.)])\s+\S/.test(l)));
}

/** Where a dispatched block's list lives and which lines are items (manifest connection + artifact). */
export function listOf(m: Manifest, blockKey: string): { path: string; re?: string } | undefined {
  const [wfId = '', id = ''] = blockKey.split('.');
  const wf = wfOf(m, wfId);
  const c = wf?.connections.find((x) => x.kind === 'dispatch' && x.to.step === id && x.forEach);
  if (!wf || !c) return undefined;
  const from = wf.steps.find((s) => s.id === c.from.step);
  const port = from?.outputs.find((p) => p.port === c.forEach);
  if (!port?.path) return undefined;
  const art = m.artifacts.find((a) => a.name === (c.artifact ?? port.artifact));
  return { path: port.path, ...(art?.items ? { re: art.items } : {}) };
}
