/**
 * What the retired studio engine left on disk, read as text and nothing more (docs/cutover-spec.md
 * §6, "Converting old runs"). Pure: the disk scan (disk.ts) hands the texts in.
 *
 * - A studio record: `<app>/.flowbench/runs/<rid>.json` (RunRecord v1), its transcript
 *   `<rid>.ndjson` and its talks `<rid>.talk-<id>.ndjson`.
 * - A run folder: `<repo>/.work/runs/<runId>/` with `log.md`, `steps/<key>.status`,
 *   `gates/<key>.decision|.comment`, `loops/<loop>.count|.target`, `waits/<key>.wait`,
 *   `abandoned`, `definition.json` and the run's own files.
 */

/** The studio's rid: six hex digits of the folder's hash, then fb.sh's run id. */
export const RID = /^[0-9a-f]{6}-[A-Za-z0-9_.-]+$/;
/** fb.sh's run id, as a folder name under `.work/runs`. */
export const OLD_RUN_ID = /^[A-Za-z0-9_.-]+$/;

/** One run folder's texts. */
export interface OldFolder {
  log?: string;
  /** `steps/<key>.status`, key → its text. */
  steps: Record<string, string>;
  /** `gates/<key>.decision` and `.comment`. */
  gates: Record<string, { decision: string; comment?: string }>;
  /** `loops/<loop>.count` and `.target`. */
  loops: Record<string, { count?: string; target?: string }>;
  /** `waits/<key>.wait`, key → its text. */
  waits: Record<string, string>;
  /** The `abandoned` file's text, when there is one. */
  abandoned?: string;
  /** `definition.json`'s text. */
  definition?: string;
  /** The run's own files (paths under the folder), internals left out. */
  files: string[];
}

/** A run the old engine made, as found. */
export interface OldRun {
  kind: 'studio' | 'folder';
  rid: string;
  runId: string;
  /** The repository folder, absolute. */
  folder: string;
  /** Its name in `FLOWBENCH_ENGINE_REPOS`, when listed. */
  repo?: string;
  /** The studio record, as JSON text. */
  record?: string;
  /** The record's transcript (`<rid>.ndjson`), as text. */
  transcript?: string;
  /** Talks beside the run: their number. */
  talks: number;
  /** The run folder; absent when it is gone from disk. */
  dir?: OldFolder;
}

/* ─────────── the studio record ─────────── */

/** The fields of a RunRecord v1 this import reads, each proven by its type; anything else is left. */
export interface OldRecord {
  rid: string;
  runId: string;
  folder: string;
  command: string;
  workflowId: string;
  startedAt: string;
  endedAt?: string;
  note?: string;
  items: unknown[];
  costUsd?: number;
  tokens?: unknown;
  project?: string;
  version?: number;
  harnessHash?: string;
  inputs?: Record<string, string>;
  title?: string;
  n?: number;
  restartOf?: string;
  restartedAs?: string;
  continues?: string;
  continuedAs?: string;
  lanes?: unknown[];
  workflow?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** A studio record, or why it is not one (CONV1). */
export function readRecord(text: string): OldRecord | string {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return 'the record is not JSON';
  }
  if (!isObj(v) || v['v'] !== 1) return 'the record is not a run record (v 1)';
  const rid = str(v['rid']);
  const runId = str(v['runId']);
  const folder = str(v['folder']);
  const startedAt = str(v['startedAt']);
  if (rid === undefined || !RID.test(rid)) return 'the record has no rid';
  if (runId === undefined || folder === undefined || startedAt === undefined) return 'the record has no runId, folder or startedAt';
  const inputs: Record<string, string> = {};
  if (isObj(v['inputs'])) for (const [k, x] of Object.entries(v['inputs'])) if (typeof x === 'string') inputs[k] = x;
  const opt = <T>(k: string, x: T | undefined): Partial<Record<string, T>> => (x === undefined ? {} : { [k]: x });
  return {
    rid,
    runId,
    folder,
    startedAt,
    command: str(v['command']) ?? '',
    workflowId: str(v['workflowId']) ?? str(v['skill']) ?? '',
    items: Array.isArray(v['items']) ? (v['items'] as unknown[]) : [],
    ...(Object.keys(inputs).length ? { inputs } : {}),
    ...(Array.isArray(v['lanes']) ? { lanes: v['lanes'] as unknown[] } : {}),
    ...(isObj(v['tokens']) ? { tokens: v['tokens'] } : {}),
    ...opt('endedAt', str(v['endedAt'])),
    ...opt('note', str(v['note'])),
    ...opt('costUsd', num(v['costUsd'])),
    ...opt('project', str(v['project'])),
    ...opt('version', num(v['version'])),
    ...opt('harnessHash', str(v['harnessHash'])),
    ...opt('title', str(v['title'])),
    ...opt('n', num(v['n'])),
    ...opt('restartOf', str(v['restartOf'])),
    ...opt('restartedAs', str(v['restartedAs'])),
    ...opt('continues', str(v['continues'])),
    ...opt('continuedAs', str(v['continuedAs'])),
    ...opt('workflow', str(v['workflow'])),
  };
}

/** The transcript: one JSON object per line; a line that is not one is counted, not guessed. */
export function readTranscript(text: string): { lines: Array<Record<string, unknown>>; bad: number } {
  const lines: Array<Record<string, unknown>> = [];
  let bad = 0;
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === '') continue;
    try {
      const v: unknown = JSON.parse(raw);
      if (isObj(v)) lines.push(v);
      else bad++;
    } catch {
      bad++;
    }
  }
  return { lines, bad };
}

/* ─────────── the run folder (fb.sh's files) ─────────── */

/** log.md: `- <ISO to the second>Z <text>` lines. */
export interface LogInfo {
  events: Array<{ at: string; text: string }>;
  startedAt?: string;
  finished?: { at: string; result: string };
  abandoned?: { at: string; reason?: string };
}

export function parseLog(text: string): LogInfo {
  const info: LogInfo = { events: [] };
  for (const raw of text.split(/\r?\n/)) {
    const m = /^- (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ) (.*)$/.exec(raw);
    if (!m) continue;
    const at = m[1] as string;
    const t = (m[2] as string).trimEnd();
    info.events.push({ at, text: t });
    if (/^run started\b/.test(t)) info.startedAt ??= at;
    let f: RegExpExecArray | null;
    if ((f = /^Run finished: (.*)$/.exec(t))) info.finished = { at, result: (f[1] as string).trim() };
    if ((f = /^ABANDONED(?:: (.*))?$/.exec(t))) info.abandoned = { at, ...(f[1] ? { reason: f[1] } : {}) };
  }
  return info;
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A step's last start in log.md, and the end after it (a gate may end with no start). */
export function timingOf(log: LogInfo, key: string): { startedAt?: string; endedAt?: string } {
  let startedAt: string | undefined;
  let endedAt: string | undefined;
  const start = new RegExp(`^STEP ${esc(key)} start(?::|$)`);
  const end = new RegExp(`^(?:STEP ${esc(key)} (?:done|failed|rejected|blocked|skip)|GATE ${esc(key)} \\S+|HALTED ${esc(key)})(?::|$| )`);
  for (const e of log.events) {
    if (start.test(e.text)) {
      startedAt = e.at;
      endedAt = undefined;
    } else if (end.test(e.text)) endedAt = e.at;
  }
  return { ...(startedAt ? { startedAt } : {}), ...(endedAt ? { endedAt } : {}) };
}

/** The run's branch: the last `STEP <key> done: branch=<name>` of the root's trigger or end. */
export function branchInLog(log: LogInfo): string | undefined {
  for (let i = log.events.length - 1; i >= 0; i--) {
    const m = /^STEP \S+ done: branch=(\S+)/.exec((log.events[i] as { text: string }).text);
    if (m) return m[1];
  }
  return undefined;
}

/** Every step key log.md names (STEP, GATE, HALTED lines), in the order first named. */
export function keysInLog(log: LogInfo): string[] {
  const out: string[] = [];
  for (const e of log.events) {
    const m = /^(?:STEP|GATE|HALTED) (\S+)/.exec(e.text);
    if (m && !out.includes(m[1] as string)) out.push(m[1] as string);
  }
  return out;
}

export interface WaitFile {
  key: string;
  kind: 'gate' | 'halt';
  question: string;
  answers: string[];
  since: string;
}

const list = (s: string | undefined): string[] =>
  (s ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x !== '');

/** A `waits/<key>.wait` file (key=value lines); null when it is not a gate's or a halt's. */
export function parseWait(key: string, text: string): WaitFile | null {
  const kv: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const i = raw.indexOf('=');
    if (i > 0) kv[raw.slice(0, i).trim()] = raw.slice(i + 1).trim();
  }
  const kind = kv['kind'];
  if (kind !== 'gate' && kind !== 'halt') return null;
  return { key, kind, question: kv['question'] ?? '', answers: list(kv['answers']), since: kv['since'] ?? '' };
}

/** What fb.sh writes as a step's status. */
export const STATUSES = ['start', 'done', 'failed', 'rejected', 'blocked', 'skip'] as const;
export type OldStatus = (typeof STATUSES)[number];
export const isStatus = (s: string): s is OldStatus => (STATUSES as readonly string[]).includes(s);
