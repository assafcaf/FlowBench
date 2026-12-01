/**
 * Runs from the app (design §3.5, docs/engine.md): the studio server's run manager. It wires the
 * parts together and answers the routes:
 *
 * - records.ts: the record cache, transcript lines, SSE, refresh and the run list;
 * - folders.ts: the folders a run may start in;
 * - lifecycle.ts: start, stop, resume, abandon, restart, delete;
 * - walk.ts + engine-io.ts + agent-turn.ts: the platform's engine walking a run (drive.ts);
 * - orchestrator.ts: the old LLM orchestrator driver;
 * - files.ts: a run's files.
 */
import { createTalks } from './talks.js';
import { agentAsks, INSTRUCTIONS, LINE2, promptLine1, createOrchestrator } from './orchestrator.js';
import { AGENT_INSTRUCTIONS, RUN_FILES, STEER_WORDS, voiceOf } from './agent-turn.js';
import { branchInLog, hash6, INTERRUPTED, lockHarness, NEEDS_CLAUDE, paramsFor, preflightArgs, ridOf, RunError, useEngine, type LaunchMeta, type RecentStore, type RepoStore, type RunManagerOptions } from './common.js';
import { isOpen } from './derive.js';
import { attemptOf, dirOf, listFolder, listNow, MAX_FILE, MAX_LIST, runFile, runManifest, runWorktree, withMade } from './files.js';
import { createFolders } from './folders.js';
import { createLifecycle } from './lifecycle.js';
import { createRunCtx, listRuns, openIn, settle } from './records.js';
import { createEngineDriver, keyOfLane } from './walk.js';
import type { FolderInfo, RunEvent, RunRecord, Talk, TranscriptLine, RunView } from './types.js';

export type { FolderInfo, LaunchMeta, RecentStore, RepoStore, RunManagerOptions };
export { agentAsks, AGENT_INSTRUCTIONS, attemptOf, branchInLog, dirOf, hash6, INSTRUCTIONS, INTERRUPTED, LINE2, listFolder, listNow, lockHarness, MAX_FILE, MAX_LIST, NEEDS_CLAUDE, paramsFor, preflightArgs, promptLine1, ridOf, RUN_FILES, RunError, runManifest, runWorktree, STEER_WORDS, useEngine, withMade };

export function createRunManager(o: RunManagerOptions) {
  const ctx = createRunCtx(o);
  const { fb, lives, now, init, rec, save, line, refresh, send, store, streams, asides, busy, chains } = ctx;
  const { known, folders } = createFolders(ctx);
  const { startTurn, resumeLine } = createOrchestrator(ctx);
  const { startDrive, answerAgent, answerGate, retryHalt, messageAgent } = createEngineDriver(ctx);
  const { hold, start, stop, resume, abandon, restart, planDelete, remove } = createLifecycle(ctx, {
    known,
    startDrive,
    startTurn,
    resumeLine,
    talking: (rid) => talks.list(rid).some((t) => t.working),
  });

  async function view(rid: string): Promise<{ run: RunView; lines: TranscriptLine[]; earlier?: Record<string, number>; talks: Talk[] }> {
    rec(rid);
    const { lines, earlier } = store.voices(rid);
    return { run: await refresh(rid), lines, ...(Object.keys(earlier).length ? { earlier } : {}), talks: talks.list(rid) };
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
    if (r.driver === 'engine') {
      // no orchestrator: a gate is recorded and walked on, a halt retried, an agent's question answered in its own session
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
      return;
    }
    const line2 =
      it.kind === 'gate' ? LINE2.gate(it.key ?? '', opt.id, text || undefined) : it.kind === 'halt' ? LINE2.retry(it.key ?? '', text || undefined) : it.lane && it.asks ? LINE2.agentReply(it.asks, it.question, text) : LINE2.reply(text);
    const live = lives.get(rid);
    if (live) {
      // The turn that asked is still ending: the answer goes with the next turn, and stays in the
      // record until a turn carries it (so a failed start does not lose it).
      live.pending = line2;
      r.pending = line2;
      mark(r);
    } else startTurn(rid, line2, mark);
    line(rid, { kind: 'you', text: you });
    await refresh(rid);
  }

  /**
   * A message from the person to the run's orchestrator session, at any time. Idle (needs you,
   * stopped): it starts a turn now. Working: it goes into the running turn when the agent takes a
   * message mid-turn (the orchestrator answers, then carries on: `delivered`); otherwise it goes
   * with the next turn (kept in the record, so Stop or a restart does not lose it), or with `now`
   * the turn is cut short and the next one carries it (the session keeps its context either way).
   */
  async function message(rid: string, textArg: unknown, nowArg?: unknown, laneArg?: unknown): Promise<'sent' | 'delivered' | 'queued' | 'interrupted'> {
    const text = typeof textArg === 'string' ? textArg.trim() : '';
    if (!text) throw new RunError(400, 'Write a message.');
    const v = await refresh(rid);
    if (v.state === 'done' || v.state === 'failed' || v.state === 'abandoned') throw new RunError(409, 'The run is finished.');
    if (rec(rid).driver === 'engine') return messageAgent(rid, text, typeof laneArg === 'string' && laneArg ? laneArg : undefined, nowArg);
    const lane = typeof laneArg === 'string' && laneArg ? v.lanes?.find((l) => l.id === laneArg) : undefined;
    if (typeof laneArg === 'string' && laneArg && !lane) throw new RunError(404, 'That agent is not in this run.');
    const n = lane?.key.match(/\.(\d+)$/)?.[1];
    const who = lane ? (n ? `${lane.who} · ${n}` : lane.who) : undefined;
    const line2 = lane ? LINE2.messageAbout(text, who!, lane.title) : LINE2.message(text);
    const you = who ? `To ${who}: ${text}` : text;
    const live = lives.get(rid);
    if (live && nowArg !== true && live.steer) {
      try {
        if ((await live.steer(LINE2.steer(text, who, lane?.title))) === 'injected') {
          line(rid, { kind: 'you', text: you });
          return 'delivered';
        }
      } catch {
        /* not taken: it goes with the next turn */
      }
    }
    const now2 = lives.get(rid);
    if (now2) {
      now2.pending = now2.pending ? `${now2.pending}\n${line2}` : line2;
      const r = rec(rid);
      r.pending = now2.pending; // kept: if the turn is stopped, Resume sends it
      save(r);
      line(rid, { kind: 'you', text: you });
      if (nowArg === true) {
        now2.abort.abort();
        return 'interrupted';
      }
      return 'queued';
    }
    const r = rec(rid);
    startTurn(rid, r.pending ? `${r.pending}\n${line2}` : line2);
    line(rid, { kind: 'you', text: you });
    return 'sent';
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
    folders,
    list: (project?: string, q?: string) => listRuns(ctx, project, q),
    start,
    view,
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
