/**
 * One agent step's own session (docs/engine.md §3): a turn of an agent instance, its words and
 * tools on its lane, its permissions on its own cards, and steering while it works.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InitializeResponse } from '@agentclientprotocol/sdk';
import { stepTools, type Need } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { addTokens, runAcpTurn, type PermissionEvent } from '../acp.js';
import { acpServers, repoSettings } from './needs.js';
import { pinnedDefinition } from './protocol.js';
import type { AgentSpec, StepStart } from '../agents.js';
import type { StudioEvent } from '../events.js';
import { itemTitle, oneLine } from './activity.js';
import { isOpen, itemId, sortItems } from './derive.js';
import type { AgentCall, AgentEnd } from './drive.js';
import { engineOf, laneOfKey } from './engine-io.js';
import { dirOf } from './files.js';
import type { Live, RunCtx } from './records.js';
import type { EngineAgent, NeedsItem, RunRecord } from './types.js';

/** The servers a run's agent gets for its needs, from the run's pinned workflow and the repo's picks. */
function toolsFor(x: RunRecord, needs: Need[]) {
  const def = pinnedDefinition(x.folder, x.runId) as WorkflowFile | undefined;
  if (!def) throw new Error('This run has no workflow definition, so its plugins cannot be found.');
  const t = stepTools(def, { kind: 'agent', id: '', name: '', agent: '', task: '', needs: needs.map((n) => ({ capability: n.capability, optional: n.optional })) }, repoSettings([dirOf(x), x.folder]));
  const w = t.wrong[0];
  if (w) throw new Error(`This step needs a ${w.need}, and the repo picks "${w.value}" in .flowbench/config.env, which no plugin provides.`);
  const m = t.missing[0];
  if (m) throw new Error(`This step needs a ${m.capability}, and the repo has not picked one in .flowbench/config.env.`);
  return t.servers;
}

/**
 * How the run's agent `name` starts on `agent` in `cwd`: for a harness with no agent files of its
 * own, its definition from the exec layer the compiler emitted (`.flowbench/agents/<name>.md`).
 * A string says why it cannot start.
 */
export function stepStart(agent: AgentSpec, x: RunRecord, name: string, cwd: string, needs: boolean): StepStart | string {
  if (!agent.step) return `${agent.name} cannot run workflow steps yet.`;
  if (needs && agent.noMcp) return `This step needs an outside tool, and ${agent.name} takes no MCP servers. Run this workflow with another agent.`;
  const def = pinnedDefinition(x.folder, x.runId) as WorkflowFile | undefined;
  const lib = def?.library?.agents?.find((a) => `${def.harness?.namespace ?? ''}${a.name}` === name);
  let role: { text: string; path: string } | undefined;
  if (agent.roleFile) {
    const path = join(cwd, '.flowbench', 'agents', `${name}.md`);
    if (!existsSync(path)) return `This repo has no ${agent.name} harness for agent ${name}. Add ${agent.name} to the workflow's harnesses, dress the repo again, then start the run.`;
    role = { text: readFileSync(path, 'utf8'), path };
  }
  return agent.step({ name, cwd, ...(role ? { role } : {}), ...(lib ? { def: lib } : {}) });
}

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
  if (c.needs?.length) a.needs = c.needs;
  delete a.asked;
  const by = voiceOf(c.key, a);
  x.lanes ??= [];
  let lane = x.lanes.find((l) => l.id === a.lane);
  /** A turn the person asked for outside the walk: the lane goes back to what it was. */
  const before = c.aside && lane ? { state: lane.state, ...(lane.result ? { result: lane.result } : {}), ...(lane.endedAt ? { endedAt: lane.endedAt } : {}) } : undefined;
  const at = now();
  if (!lane || c.fresh) {
    // a new try of the same agent: its tokens so far stay with it (the run's total counts them too)
    const used = lane?.tokens;
    if (lane) x.lanes.splice(x.lanes.indexOf(lane), 1);
    // an agent of a copy of a nested workflow (`<wf>.<copy>.<step>`): the run page shows it in that copy
    const copy = /^[\w-]+\.(\d+(?:-\d+)*)\.[\w.-]+$/.exec(c.key)?.[1];
    lane = { id: a.lane, key: c.key, kind: 'agent', who: c.agent, ...(copy ? { copy } : {}), ...(c.item !== undefined ? { title: itemTitle(c.item) } : { title: c.step }), state: 'running', startedAt: at, seenAt: at, tools: 0, ...(used ? { tokens: used } : {}) };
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
  // nothing of ours: a new session gets its brief, a session continued gets what it is told
  const text = c.fresh || !a.sessionId ? c.prompt : (c.say ?? c.prompt);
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
      case 'usage': {
        // live during a turn: how full the agent's context is (its harness's own count)
        if (ev.used === undefined || !ev.size) return;
        const l = rec(rid).lanes?.find((q) => q.id === a.lane);
        if (l) l.context = { used: ev.used, size: ev.size };
        touch();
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
        if (ev.tokens) {
          y.tokens = addTokens(y.tokens, ev.tokens);
          const l = y.lanes?.find((x) => x.id === a.lane);
          if (l) l.tokens = addTokens(l.tokens, ev.tokens);
        }
        save(y);
        if (ev.error && ev.error !== 'Stopped.') line(rid, { kind: 'notice', text: ev.error, lane: a.lane, by });
        return;
      }
      default:
        return;
    }
  };
  const start = stepStart(agent, x, c.agent, cwd, !!a.needs?.length);
  if (typeof start === 'string') {
    line(rid, { kind: 'notice', text: start, lane: a.lane, by });
    return { text: '', error: start };
  }
  el.running.add(c.key);
  try {
    await runAcpTurn({
      agent,
      cwd,
      readDirs: [...new Set([cwd, dirOf(x), x.folder])],
      instructions: '',
      prompt: [{ type: 'text', text }],
      ...(!c.fresh && a.sessionId && a.sessionKey ? { resume: { sessionId: a.sessionId, key: a.sessionKey }, ...(a.prompt ? { freshPrompt: [{ type: 'text' as const, text: `${a.prompt}\n\n${text}` }] } : {}) } : {}),
      ...(start.launch !== undefined ? { launch: start.launch } : {}),
      ...(start.meta ? { sessionMeta: start.meta } : {}),
      ...(agent.runEnv || start.env ? { env: { ...agent.runEnv, ...start.env } } : {}),
      // its needs: the servers of the plugins this repo picked, in its own session only (runs/needs.ts)
      ...(a.needs?.length ? { extraServers: (init: InitializeResponse) => acpServers(toolsFor(x, a.needs!), init, agent.name) } : {}),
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
    }
    // otherwise the engine says how the lane ends (done, a question, a halt) once it has looked at the step's files
  }
  save(y);
  void refresh(rid).catch(() => undefined);
  return { text: turnText, ...(lastSaid.trim() ? { last: lastSaid.trim() } : {}), ...(done?.stopReason ? { stopReason: done.stopReason } : {}), ...(stopped ? { stopped: true } : {}), ...(done && !done.ok && done.error ? { error: done.error } : {}) };
}
