/**
 * What runs inside a step (docs/runs-activity.md): lanes read from what the run kit already
 * writes, plus the agents the orchestrator started, as seen live over ACP. Pure, except
 * `readOutputs`, which reads the tail of each script's output.
 *
 * - a script or check: log.md `CHECK|SCRIPT <key> started: <name> [args]`, its end line
 *   (`VERDICT PASS|FAIL <key>`, `SCRIPT OK|FAILED <key>`), and output/<key>.log for its last
 *   line and its tally of tests;
 * - an agent run headless (`fb.sh dispatch`): `DISPATCH <key> <agent> on <target>`, then
 *   `REPORT <inst> …`; the item's line from sessions/<key>/prompt.md;
 * - an agent started with the Agent tool: its call (prompt "Run <id>. Job: .flowbench/jobs/<wf>/<step>.md[. Item <n>: …]"),
 *   its subagent's tool calls (`_meta.claudeCode.parentToolUseId`) and its final REPORT line.
 */
import { existsSync, openSync, readSync, closeSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LogInfo } from './fb.js';
import type { Lane, Tally } from './types.js';

// eslint-disable-next-line no-control-regex -- colour codes in script output
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const MAX_NOW = 160;

/** One line for the UI: no colour codes, no carriage-return progress frames, at most 160 characters. */
/** What an agent was asked, on one line and whole (up to 2,000 characters): the page folds it, never the record. */
export const askedLine = (s: string): string => s.replace(ANSI, '').replace(/\s+/g, ' ').trim().slice(0, 2000);

/** A command line as a person reads it: an absolute path reads as its file name (`D:\\…\\runs\\x\\notes.md` → `notes.md`). */
export const shortPaths = (s: string): string => s.replace(/(?<=^|[\s"'=])(?:[A-Za-z]:[\\/]|\/)[^\s"']*[\\/]([^\s"'\\/]+)/g, '$1');

/** An item of a list as a title: its words without the list's own marker (`- `, `* `, `1. `, `[ ] `). */
export const itemTitle = (s: string): string => askedLine(s).replace(/^(?:[-*+]\s+|\d+[.)]\s+)?(?:\[[ xX]\]\s+)?/, '');

export function oneLine(s: string): string {
  const t = s.replace(ANSI, '').split('\r').pop()!.replace(/\s+/g, ' ').trim();
  return t.length > MAX_NOW ? `${t.slice(0, MAX_NOW - 1)}…` : t;
}

/* ─────────── tally: tests run so far ─────────── */

const num = (s: string | undefined): number | undefined => (s === undefined ? undefined : Number(s));

/** `::progress <done>[/<total>] [<unit>] [passed=n] [failed=n] [skipped=n]`: a script's own count, in the GitHub Actions command style. */
export const PROGRESS = /^::progress\s+(\d+)(?:\/(\d+))?(?:\s+([A-Za-z][\w-]*))?((?:\s+\w+=\d+)*)\s*$/;

function explicit(line: string): Tally | undefined {
  const m = line.match(PROGRESS);
  if (!m) return undefined;
  const kv: Record<string, number> = {};
  for (const p of (m[4] ?? '').trim().split(/\s+/).filter(Boolean)) {
    const [k, v] = p.split('=');
    kv[k!] = Number(v);
  }
  return {
    unit: m[3] ?? 'items',
    done: Number(m[1]),
    ...(m[2] ? { total: Number(m[2]) } : {}),
    ...(kv.passed !== undefined ? { passed: kv.passed } : {}),
    ...(kv.failed !== undefined ? { failed: kv.failed } : {}),
    ...(kv.skipped !== undefined ? { skipped: kv.skipped } : {}),
  };
}

const tests = (passed = 0, failed = 0, skipped = 0, total?: number): Tally => ({
  unit: 'tests',
  done: passed + failed + skipped,
  ...(total !== undefined && total >= passed + failed + skipped ? { total } : {}),
  passed,
  failed,
  ...(skipped ? { skipped } : {}),
});

/** A named count in a summary line: "12 passed", "1 failed". */
const count = (line: string, word: RegExp): number | undefined => num(line.match(new RegExp(`(\\d+) ${word.source}`))?.[1]);

/**
 * The tally a script's output shows so far. An explicit `::progress` line wins; else the last
 * summary line of a known test runner (Vitest, Jest, pytest, Mocha, node:test, TAP, go test);
 * else live counts of TAP `ok`/`not ok` lines (with the `1..N` plan as the total) or go's
 * `--- PASS`/`--- FAIL` lines. Undefined when the output shows no tests.
 */
export function tallyOf(text: string): Tally | undefined {
  const lines = text.replace(ANSI, '').split(/\r?\n/);
  let last: Tally | undefined;
  let summary: Tally | undefined;
  let ok = 0;
  let notOk = 0;
  let skipTap = 0;
  let plan: number | undefined;
  let goPass = 0;
  let goFail = 0;
  let goSkip = 0;
  for (const raw of lines) {
    const l = raw.trim();
    const top = raw === raw.trimStart(); // TAP and go subtests are indented: count the top level only
    const e = explicit(l);
    if (e) {
      last = e;
      continue;
    }
    let m: RegExpMatchArray | null;
    // Vitest: "Tests  2 failed | 120 passed | 3 skipped (125)"; Jest: "Tests:  1 failed, 40 passed, 43 total"
    if ((m = l.match(/^Tests:?\s+(.*)$/)) && /\d+ (passed|failed|skipped|total)/.test(m[1]!)) {
      const t = m[1]!;
      summary = tests(count(t, /passed/), count(t, /failed/), (count(t, /skipped/) ?? 0) + (count(t, /todo/) ?? 0), num(t.match(/(\d+) total/)?.[1]) ?? num(t.match(/\((\d+)\)\s*$/)?.[1]));
    } else if ((m = l.match(/^=*\s*(\d+ (?:passed|failed|skipped|errors?)\b.*) in [\d.]+s\b.*$/))) {
      // pytest: "==== 2 failed, 40 passed, 1 skipped in 3.20s ===="
      const t = m[1]!;
      summary = tests(count(t, /passed/), (count(t, /failed/) ?? 0) + (count(t, /errors?/) ?? 0), count(t, /skipped/));
    } else if ((m = l.match(/^(\d+) passing\b/))) {
      // Mocha: "40 passing (2s)" then "2 failing", "1 pending"
      summary = tests(Number(m[1]), 0, 0);
    } else if ((m = l.match(/^(\d+) (failing|pending)\b/)) && summary) {
      if (m[2] === 'failing') summary = tests(summary.passed, Number(m[1]), summary.skipped);
      else summary = tests(summary.passed, summary.failed, Number(m[1]));
    } else if ((m = l.match(/^[#ℹ] (tests|pass|fail|skipped|todo) (\d+)$/))) {
      // node:test / TAP footer: "# pass 10", "# fail 1", "ℹ tests 11"
      const s = summary ?? tests();
      const n = Number(m[2]);
      if (m[1] === 'pass') summary = tests(n, s.failed, s.skipped, s.total);
      else if (m[1] === 'fail') summary = tests(s.passed, n, s.skipped, s.total);
      else if (m[1] === 'tests') summary = tests(s.passed, s.failed, s.skipped, n);
      else summary = tests(s.passed, s.failed, (s.skipped ?? 0) + n, s.total);
    } else if (!top) continue;
    else if ((m = l.match(/^1\.\.(\d+)$/))) plan = Number(m[1]);
    else if (/^ok \d+/.test(l)) {
      if (/# (SKIP|TODO)/i.test(l)) skipTap++;
      else ok++;
    } else if (/^not ok \d+/.test(l)) notOk++;
    else if (/^--- PASS: /.test(l)) goPass++;
    else if (/^--- FAIL: /.test(l)) goFail++;
    else if (/^--- SKIP: /.test(l)) goSkip++;
  }
  if (last) return last;
  if (summary && (summary.done > 0 || summary.total)) return summary;
  if (ok + notOk + skipTap) return tests(ok, notOk, skipTap, plan);
  if (goPass + goFail + goSkip) return tests(goPass, goFail, goSkip);
  return undefined;
}

/** The last line worth showing: not blank, not a `::progress` line. */
export function lastLine(text: string): string | undefined {
  const lines = text.split(/\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = oneLine(lines[i]!);
    if (l && !PROGRESS.test(l)) return l;
  }
  return undefined;
}

/* ─────────── lanes from the run folder ─────────── */

/** The instance name a REPORT line uses for a key: `<wf>.<id>` → `<id>`, `<wf>.<id>.<n>` → `<id>-<n>`. */
export const instOf = (key: string): string => {
  const [, id = '', n] = key.split('.');
  return n !== undefined && /^\d+$/.test(n) ? `${id}-${n}` : id;
};

export interface Outputs {
  /** output/<key>.log tail (last 1 MB), by key. */
  out: Record<string, { text: string; mtime: string }>;
  /** sessions/<key>/prompt.md first line, by key. */
  prompt: Record<string, string>;
  /** The newest mtime in sessions/<key>/ (the launcher's log, the agent's files): a dispatched agent's sign of life. */
  seen?: Record<string, string>;
}

/**
 * Lanes from log.md: scripts and checks, and agents run with `fb.sh dispatch`. Oldest first.
 * `live` false (no turn runs, or the run ended): nothing can still be running, so a lane with no
 * end line was stopped.
 */
export function diskLanes(log: LogInfo, o: Outputs, live = true): Lane[] {
  const lanes: Lane[] = [];
  const open = new Map<string, Lane>(); // id → the lane still running
  for (const e of log.events) {
    let m: RegExpMatchArray | null;
    if ((m = e.text.match(/^(CHECK|SCRIPT) (\S+) started: (\S+)(?: (.*))?$/))) {
      const key = m[2]!;
      const lane: Lane = { id: `s-${key}`, key, kind: 'script', who: m[3]!, ...(m[4] ? { title: shortPaths(m[4]) } : {}), state: 'running', startedAt: e.at };
      replace(lanes, open, lane);
    } else if ((m = e.text.match(/^(?:VERDICT (PASS|FAIL)|SCRIPT (OK|FAILED)) (\S+)(?: (.*))?$/))) {
      const lane = open.get(`s-${m[3]}`);
      if (!lane) continue;
      const ok = m[1] === 'PASS' || m[2] === 'OK';
      lane.state = ok ? 'done' : 'failed';
      lane.endedAt = e.at;
      lane.result = ok ? (m[1] ? 'Passed' : 'Finished') : `Failed${m[4] ? ` · ${m[4]}` : ''}`;
      open.delete(lane.id);
    } else if ((m = e.text.match(/^ATTEMPT \S+ \d+\/\d+ \(re-runs: (.*)\)$/))) {
      // a loop sent these keys back: what they did on the earlier try is not this try's
      const resets = m[1]!.split(' ').filter(Boolean);
      for (let i = lanes.length - 1; i >= 0; i--) {
        const k = lanes[i]!.key;
        if (resets.some((r) => k === r || k.startsWith(`${r}.`))) {
          open.delete(lanes[i]!.id);
          lanes.splice(i, 1);
        }
      }
    } else if ((m = e.text.match(/^DISPATCH (\S+) (\S+) on (\S+)/))) {
      const key = m[1]!;
      const title = o.prompt[key]?.match(/Item \d+: (.*)$/)?.[1];
      replace(lanes, open, { id: `d-${key}`, key, kind: 'agent', who: m[2]!, ...(title ? { title: itemTitle(title) } : {}), state: 'running', startedAt: e.at });
    } else if ((m = e.text.match(/^REPORT (\S+) (\S+)(?: (.*))?$/))) {
      const lane = [...open.values()].find((l) => l.id.startsWith('d-') && instOf(l.key) === m![1]);
      if (!lane) continue;
      lane.state = m[2] === 'DONE' ? 'done' : m[2] === 'ASK' ? 'waiting' : 'failed';
      lane.result = oneLine(`${m[2]}${m[3] ? ` ${m[3]}` : ''}`);
      if (m[2] !== 'ASK') {
        lane.endedAt = e.at;
        open.delete(lane.id);
      }
    }
  }
  for (const lane of lanes) {
    if (lane.kind === 'agent' && lane.state === 'running' && o.seen?.[lane.key]) lane.seenAt = o.seen[lane.key];
    if (lane.kind !== 'script') continue;
    const out = o.out[lane.key];
    if (!out) continue;
    const tally = tallyOf(out.text);
    if (tally) lane.tally = tally;
    if (lane.state === 'running') {
      const now = lastLine(out.text);
      if (now) lane.now = now;
      lane.seenAt = out.mtime;
    }
  }
  if (!live) for (const l of lanes) if (l.state === 'running') stop(l, l.seenAt ?? l.startedAt);
  return lanes;
}

function stop(l: Lane, at: string | undefined) {
  l.state = 'failed';
  if (at) l.endedAt = at;
  l.result = 'Stopped before it ended';
  delete l.now;
}

/** A key that starts again replaces its earlier lane (a retry): the run view shows the latest try. */
function replace(lanes: Lane[], open: Map<string, Lane>, lane: Lane) {
  const i = lanes.findIndex((l) => l.id === lane.id);
  if (i >= 0) lanes.splice(i, 1);
  lanes.push(lane);
  open.set(lane.id, lane);
}

const TAIL = 1024 * 1024;

function tail(p: string): string {
  try {
    const size = statSync(p).size;
    const fd = openSync(p, 'r');
    try {
      const n = Math.min(size, TAIL);
      const buf = Buffer.alloc(n);
      readSync(fd, buf, 0, n, size - n);
      return buf.toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return '';
  }
}

/** The output tails and item prompts the log names. */
export function readOutputs(runDir: string, log: LogInfo): Outputs {
  const o: Outputs = { out: {}, prompt: {} };
  for (const e of log.events) {
    let m: RegExpMatchArray | null;
    if ((m = e.text.match(/^(?:CHECK|SCRIPT) (\S+) started:/))) {
      const p = join(runDir, 'output', `${m[1]}.log`);
      if (existsSync(p)) o.out[m[1]!] = { text: tail(p), mtime: statSync(p).mtime.toISOString() };
    } else if ((m = e.text.match(/^DISPATCH (\S+) /))) {
      const sdir = join(runDir, 'sessions', m[1]!);
      if (!(m[1]! in o.prompt)) {
        try {
          o.prompt[m[1]!] = readFileSync(join(sdir, 'prompt.md'), 'utf8').split(/\r?\n/)[0] ?? '';
        } catch {
          /* no prompt kept */
        }
      }
      let newest = 0;
      for (const f of ['launcher.log', 'last.md', 'report']) {
        try {
          newest = Math.max(newest, statSync(join(sdir, f)).mtimeMs);
        } catch {
          /* not written yet */
        }
      }
      if (newest) (o.seen ??= {})[m[1]!] = new Date(newest).toISOString();
    }
  }
  return o;
}

/** A turn ended (stop, crash, restart): its agents are no longer running. */
export function endLanes(lanes: Lane[], at: string): boolean {
  let changed = false;
  for (const l of lanes) {
    if (l.state !== 'running') continue;
    stop(l, at);
    changed = true;
  }
  return changed;
}

/** Disk lanes first (they carry their own times), then the live ones, all by start. */
export function allLanes(disk: Lane[], live: Lane[] = []): Lane[] {
  return [...disk, ...live.map((l) => ({ ...l }))].sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));
}
