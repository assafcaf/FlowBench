/**
 * The engine's way into the app (drive.ts `DriveIO`): fb.sh calls in the run's voice, the run
 * record's agent sessions, answers and halts, files of the run, and the git worktree an agent
 * instance works in.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { RunPlan } from '@flowbench/core';
import { oneLine } from './activity.js';
import { branchInLog, lastLine, RunError } from './common.js';
import { isOpen, itemId, sortItems } from './derive.js';
import type { AgentCall, AgentEnd, DriveIO } from './drive.js';
import { parseState, readDisk, runDirOf, type FbOptions } from './fb.js';
import { dirOf, fbAt } from './files.js';
import { git, gitInfo } from './git.js';
import { renderProtocol } from './protocol.js';
import { STATE_VERBS } from './state.js';
import type { Live, RunCtx } from './records.js';
import type { EngineRecord, NeedsItem, RunRecord, TranscriptLine } from './types.js';

/** Moves whose first word after the run id is not a state key. */
const KEYLESS = new Set(['commit', 'integrate', 'abandon']);

/** fb.sh moves that write the run checkout's git (its index, its branch): one at a time per repo,
 *  or parallel copies (a Retry of several halts at once) collide on git's lock. */
const GIT_MOVES = new Set(['commit', 'integrate', 'gather']);
const gitQueue = new Map<string, Promise<unknown>>();
export function oneAtATime<T>(where: string, f: () => Promise<T>): Promise<T> {
  const before = gitQueue.get(where) ?? Promise.resolve();
  const mine = before.then(f, f);
  const tail = mine.then(
    () => undefined,
    () => undefined,
  );
  gitQueue.set(where, tail);
  void tail.then(() => {
    if (gitQueue.get(where) === tail) gitQueue.delete(where);
  });
  return mine;
}

/**
 * A move of the engine on the run's state (`<verb> <run> [<key>] <fields…>`, the fb.sh contract's
 * words) as a structured transcript line: the run page reads it as a milestone (apps/web readable.ts).
 */
export function milestone(args: string[]): Pick<TranscriptLine, 'kind' | 'text' | 'verb' | 'key' | 'fields'> {
  const [verb = '', , ...rest] = args;
  const key = KEYLESS.has(verb) ? undefined : rest.shift();
  const shown = [verb, ...(key ? [key] : []), ...rest].map((a) => (/^[\w./:=,-]+$/.test(a) ? a : `"${a.replace(/"/g, "'")}"`)).join(' ');
  return { kind: 'milestone', text: shown, verb, ...(key ? { key } : {}), ...(rest.length ? { fields: rest } : {}) };
}

export const engineOf = (r: RunRecord): EngineRecord => (r.engine ??= { agents: {}, halts: {} });
export const laneOfKey = (key: string) => `e-${key}`;

/** The git worktree an agent instance works in: `.work/wt/<run>/<key>-<seq>` on its own branch, from the run branch. */
export function instanceWorktree(ctx: RunCtx, rid: string, key: string): { dir: string; branch: string } {
  const r = ctx.rec(rid);
  const co = dirOf(r);
  const base = join(r.folder, '.work', 'wt', r.runId);
  mkdirSync(base, { recursive: true });
  let seq = 1;
  while (existsSync(join(base, `${key}-${seq}`))) seq++;
  const dir = join(base, `${key}-${seq}`);
  const branch = `flowbench/${r.runId}-${key}-${seq}`;
  const res = git(co, ['worktree', 'add', '-b', branch, dir, 'HEAD']);
  if (res.code !== 0) throw new RunError(409, `Could not make a worktree for ${key}: ${lastLine(res.stderr) || lastLine(res.stdout)}`.trim());
  try {
    // its agent file as the engine has it (the workflow's own words), never as dressed
    renderProtocol(r.folder, dir, r.runId);
  } catch {
    /* the dressed text stays */
  }
  const x = ctx.rec(rid);
  const a = (engineOf(x).agents[key] ??= { lane: laneOfKey(key), agent: '', step: '' });
  a.cwd = dir;
  a.branch = branch;
  ctx.save(x);
  return { dir, branch };
}

/**
 * Commit everything an agent left in its worktree (the engine never asks an agent to commit) and
 * say which branch it is on. Run files are git-ignored (`.work/`), the app's rendered text is
 * skip-worktree: neither is committed.
 */
export function commitAll(dir: string, message: string): string | undefined {
  git(dir, ['add', '-A']);
  if (git(dir, ['diff', '--cached', '--quiet']).code !== 0) {
    if (git(dir, ['commit', '-q', '-m', message]).code !== 0) git(dir, ['-c', 'user.name=FlowBench', '-c', 'user.email=flowbench@localhost', 'commit', '-q', '-m', message]);
  }
  const b = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  return b && b !== 'HEAD' ? b : undefined;
}

/** A file as it is (mtime, content hash); undefined when it is not there or empty. */
export function stamp(abs: string): { m: number; h: string } | undefined {
  try {
    const st = statSync(abs);
    if (!st.isFile() || st.size === 0) return undefined;
    return { m: st.mtimeMs, h: createHash('sha1').update(readFileSync(abs)).digest('hex') };
  } catch {
    return undefined;
  }
}

/**
 * Whether an output was not written this try: not there or empty, or unchanged since the try
 * began (`was`; null = it was not there). A file a checkout brought in, or the last try left, is
 * not this try's work, however new its mtime. Records from before `was` compare mtimes with `since`.
 */
export function unwritten(cur: { m: number; h: string } | undefined, was: { m: number; h: string } | null | undefined, since = 0): boolean {
  if (!cur) return true;
  if (was === undefined) return cur.m < since;
  return !!was && was.h === cur.h && cur.m <= was.m;
}

/** The DriveIO of one drive of `rid`: `plan` is its run plan, `agent` runs one agent instance's turn. */
export function engineIO(ctx: RunCtx, rid: string, live: Live, plan: RunPlan, agent: (c: AgentCall) => Promise<AgentEnd>): DriveIO {
  const { fb, now, rec, save, line, refresh, state } = ctx;
  const el = live.engine;
  const r = rec(rid);
  const co = dirOf(r);
  const at = fbAt(rec(rid));
  const runDir = runDirOf(r.folder, r.runId);
  /** Where an output path is: run files in the main checkout, the rest where the agent works. */
  const where = (a: { cwd?: string } | undefined, p: string) => (/^\.work[\\/]runs[\\/]/.test(p) ? join(r.folder, p) : join(a?.cwd && existsSync(a.cwd) ? a.cwd : co, p));
  /** One move: a state command in-process (state.ts), anything else through fb.sh; each move but
   *  the housekeeping ones is a milestone line, the way the run page tells a run's story. */
  const call = async (args: string[], stdin?: string, opts?: FbOptions) => {
    const res = STATE_VERBS.has(args[0]!) ? await state(r, args, stdin) : GIT_MOVES.has(args[0]!) ? await oneAtATime(r.folder, () => fb(at, args, stdin, opts)) : await fb(at, args, stdin, opts);
    if (!['state', 'log', 'next-path', 'feedback', 'config'].includes(args[0]!)) line(rid, { ...milestone(args), ok: res.code === 0, ...(res.code !== 0 ? { error: lastLine(res.stderr) || `exit ${res.code}` } : {}) });
    return res;
  };
  const io: DriveIO = {
    runId: r.runId,
    plan,
    workflow: r.workflowId,
    signal: live.abort.signal,
    fb: call,
    state: async () => {
      const st = await state(r, ['state', r.runId]);
      return parseState(st.code === 0 ? st.stdout : '');
    },
    loopTarget: (loop) => {
      try {
        return readFileSync(join(runDir, 'loops', `${loop}.target`), 'utf8').trim() || undefined;
      } catch {
        return undefined;
      }
    },
    read: (path) => {
      const bases = /^\.work[\\/]runs[\\/]/.test(path) ? [r.folder, co] : [co, r.folder];
      for (const b of bases) {
        try {
          return readFileSync(join(b, path), 'utf8');
        } catch {
          /* not there */
        }
      }
      return undefined;
    },
    copy: (from, to) => {
      const text = io.read(from);
      if (text !== undefined) io.write(to, text);
    },
    write: (to, text) => {
      const base = /^\.work[\\/]runs[\\/]/.test(to) ? r.folder : co;
      mkdirSync(dirname(join(base, to)), { recursive: true });
      writeFileSync(join(base, to), text);
    },
    worktree: (key) => instanceWorktree(ctx, rid, key),
    agent,
    hasSession: (key) => !!rec(rid).engine?.agents[key]?.sessionId,
    forget: (key) => {
      const x = rec(rid);
      if (forgetKeys(x, [key])) save(x);
    },
    takeAnswer: (key) => {
      const x = rec(rid);
      const a = x.engine?.agents[key];
      if (a?.answer === undefined) return undefined;
      const v = a.answer;
      delete a.answer;
      save(x);
      return v;
    },
    takeRetryNote: (key) => {
      const x = rec(rid);
      const v = x.engine?.notes?.[key];
      if (v === undefined) return undefined;
      delete x.engine!.notes![key];
      save(x);
      return v;
    },
    asked: (key) => rec(rid).engine?.agents[key]?.asked?.question,
    ask: (key, who, step, question) => {
      const x = rec(rid);
      const a = (engineOf(x).agents[key] ??= { lane: laneOfKey(key), agent: who, step });
      const open = a.asked && x.items.find((i) => i.id === a.asked!.item && isOpen(i));
      if (!open) {
        const since = now();
        const n = x.items.filter((i) => i.kind === 'question').length + 1;
        const item: NeedsItem = { id: itemId(rid, 'question', n, since), rid, kind: 'question', asks: who, lane: a.lane, step, question, answers: [{ id: 'reply', label: 'Send', needsComment: true }], show: [], since };
        x.items = sortItems([...x.items, item]);
        a.asked = { question, item: item.id };
        const lane = x.lanes?.find((l) => l.id === a.lane);
        if (lane) {
          lane.state = 'waiting';
          delete lane.now;
          lane.result = oneLine(`ASK ${question}`);
        }
        save(x);
        void refresh(rid).catch(() => undefined);
      }
      return new Promise<string>((resolve) => el.waits.set(`ask:${key}`, resolve as (v: unknown) => void));
    },
    gate: (key) => new Promise<true>((resolve) => el.waits.set(`gate:${key}`, resolve as (v: unknown) => void)),
    retried: (key) => new Promise<true>((resolve) => el.waits.set(`retry:${key}`, resolve as (v: unknown) => void)),
    unwait: (key) => {
      el.waits.delete(`ask:${key}`);
      el.waits.delete(`gate:${key}`);
      el.waits.delete(`retry:${key}`);
    },
    halted: (key, why) => {
      const x = rec(rid);
      engineOf(x).halts[key] = { ...(why.loop ? { loop: { key: why.loop.key, max: why.loop.max, resets: why.loop.resets } } : {}), ...(why.inst ? { inst: why.inst } : {}), ...(why.redo?.length ? { redo: why.redo } : {}) };
      save(x);
    },
    notice: (text) => line(rid, { kind: 'notice', text }),
    workState: () => {
      const x = rec(rid);
      const dir = dirOf(x);
      if (!existsSync(dir)) return { dirty: 0 };
      const dirty = gitInfo(dir).dirty.length;
      // the branch's first reflog entry is where the run began
      const b = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
      const from = b && b !== 'HEAD' ? git(dir, ['reflog', 'show', '--format=%H', b, '--']).stdout.trim().split('\n').filter(Boolean).at(-1) : undefined;
      if (!from) return { dirty };
      const n = Number(git(dir, ['rev-list', '--count', `${from}..HEAD`]).stdout.trim());
      return Number.isFinite(n) ? { commits: n, dirty } : { dirty };
    },
    branchOf: (key) => rec(rid).engine?.agents[key]?.branch ?? branchInLog(readDisk(r.folder, r.runId).log, key),
    setBranch: (key, branch) => {
      const x = rec(rid);
      const a = engineOf(x).agents[key];
      if (a) {
        a.branch = branch;
        save(x);
      }
    },
    runFiles: runDir,
    begin: (key, paths) => {
      const x = rec(rid);
      const a = (engineOf(x).agents[key] ??= { lane: laneOfKey(key), agent: '', step: '' });
      a.outs = Object.fromEntries(paths.map((p) => [p, stamp(where(a, p)) ?? null]));
      delete a.since;
      save(x);
    },
    missing: (key, paths, kept) => {
      const a = rec(rid).engine?.agents[key];
      const since = a?.since ? Date.parse(a.since) - 2000 : 0;
      return paths.filter((p) => {
        const cur = stamp(where(a, p));
        if (kept && cur) return false;
        return unwritten(cur, a?.outs && p in a.outs ? a.outs[p]! : undefined, since);
      });
    },
    cwdOf: (key) => {
      const d = rec(rid).engine?.agents[key]?.cwd;
      return d && existsSync(d) ? d : undefined;
    },
    commit: (key, message) => {
      const dir = rec(rid).engine?.agents[key]?.cwd;
      if (!dir || !existsSync(dir)) return undefined;
      return commitAll(dir, message);
    },
    settle: (key, st, result) => {
      const x = rec(rid);
      const a = x.engine?.agents[key];
      const lane = a && x.lanes?.find((l) => l.id === a.lane);
      if (!lane) return;
      lane.state = st;
      lane.result = oneLine(result) || (st === 'done' ? 'Done' : 'Stopped');
      lane.endedAt = now();
      delete lane.now;
      save(x);
      void refresh(rid).catch(() => undefined);
    },
  };
  return io;
}

/** A loop sends these keys back: their agents start a new session, from their brief, next time. */
export function forgetKeys(x: RunRecord, keys: string[]): boolean {
  const e = x.engine;
  if (!e) return false;
  let changed = false;
  for (const k of Object.keys(e.agents)) {
    if (!keys.some((key) => k === key || k.startsWith(`${key}.`))) continue;
    const a = e.agents[k]!;
    delete a.sessionId;
    delete a.sessionKey;
    delete a.asked;
    delete a.answer;
    delete a.branch;
    delete a.cwd;
    changed = true;
  }
  return changed;
}
