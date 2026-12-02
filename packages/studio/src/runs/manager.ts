/**
 * Runs from the app (design §3.5, docs/engine.md): the studio server's run manager. It wires the
 * parts together and answers the routes:
 *
 * - records.ts: the record cache, transcript lines, SSE, refresh and the run list;
 * - folders.ts: the folders a run may start in;
 * - lifecycle.ts: start, stop, resume, abandon, restart, delete;
 * - walk.ts + engine-io.ts + agent-turn.ts: the platform's engine walking a run (drive.ts);
 * - state.ts: the run's state (the run folder fb.sh keeps), in-process;
 * - files.ts: a run's files.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTalks } from './talks.js';
import { readDisk, runDirOf } from './fb.js';
import { reviewRun } from './review.js';
import { voiceOf } from './agent-turn.js';
import { branchInLog, hash6, INTERRUPTED, lockHarness, NEEDS_CLAUDE, NEEDS_DRESS, OLD_RUN, paramsFor, preflightArgs, ridOf, RunError, type LaunchMeta, type RecentStore, type RepoStore, type RunManagerOptions } from './common.js';
import { isOpen } from './derive.js';
import { attemptOf, dirOf, listFolder, listNow, MAX_FILE, MAX_LIST, runFile, runManifest, runWorktree, withMade } from './files.js';
import { createFolders } from './folders.js';
import { createLifecycle } from './lifecycle.js';
import { createRunCtx, listRuns, openIn, settle } from './records.js';
import { createEngineDriver, keyOfLane } from './walk.js';
import type { FolderInfo, RunEvent, RunRecord, RunReview, Talk, TranscriptLine, RunView } from './types.js';

export type { FolderInfo, LaunchMeta, RecentStore, RepoStore, RunManagerOptions };
export { attemptOf, branchInLog, dirOf, hash6, INTERRUPTED, listFolder, listNow, lockHarness, MAX_FILE, MAX_LIST, NEEDS_CLAUDE, NEEDS_DRESS, OLD_RUN, paramsFor, preflightArgs, ridOf, RunError, runManifest, runWorktree, withMade };

export function createRunManager(o: RunManagerOptions) {
  const ctx = createRunCtx(o);
  const { fb, lives, now, init, rec, save, line, refresh, send, store, streams, asides, busy, chains } = ctx;
  const { known, paths, folders } = createFolders(ctx);
  const { startDrive, answerAgent, answerGate, retryHalt, messageAgent } = createEngineDriver(ctx);
  const { hold, start, stop, resume, abandon, restart, planDelete, remove, adopt } = createLifecycle(ctx, {
    known,
    startDrive,
    talking: (rid) => talks.list(rid).some((t) => t.working),
  });

  async function view(rid: string): Promise<{ run: RunView; lines: TranscriptLine[]; earlier?: Record<string, number>; talks: Talk[] }> {
    rec(rid);
    const { lines, earlier } = store.voices(rid);
    return { run: await refresh(rid), lines, ...(Object.keys(earlier).length ? { earlier } : {}), talks: talks.list(rid) };
  }

  /**
   * A look back at the run (review.ts, docs/runs-review.md): what the platform ran against the
   * definition it is pinned to, each step as it ran, and what is worth a look. Read-only.
   */
  async function review(rid: string): Promise<RunReview> {
    const v = await refresh(rid);
    const r = rec(rid);
    const m = runManifest(r);
    if (!m) throw new RunError(409, 'The run’s workflow manifest is not there, so it cannot be reviewed.');
    const disk = readDisk(r.folder, r.runId);
    const feedback: Record<string, string> = {};
    const ldir = join(runDirOf(r.folder, r.runId), 'loops');
    if (existsSync(ldir)) for (const f of readdirSync(ldir)) if (f.endsWith('.feedback')) try {
      feedback[f.slice(0, -'.feedback'.length)] = readFileSync(join(ldir, f), 'utf8').slice(0, 4000);
    } catch {
      /* gone meanwhile */
    }
    return reviewRun({ rid, manifest: m, view: v, log: disk.log, lines: store.all(rid), ...(r.model ? { model: r.model } : {}), feedback, now: now() });
  }

  async function answer(rid: string, itemIdArg: string, ans: string, comment?: string): Promise<void> {
    const r = rec(rid);
    const it = r.items.find((i) => i.id === itemIdArg);
    if (!it || !isOpen(it)) throw new RunError(409, 'That question is no longer open.');
    const opt = it.answers.find((a) => a.id === ans);
    if (!opt) throw new RunError(400, `Answer with one of: ${it.answers.map((a) => a.label).join(', ')}.`);
    const text = typeof comment === 'string' ? comment.trim() : '';
    if (opt.needsComment && !text) throw new RunError(400, 'Say what must change.');
    const mark = (x: RunRecord) => {
      const i = x.items.find((y) => y.id === it.id)!;
      i.answered = { answer: opt.id, label: opt.label, ...(text ? { comment: text } : {}), at: now(), by: 'you' };
      save(x);
    };
    const you = it.kind === 'question' ? text : `${opt.id}${text ? `, '${text}'` : ''}`;

    if (it.kind === 'permission') {
      const live = lives.get(rid);
      const resolve = live?.resolvers.get(it.id);
      if (!resolve) {
        it.expired = true;
        save(r);
        void refresh(rid).catch(() => undefined);
        throw new RunError(409, 'That question is no longer open.');
      }
      mark(r);
      line(rid, { kind: 'you', text: opt.label });
      resolve(opt.id);
      await refresh(rid);
      return;
    }
    if (it.kind === 'halt' && opt.id === 'abandon') {
      await abandon(rid, text, (x) => mark(x));
      line(rid, { kind: 'you', text: you });
      return;
    }
    adopt(rid);
    // a gate is recorded and walked on, a halt retried, an agent's question answered in its own session
    if (it.kind === 'gate') {
      await answerGate(rid, it.key ?? '', opt.id, text || undefined);
      mark(rec(rid));
      line(rid, { kind: 'you', text: you });
    } else if (it.kind === 'halt') {
      await retryHalt(rid, it.key ?? '', text || undefined);
      mark(rec(rid));
      line(rid, { kind: 'you', text: you });
    } else {
      const key = it.lane ? keyOfLane(r, it.lane) : undefined;
      if (!key) throw new RunError(409, 'That question is no longer open.');
      mark(r);
      const a = r.engine!.agents[key]!;
      line(rid, { kind: 'you', text, lane: a.lane, by: voiceOf(key, a) });
      answerAgent(rid, key, text);
    }
    await refresh(rid);
  }

  /**
   * A message from the person to one agent of the run (its lane), or to "the run": the one agent
   * at work. It goes straight into that agent's session (walk.ts `messageAgent`).
   */
  async function message(rid: string, textArg: unknown, nowArg?: unknown, laneArg?: unknown): Promise<'sent' | 'delivered' | 'queued' | 'interrupted'> {
    const text = typeof textArg === 'string' ? textArg.trim() : '';
    if (!text) throw new RunError(400, 'Write a message.');
    const v = await refresh(rid);
    if (v.state === 'done' || v.state === 'failed' || v.state === 'abandoned') throw new RunError(409, 'The run is finished.');
    adopt(rid);
    return messageAgent(rid, text, typeof laneArg === 'string' && laneArg ? laneArg : undefined, nowArg);
  }

  /** A file inside the run's checkout as text, or a folder inside it as a listing (design §3.4). */
  const file = (rid: string, path: unknown) => runFile(rec(rid), path);

  const talks = createTalks({
    store,
    rec,
    save,
    refresh,
    send,
    lines: (rid) => store.lines(rid),
    answer,
    message: (rid, text) => message(rid, text),
    resume,
    ...(o.connect ? { connect: o.connect } : {}),
  });

  return {
    init,
    known,
    talks,
    hold,
    /** A launch or a run without its own worktree is working in the folder's checkout. */
    isBusy: (folder: string) => busy.has(folder),
    openIn: (folder: string) => openIn(ctx, folder),
    settle: () => settle(ctx),
    /** Send an event to every stream (launch progress). */
    broadcast: send,
    recents: o.recents,
    repos: o.repos,
    agent: o.agent,
    fb,
    paths,
    folders,
    list: (project?: string, q?: string) => listRuns(ctx, project, q),
    start,
    view,
    review,
    /** One voice's earlier lines, before the `have` latest the reader holds. */
    earlier: (rid: string, lane: string, have: number) => {
      rec(rid);
      return store.earlier(rid, lane, have);
    },
    answer,
    stop,
    resume,
    message,
    abandon,
    restart,
    /** A run's record (throws 404). */
    record: rec,
    /** A turn of the run is in flight. */
    working: (rid: string) => lives.has(rid),
    planDelete,
    remove,
    file,
    refresh,
    subscribe(fn: (e: RunEvent) => void): () => void {
      streams.add(fn);
      return () => streams.delete(fn);
    },
    /** Resolves when no turn is in flight (tests). */
    async idle(): Promise<void> {
      while (lives.size || talks.busy() || asides.size) await Promise.all([...[...lives.values()].map((l) => l.finished), talks.idle(), ...asides.values()]);
      await Promise.all([...chains.values()]);
    },
    busyCount: () => lives.size,
  };
}

export type RunManager = ReturnType<typeof createRunManager>;
