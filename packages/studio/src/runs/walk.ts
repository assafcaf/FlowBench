/**
 * The platform's engine driving a run (docs/engine.md): one drive per run walks the plan
 * (drive.ts), answers reach the walk or the agent's own session, Retry on a halt, and messages
 * straight to an agent.
 */
import { existsSync } from 'node:fs';
import { runPlan, resolveTargets } from '@flowbench/core';
import type { AgentSpec } from '../agents.js';
import { agentOf } from '../agents.js';
import { runAgent, voiceOf } from './agent-turn.js';
import { fbMessage, NEEDS_CLAUDE, RunError } from './common.js';
import { isOpen } from './derive.js';
import { drive } from './drive.js';
import { adoptLegacyCopy } from './engine.js';
import { engineIO, engineOf, forgetKeys, milestone } from './engine-io.js';
import { dirOf } from './files.js';
import { git } from './git.js';
import { pinnedDefinition, renderProtocol } from './protocol.js';
import { needsProblem, repoSettings } from './needs.js';
import { newLive, type Live, type RunCtx } from './records.js';
import type { RunRecord } from './types.js';
import type { WorkflowFile } from '@flowbench/schema';

/** Whether a halt at `key` lies in the copy a waiter names (`<copies key>.<n>|<copy>`): the copy's own
 *  step, or any key of it (`<wf>.<copy>.<step>`, a copy it starts: `<wf>.<copy>-<m>.<step>`). */
export function inCopy(key: string, waiter: string): boolean {
  const [own, copy] = waiter.split('|');
  if (key === own) return true;
  const seg = key.split('.')[1];
  return !!copy && !!seg && (seg === copy || seg.startsWith(`${copy}-`));
}

export const keyOfLane = (r: RunRecord, lane: string): string | undefined => Object.entries(r.engine?.agents ?? {}).find(([, a]) => a.lane === lane)?.[0];

export function createEngineDriver(ctx: RunCtx) {
  const { o, fb, lives, asides, now, rec, save, line, refresh, state } = ctx;

  /** Start the engine's walk of `rid` (one per run). `before` runs once it may start. */
  function startDrive(rid: string, before?: (r: RunRecord) => void): Live {
    const r = rec(rid);
    if (lives.has(rid)) throw new RunError(409, 'This run is working already.');
    const agent = agentOf(r.agent);
    if (!agent?.step) throw new RunError(400, NEEDS_CLAUDE);
    globalThis.__flowbenchBusy = (globalThis.__flowbenchBusy ?? 0) + 1;
    before?.(r);
    r.turn = { startedAt: now(), pid: process.pid };
    delete r.note;
    save(r);
    const live: Live = newLive();
    lives.set(rid, live);
    live.finished = runDrive(rid, agent, live).finally(() => {
      lives.delete(rid);
      globalThis.__flowbenchBusy = Math.max(0, (globalThis.__flowbenchBusy ?? 1) - 1);
      // an answer came that the walk was not waiting for: walk again
      if (live.engine.again && !live.abort.signal.aborted) {
        try {
          startDrive(rid);
        } catch {
          /* the run went on another way */
        }
      }
    });
    void refresh(rid).catch(() => undefined);
    return live;
  }

  /** Walk again: a drive that runs takes it on its next pass, else a new drive starts. */
  function kick(rid: string): void {
    const live = lives.get(rid);
    if (live?.engine) live.engine.again = true;
    else if (!live) startDrive(rid);
  }

  async function runDrive(rid: string, agent: AgentSpec, live: Live): Promise<void> {
    const r = rec(rid);
    const timer = setInterval(() => void refresh(rid).catch(() => undefined), o.refreshMs ?? 3000);
    try {
      // from the repo: fb.sh makes a removed run worktree again there
      const rs = await fb(r.folder, ['run-start', r.command, '--resume', r.runId]);
      if (rs.code !== 0 || !/^RESUME \S+/m.test(rs.stdout)) {
        const x = rec(rid);
        x.note = fbMessage(rs.stderr) || fbMessage(rs.stdout) || 'The run could not be resumed.';
        save(x);
        line(rid, { kind: 'notice', text: x.note });
        return;
      }
      const co = dirOf(rec(rid));
      if (co !== r.folder && existsSync(co)) {
        try {
          adoptLegacyCopy(co);
        } catch {
          /* the dressed copy runs as it is */
        }
        try {
          renderProtocol(r.folder, co, r.runId);
        } catch {
          /* the dressed text stays */
        }
      }
      const def = pinnedDefinition(r.folder, r.runId);
      const planned = def === undefined ? undefined : runPlan(def, { targets: resolveTargets(def as Parameters<typeof resolveTargets>[0]).map((t) => t.id) });
      if (!planned?.ok) {
        const x = rec(rid);
        x.note = 'This app cannot walk this run: its workflow definition is missing or does not compile.';
        save(x);
        line(rid, { kind: 'notice', text: x.note });
        return;
      }
      // a station's need the repo left open or picked wrong: say so before anything runs
      const problem = needsProblem(def as WorkflowFile, repoSettings([co, r.folder]));
      if (problem) {
        const x = rec(rid);
        x.note = problem;
        save(x);
        line(rid, { kind: 'notice', text: problem });
        return;
      }
      const out = await drive(engineIO(ctx, rid, live, planned.plan, (c) => runAgent(ctx, rid, agent, live, c)));
      if (out.k === 'stopped' && !live.abort.signal.aborted) line(rid, { kind: 'notice', text: 'The run stopped.' });
    } catch (e) {
      const x = rec(rid);
      x.note = (e as Error).message;
      save(x);
      line(rid, { kind: 'notice', text: x.note });
    } finally {
      clearInterval(timer);
      for (const res of live.resolvers.values()) res(undefined);
      const x = rec(rid);
      for (const i of x.items) if (i.kind === 'permission' && isOpen(i) && [...live.acp.values()].includes(i.id)) i.expired = true;
      delete x.turn;
      if (x.lanes) {
        // a lane that waits on its question keeps waiting; the rest that still ran were stopped
        for (const l of x.lanes) if (l.state === 'running' && l.id.startsWith('e-')) {
          l.state = 'failed';
          l.endedAt = now();
          l.result = 'Stopped before it ended';
          delete l.now;
        }
      }
      save(x);
    }
    await refresh(rid).catch(() => undefined);
  }

  /** An answer to an engine agent's own question: straight into its session (the drive waits for it, or the next one sends it). */
  function answerAgent(rid: string, key: string, text: string): void {
    const x = rec(rid);
    const a = x.engine?.agents[key];
    if (a) delete a.asked;
    const live = lives.get(rid);
    const w = live?.engine.waits.get(`ask:${key}`);
    if (w) {
      save(x);
      live!.engine.waits.delete(`ask:${key}`);
      w(text);
      return;
    }
    if (a) a.answer = text;
    save(x);
    kick(rid);
  }

  /** A gate answered on an engine run: recorded now (fb.sh gate), then the walk takes its route. */
  async function answerGate(rid: string, key: string, decision: string, comment: string | undefined): Promise<void> {
    const r = rec(rid);
    const res = await state(r, ['gate', r.runId, key, decision, ...(comment ? [comment] : [])]);
    if (res.code !== 0) throw new RunError(409, fbMessage(res.stderr) || 'The answer could not be recorded.', res.stderr);
    line(rid, { ...milestone(['gate', r.runId, key, decision, ...(comment ? [comment] : [])]), ok: true });
    const live = lives.get(rid);
    const w = live?.engine.waits.get(`gate:${key}`);
    if (w) {
      live!.engine.waits.delete(`gate:${key}`);
      w(true);
      return;
    }
    kick(rid);
  }

  /** Retry on a halt of an engine run: an exhausted loop gets a fresh budget, anything else runs its step again. */
  async function retryHalt(rid: string, key: string, note: string | undefined): Promise<void> {
    const r = rec(rid);
    const e = engineOf(r);
    const h = e.halts[key];
    if (h?.loop) {
      await state(r, ['reset-loop', r.runId, h.loop.key, key]);
      const res = await state(r, ['attempt', r.runId, h.loop.key, String(h.loop.max), ...h.loop.resets]);
      line(rid, { ...milestone(['attempt', r.runId, h.loop.key, String(h.loop.max), ...h.loop.resets]), ok: res.code === 0 });
      // one more try from the loop's target, as a send-back starts it: new sessions, the loop's feedback
      if (res.code === 0) forgetKeys(rec(rid), h.loop.resets);
    } else {
      const res = await state(r, ['step', r.runId, key, 'start']);
      if (res.code !== 0) throw new RunError(409, fbMessage(res.stderr) || 'The run could not be retried.', res.stderr);
      // a merge conflict: that work again, from the run branch as it is now, unless a person merged it meanwhile
      const redo = (h?.redo ?? []).filter((k) => !mergedIn(r, e.agents[k]?.branch));
      for (const k of redo) if (k !== key) await state(r, ['step', r.runId, k, 'start']);
      if (redo.length) forgetKeys(rec(rid), redo);
    }
    const x = rec(rid);
    const ex = engineOf(x);
    delete ex.halts[key];
    if (note) (ex.notes ??= {})[h?.inst ?? key] = note;
    save(x);
    // a copy that halted waits for this while the run's other copies work: it goes on beside them
    const waits = lives.get(rid)?.engine.waits;
    const w = [...(waits?.keys() ?? [])].filter((k) => k.startsWith('retry:') && inCopy(key, k.slice(6))).sort((a, b) => b.length - a.length)[0];
    if (w) {
      const go = waits!.get(w)!;
      waits!.delete(w);
      go(true);
      return;
    }
    kick(rid);
  }

  /**
   * A message to one agent of an engine run, at any time, in the person's own words. Working: it
   * goes into its running turn. Waiting on its question: it is the answer. Otherwise its session
   * takes it as a turn of its own (the run's state does not move; a halt's Retry moves it on).
   */
  async function messageAgent(rid: string, text: string, laneArg: string | undefined, nowArg: unknown): Promise<'sent' | 'delivered' | 'queued' | 'interrupted'> {
    const r = rec(rid);
    const live = lives.get(rid);
    let key = laneArg ? keyOfLane(r, laneArg) : undefined;
    if (laneArg && !key) throw new RunError(404, 'That agent is not in this run.');
    if (!key) {
      // to "the run": the one agent that works or waits now, when there is exactly one
      const busy = Object.entries(r.engine?.agents ?? {}).filter(([k, a]) => live?.engine.running.has(k) || a.asked);
      if (busy.length !== 1) throw new RunError(400, busy.length ? 'Several agents work now: choose who to write to.' : 'No agent works right now: choose who to write to.');
      key = busy[0]![0];
    }
    const a = r.engine!.agents[key]!;
    const by = voiceOf(key, a);
    const steer = live?.engine.steers.get(a.lane);
    if (steer && nowArg !== true) {
      let took: 'injected' | 'idle' | 'unknown';
      try {
        took = await steer(text); // the person's words as typed, nothing around them
      } catch {
        // it may have reached the agent before the error: never send it twice, say so instead
        took = 'unknown';
      }
      if (took !== 'idle') {
        line(rid, { kind: 'you', text, lane: a.lane, by });
        if (took === 'unknown') line(rid, { kind: 'notice', text: `Delivery to ${by} not confirmed. If it does not answer, send it again.`, lane: a.lane });
        return 'delivered';
      }
    }
    if (a.asked) {
      const it = r.items.find((i) => i.id === a.asked!.item);
      if (it && isOpen(it)) it.answered = { answer: 'reply', label: 'Send', comment: text, at: now(), by: 'you' };
      save(r);
      line(rid, { kind: 'you', text, lane: a.lane, by });
      answerAgent(rid, key, text);
      return 'sent';
    }
    if (live?.engine.running.has(key)) throw new RunError(409, `${by} is in the middle of a turn and cannot take a message now. Try again in a moment.`);
    if (!a.sessionId || !a.sessionKey) throw new RunError(409, `${by} has no session yet.`);
    const agent = agentOf(r.agent);
    if (!agent?.step) throw new RunError(400, NEEDS_CLAUDE);
    const k = `${rid}:${key}`;
    if (asides.has(k)) throw new RunError(409, `${by} is answering your last message.`);
    const side: Live = live ?? newLive();
    const p = runAgent(ctx, rid, agent, side, { key, step: a.step, agent: a.agent, prompt: a.prompt ?? '', ...(a.item !== undefined ? { item: a.item } : {}), fresh: false, say: text, aside: true })
      .catch(() => undefined)
      .finally(() => asides.delete(k));
    asides.set(k, p);
    return 'sent';
  }

  return { startDrive, kick, answerAgent, answerGate, retryHalt, messageAgent };
}

/** A branch already merged into the run's checkout (a person merged it by hand). */
function mergedIn(r: RunRecord, branch: string | undefined): boolean {
  if (!branch) return false;
  return git(dirOf(r), ['merge-base', '--is-ancestor', branch, 'HEAD']).code === 0;
}
