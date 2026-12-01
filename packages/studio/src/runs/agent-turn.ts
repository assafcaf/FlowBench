/**
 * One agent step's own session (docs/engine.md §3): a turn of an agent instance, its words and
 * tools on its lane, its permissions on its own cards, and steering while it works.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { runAcpTurn, type PermissionEvent } from '../acp.js';
import type { AgentSpec } from '../agents.js';
import type { StudioEvent } from '../events.js';
import { askedLine, oneLine } from './activity.js';
import { isOpen, itemId, sortItems } from './derive.js';
import { parseReport, type AgentCall, type AgentEnd } from './drive.js';
import { engineOf, laneOfKey } from './engine-io.js';
import { dirOf } from './files.js';
import type { Live, RunCtx } from './records.js';
import type { EngineAgent, NeedsItem } from './types.js';

/** What an agent step's session is told about how it runs (the app's engine starts it). */
export const AGENT_INSTRUCTIONS = [
  'You run one step of a FlowBench workflow run; the FlowBench app started this session for you. Your prompt names your job file: read it first and do only that job.',
  'The person can follow your work and may write to you directly, also while you work: answer them in a sentence or two, then carry on.',
  'When you need the person to decide or confirm something, ask as your job file says (its REPORT … ASK line) and end your turn: their answer comes as your next message, word for word.',
  'End every turn that finishes, asks or gives up with your REPORT line, as your job file says.',
].join('\n');

/** Where the run's files are, for an agent that works in a worktree: its job file names them relative to the main checkout. */
export const RUN_FILES = (runId: string, dir: string): string =>
  `Run files: a path \`.work/runs/${runId}/…\` in your job file is in the repo's main checkout, at ${dir}. Use that folder wherever your job file names a run file (reading it, or writing it when the job file gives no other way); your working folder has no copy.`;

/** What a working agent is given when the person writes to it mid-turn. */
export const STEER_WORDS = (text: string): string => `The person writes to you: "${text}"\nAnswer them now in a few sentences, then carry on with what you were doing. It does not answer a question you asked with your REPORT line unless it says so.`;

/** "owner · 2" for an item, else the agent's name. */
export const voiceOf = (key: string, a: EngineAgent) => (a.item !== undefined && /\.\d+$/.test(key) ? `${a.agent} · ${key.split('.').pop()}` : a.agent);

/**
 * One turn of an agent instance's own session: a new session with its prompt, or the session
 * continued with what it is told (an answer, a nudge, a retry note). Its words and tools are its
 * lane's lines; it can be steered while it works; it asks permission on its own card.
 */
export async function runAgent(ctx: RunCtx, rid: string, agent: AgentSpec, live: Live, c: AgentCall & { aside?: true }): Promise<AgentEnd> {
  const { o, lastEvent, now, rec, save, line, refresh } = ctx;
  const el = live.engine;
  const x = rec(rid);
  const e = engineOf(x);
  const prev = e.agents[c.key];
  const a: EngineAgent = (e.agents[c.key] = { ...(prev ?? {}), lane: laneOfKey(c.key), agent: c.agent, step: c.step, ...(c.item !== undefined ? { item: c.item } : {}) });
  if (c.fresh) {
    delete a.sessionId;
    delete a.sessionKey;
    delete a.asked;
  }
  if (c.cwd) a.cwd = c.cwd;
  if (c.prompt) a.prompt = c.prompt;
  delete a.asked;
  const by = voiceOf(c.key, a);
  x.lanes ??= [];
  let lane = x.lanes.find((l) => l.id === a.lane);
  /** A turn the person asked for outside the walk: the lane goes back to what it was. */
  const before = c.aside && lane ? { state: lane.state, ...(lane.result ? { result: lane.result } : {}), ...(lane.endedAt ? { endedAt: lane.endedAt } : {}) } : undefined;
  const at = now();
  if (!lane || c.fresh) {
    if (lane) x.lanes.splice(x.lanes.indexOf(lane), 1);
    lane = { id: a.lane, key: c.key, kind: 'agent', who: c.agent, ...(c.item !== undefined ? { title: askedLine(c.item) } : { title: c.step }), state: 'running', startedAt: at, seenAt: at, tools: 0 };
    x.lanes.push(lane);
    line(rid, { kind: 'tool', text: `${c.agent}: ${c.step}${c.item !== undefined && /\.\d+$/.test(c.key) ? ` · ${c.key.split('.').pop()}` : ''}`, ok: true, tool: 'Agent', opens: a.lane });
  } else {
    lane.state = 'running';
    delete lane.endedAt;
    delete lane.result;
    lane.seenAt = at;
  }
  save(x);
  void refresh(rid).catch(() => undefined);
  const cwd = a.cwd && existsSync(a.cwd) ? a.cwd : dirOf(x);
  // the run folder lives in the repo's main checkout, not under a run's or a step's own worktree
  const runFiles = join(x.folder, '.work', 'runs', x.runId);
  const where = cwd !== x.folder ? `\n${RUN_FILES(x.runId, runFiles)}` : '';
  const text = c.fresh || !a.sessionId ? `${c.prompt}${where}` : (c.say ?? 'Carry on.');
  // An aside's message is recorded here; an answer was recorded when you sent it (walk.ts, manager.ts), so never twice.
  if (c.aside && !c.fresh && c.say !== undefined && a.sessionId) line(rid, { kind: 'you', text: c.say, lane: a.lane, by });
  let turnText = '';
  /** What it said since its last tool call: at the end of a turn, its last message (an answer, a question). */
  let lastSaid = '';
  let thinking = '';
  let buf = '';
  let brk = false;
  let done: Extract<StudioEvent, { type: 'done' }> | undefined;
  const flushThought = () => {
    const t = thinking.trim();
    thinking = '';
    if (t) line(rid, { kind: 'thought', text: t, lane: a.lane, by });
  };
  const flush = () => {
    flushThought();
    const t = buf.trim();
    buf = '';
    if (t) line(rid, { kind: 'text', text: t, lane: a.lane, by });
  };
  const touch = (now2?: string) => {
    const y = rec(rid);
    const l = y.lanes?.find((q) => q.id === a.lane);
    if (!l) return;
    l.seenAt = now();
    if (now2) l.now = oneLine(now2);
    if (!live.activity) {
      live.activity = setTimeout(() => {
        live.activity = undefined;
        try {
          save(rec(rid));
        } catch {
          return; // the run was deleted meanwhile
        }
        void refresh(rid).catch(() => undefined);
      }, 800);
    }
  };
  const emit = (ev: StudioEvent) => {
    lastEvent.set(rid, now());
    switch (ev.type) {
      case 'text':
        flushThought();
        if (brk && buf && !/\s$/.test(buf)) buf += '\n\n';
        brk = false;
        buf += ev.text;
        if (!ev.parent) {
          turnText += ev.text;
          lastSaid += ev.text;
        }
        touch();
        return;
      case 'thought':
        if (ev.parent) return; // a subagent's reasoning stays with it
        if (buf.trim()) flush();
        thinking += ev.text;
        touch();
        return;
      case 'plan': {
        const y = rec(rid);
        const l = y.lanes?.find((q) => q.id === a.lane);
        if (l) {
          if (ev.entries.length) l.plan = ev.entries;
          else delete l.plan;
        }
        touch();
        return;
      }
      case 'call':
        brk = true;
        if (ev.status === 'running') touch(ev.title);
        return;
      case 'tool': {
        flush();
        brk = true;
        turnText += '\n';
        if (!ev.parent) lastSaid = '';
        line(rid, { kind: 'tool', text: ev.name, ok: ev.ok, ...(ev.tool ? { tool: ev.tool } : {}), ...(ev.kind ? { act: ev.kind } : {}), ...(ev.paths?.length ? { paths: ev.paths } : {}), ...(ev.ok === false && ev.error && ev.error !== 'failed' ? { error: ev.error } : {}), lane: a.lane, by });
        const y = rec(rid);
        const l = y.lanes?.find((q) => q.id === a.lane);
        if (l && !ev.parent) l.tools = (l.tools ?? 0) + 1;
        touch(ev.name);
        return;
      }
      case 'session': {
        const y = rec(rid);
        const b = engineOf(y).agents[c.key];
        if (b) {
          b.sessionId = ev.id;
          b.sessionKey = { agent: ev.agent, ...(ev.model ? { model: ev.model } : {}), cwd: ev.cwd, instructions: ev.instructions };
          save(y);
        }
        return;
      }
      case 'notice':
        flush();
        line(rid, { kind: 'notice', text: ev.text, lane: a.lane, by });
        return;
      case 'permission': {
        flush();
        const p = ev as PermissionEvent;
        const y = rec(rid);
        const since = now();
        const n = y.items.filter((i) => i.kind === 'permission').length + 1;
        const item: NeedsItem = {
          id: itemId(rid, 'permission', n, since),
          rid,
          kind: 'permission',
          asks: by,
          lane: a.lane,
          step: c.step,
          question: `Allow ${p.title}?`,
          answers: p.options.map((op) => ({ id: op.optionId, label: op.name, kind: op.kind })),
          show: [],
          tool: { title: p.title, ...(p.kind ? { kind: p.kind } : {}), ...(p.detail ? { detail: p.detail } : {}) },
          since,
        };
        live.acp.set(p.id, item.id);
        y.items = sortItems([...y.items, item]);
        save(y);
        void refresh(rid).catch(() => undefined);
        return;
      }
      case 'permission-done': {
        const y = rec(rid);
        const id = live.acp.get(ev.id);
        const it = y.items.find((i) => i.id === id);
        if (it && isOpen(it) && !ev.optionId) {
          it.expired = true;
          save(y);
        }
        return;
      }
      case 'done': {
        flush();
        done = ev;
        const y = rec(rid);
        if (ev.costUsd !== undefined) y.costUsd = (y.costUsd ?? 0) + ev.costUsd;
        save(y);
        if (ev.error && ev.error !== 'Stopped.') line(rid, { kind: 'notice', text: ev.error, lane: a.lane, by });
        return;
      }
      default:
        return;
    }
  };
  el.running.add(c.key);
  try {
    await runAcpTurn({
      agent,
      cwd,
      readDirs: [...new Set([cwd, dirOf(x), x.folder])],
      instructions: AGENT_INSTRUCTIONS,
      prompt: [{ type: 'text', text }],
      ...(!c.fresh && a.sessionId && a.sessionKey ? { resume: { sessionId: a.sessionId, key: a.sessionKey }, ...(a.prompt ? { freshPrompt: [{ type: 'text' as const, text: `${a.prompt}${where}\n\n${text}` }] } : {}) } : {}),
      sessionMeta: agent.stepMeta!(c.agent),
      permissions: 'ask',
      emit,
      turnId: randomBytes(4).toString('hex'),
      askPermission: (acpId) =>
        new Promise((resolve) => {
          const id = live.acp.get(acpId);
          if (!id) return resolve(undefined);
          live.resolvers.set(id, (v) => {
            live.resolvers.delete(id);
            resolve(v);
          });
        }),
      signal: live.abort.signal,
      onSteer: (st) => {
        if (st) el.steers.set(a.lane, st);
        else el.steers.delete(a.lane);
      },
      ...(o.connect ? { connect: o.connect } : {}),
    });
  } finally {
    el.running.delete(c.key);
    el.steers.delete(a.lane);
    flush();
  }
  const stopped = live.abort.signal.aborted || done?.error === 'Stopped.';
  const rep = parseReport(turnText);
  const y = rec(rid);
  const l = y.lanes?.find((q) => q.id === a.lane);
  if (l && before) {
    l.seenAt = now();
    delete l.now;
    l.state = before.state;
    if (before.result) l.result = before.result;
    if (before.endedAt) l.endedAt = before.endedAt;
  } else if (l) {
    l.seenAt = now();
    delete l.now;
    if (stopped) {
      l.state = 'failed';
      l.endedAt = now();
      l.result = 'Stopped before it ended';
    } else if (rep) {
      l.result = oneLine(`${rep.word}${rep.rest ? ` ${rep.rest}` : ''}`);
      l.state = rep.word === 'DONE' ? 'done' : rep.word === 'ASK' ? 'waiting' : 'failed';
      if (rep.word !== 'ASK') l.endedAt = now();
    }
  }
  save(y);
  void refresh(rid).catch(() => undefined);
  return { text: turnText, ...(lastSaid.trim() ? { last: lastSaid.trim() } : {}), ...(rep ? { report: rep } : {}), ...(stopped ? { stopped: true } : {}), ...(done && !done.ok && done.error ? { error: done.error } : {}) };
}
