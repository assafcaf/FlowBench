/**
 * The old driver (docs/engine.md): an LLM orchestrator agent follows the dressed workflow's skill
 * as a series of ACP turns on one session. Kept for runs started that way (FLOWBENCH_DRIVER=orchestrator).
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import type { ContentBlock } from '@agentclientprotocol/sdk';
import { runAcpTurn, type PermissionEvent } from '../acp.js';
import { agentOf, type AgentSpec } from '../agents.js';
import type { StudioEvent } from '../events.js';
import { endLanes, foldCall } from './activity.js';
import { fbMessage, NEEDS_CLAUDE, RunError } from './common.js';
import { isOpen, itemId, ORCHESTRATOR, sortItems, untakenAnswers } from './derive.js';
import { adoptLegacyCopy } from './engine.js';
import { readDisk } from './fb.js';
import { dirOf, inRepo, runManifest } from './files.js';
import { renderProtocol } from './protocol.js';
import type { Live, RunCtx } from './records.js';
import type { Lane, NeedsItem, RunRecord, TranscriptLine } from './types.js';

export const INSTRUCTIONS = 'You are the orchestrator of a FlowBench run started from the FlowBench app. The person answers in their next message; when the workflow says to ask the user, ask in one short message and end your turn.';

/** Line 1 of every turn's prompt. */
export const promptLine1 = (runId: string, skill: string): string =>
  `Run ${runId}. If you are not already following the skill ${skill} for this run, use the Skill tool on ${skill} with the arguments ${runId} (it resumes from fb.sh state) and follow it until the run ends, halts or needs an answer.`;

/** Line 2 per turn (design §3.5). */
export const LINE2 = {
  first: 'Its input is written.',
  gate: (key: string, decision: string, comment?: string) => `The person answered the gate ${key}: ${decision}.${comment ? ` Their comment: "${comment}".` : ''}`,
  retry: (key: string, comment?: string) => `The person chose Retry for the halt at ${key}.${comment ? ` Their note: "${comment}".` : ''}`,
  /** A message the person sends the run at any time (not an answer to a gate unless it says so). */
  message: (text: string) => `The person sends the run a message: "${text}". If it is about the work of an agent you started, find that agent and pass it on (SendMessage while it runs, or redo its task); otherwise act on it yourself (it may tell you how to get past a halt). Then go on with the run from fb.sh state. It does not answer an open gate unless it says so.`,
  /** The person's answer to an agent's own question (REPORT … ASK), answered on the agent's card. */
  agentReply: (who: string, question: string, text: string) =>
    `The person answers the question ${who} asked ("${question}"): "${text}". Pass this answer to ${who} word for word, as your REPORT … ASK row says (SendMessage it, or run its fb.sh dispatch line again with --answer), add nothing, and act on its next REPORT line.`,
  /** A message about one agent the orchestrator started (its subagents are reached through it). */
  messageAbout: (text: string, who: string, task?: string) =>
    `The person sends a message about the agent ${who}${task ? ` (its task: "${task}")` : ''}: "${text}". Pass it on to that agent if it is still working, or act on it yourself (redo or fix that task), then go on with the run from fb.sh state. It does not answer an open gate unless it says so.`,
  reply: (text: string) => `The person replies: ${text}`,
  /** A message that reaches the orchestrator while it works (ACP steering): answer, then carry on. */
  steer: (text: string, who?: string, task?: string) =>
    `The person writes to you while you work${who ? `, about the agent ${who}${task ? ` (its task: "${task}")` : ''}` : ''}: "${text}". Answer them now in a few sentences, then carry on with what you were doing. ${who ? `If it is meant for ${who} and that agent is still working, pass it on word for word (SendMessage) and say you did. ` : 'If it is about the work of an agent you started, pass it on word for word (SendMessage) and say you did. '}It does not answer an open gate or question, and it does not change the plan unless it clearly asks for that.`,
  /** The first turn of a run that continues another on a newer version (docs/runs-update.md). */
  continued: (oldRunId: string, carried: number) =>
    `Its input is written. This run continues run ${oldRunId} on a newer version of the workflow: its branch holds that run's committed work, and fb.sh state already holds the ${carried} finished step${carried === 1 ? '' : 's'} that still hold under this version. Do not redo those; go on from fb.sh state.`,
  resume: 'Resume it.',
};

/**
 * The agents that asked the person something and wait (a lane in state waiting with "ASK <q>"),
 * minus questions already carded for that lane: the card shows the agent's own words (pure, tested).
 */
export function agentAsks(lanes: Lane[], items: NeedsItem[]): Array<{ lane: string; who: string; question: string; step?: string }> {
  const out: Array<{ lane: string; who: string; question: string; step?: string }> = [];
  for (const l of lanes) {
    if (l.state !== 'waiting' || l.kind !== 'agent') continue;
    const question = l.result?.match(/^ASK\s+([\s\S]+)$/)?.[1]?.trim();
    if (!question) continue;
    if (items.some((i) => i.lane === l.id && i.question === question)) continue;
    const n = l.key.match(/\.(\d+)$/)?.[1];
    out.push({ lane: l.id, who: n ? `${l.who} · ${n}` : l.who, question, ...(l.title ? { step: l.title } : {}) });
  }
  return out;
}

/** The orchestrator skill of the run's workflow (manifest.workflows[].skill, which takes the run id), not the entry skill. */
const skillOf = (r: RunRecord): string => runManifest(r)?.workflows.find((w) => w.id === r.workflowId)?.skill || r.skill;

export function createOrchestrator(ctx: RunCtx) {
  const { o, fb, lives, busy, lastEvent, now, rec, save, line, refresh } = ctx;

  /** Start a turn of `rid` (one per run; one per repo for a run without its own worktree). `before` runs once it may start. */
  function startTurn(rid: string, line2: string, before?: (r: RunRecord) => void): Live {
    const r = rec(rid);
    const holds = inRepo(r);
    if (lives.has(rid) || (holds && busy.get(r.folder) === rid)) throw new RunError(409, 'This run is working already.');
    // has(), not the holder's truth: a launch or a run that is starting holds the folder with ''.
    if (holds && busy.has(r.folder)) throw new RunError(409, `Another run is working in ${basename(r.folder)}. Wait for it or stop it.`);
    const agent = agentOf(r.agent);
    if (!agent?.runMeta) throw new RunError(400, NEEDS_CLAUDE);
    if (holds) busy.set(r.folder, rid);
    globalThis.__flowbenchBusy = (globalThis.__flowbenchBusy ?? 0) + 1;
    before?.(r);
    r.turn = { startedAt: now() };
    delete r.note;
    delete r.pending; // line2 carries it now
    save(r);
    const live: Live = { abort: new AbortController(), finished: Promise.resolve(), text: '', lastMessage: '', sub: new Map(), acp: new Map(), resolvers: new Map() };
    lives.set(rid, live);
    live.finished = runTurnBody(rid, agent, live, line2).finally(() => {
      if (holds && busy.get(r.folder) === rid) busy.delete(r.folder);
      lives.delete(rid);
      globalThis.__flowbenchBusy = Math.max(0, (globalThis.__flowbenchBusy ?? 1) - 1);
      if (live.pending) {
        const p = live.pending;
        try {
          startTurn(rid, p);
        } catch (e) {
          const x = rec(rid);
          x.pending = p; // kept: Resume sends it
          x.note = `${(e as Error).message} Your answer is kept: Resume sends it.`;
          save(x);
          void refresh(rid).catch(() => undefined);
        }
      }
    });
    void refresh(rid).catch(() => undefined);
    return live;
  }

  async function runTurnBody(rid: string, agent: AgentSpec, live: Live, line2: string): Promise<void> {
    const r = rec(rid);
    const timer = setInterval(() => void refresh(rid).catch(() => undefined), o.refreshMs ?? 3000);
    /** Whose line it is: the lane of the Agent call `parent`, or the orchestrator's (nothing). */
    const whose = (parent?: string): Pick<TranscriptLine, 'lane' | 'by'> => {
      const lane = parent ? rec(rid).lanes?.find((l) => l.id === `a-${parent}`) : undefined;
      if (!lane) return {};
      const n = lane.key.match(/\.(\d+)$/)?.[1];
      return { lane: lane.id, by: n ? `${lane.who} · ${n}` : lane.who };
    };
    const flushSub = (parent: string) => {
      const text = (live.sub.get(parent) ?? '').trim();
      live.sub.delete(parent);
      if (text) line(rid, { kind: 'text', text, ...whose(parent) });
    };
    const flush = () => {
      const text = live.text.trim();
      live.text = '';
      if (!text) return;
      live.lastMessage = text;
      line(rid, { kind: 'text', text });
    };
    const flushAll = () => {
      flush();
      for (const p of [...live.sub.keys()]) flushSub(p);
    };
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
      // The run works with this app's engine, whatever kit its branch was dressed with (engine.ts).
      const co = rec(rid).dir;
      if (co && co !== r.folder && existsSync(co)) {
        try {
          adoptLegacyCopy(co);
        } catch {
          /* the dressed copy runs as it is */
        }
        // and with this app's orchestration text for the definition it is pinned to (protocol.ts)
        try {
          if (renderProtocol(r.folder, co, r.runId).state === 'failed')
            line(rid, { kind: 'notice', text: 'This app could not compile the workflow this run started with; the run goes on with the text its repo was dressed with.' });
        } catch {
          /* the dressed text stays */
        }
      }
      // A copy's runner names the skill it follows: its workflow, read once per turn.
      let skills: Map<string, string> | undefined;
      const wfOfSkill = (sk: string) => (skills ??= new Map((runManifest(r)?.workflows ?? []).map((w) => [w.skill, w.id]))).get(sk);
      const emit = (e: StudioEvent) => {
        lastEvent.set(rid, now());
        if (e.type === 'text') {
          // A subagent's words are its own lines, never merged into the orchestrator's message.
          if (e.parent) live.sub.set(e.parent, (live.sub.get(e.parent) ?? '') + e.text);
          else {
            // Two messages with other work between them never run together ("…question.The spec…").
            if (live.brk && live.text && !/\s$/.test(live.text)) live.text += '\n\n';
            live.brk = false;
            live.text += e.text;
          }
          return;
        }
        if (e.type === 'call') {
          // Not a line of the transcript (the `tool` event is): who works inside a step.
          live.brk = true;
          const x = rec(rid);
          x.lanes ??= [];
          if (e.status !== 'running') flushSub(e.id); // an agent that ends: its last words before its end
          if (foldCall(x.lanes, e, now(), { wfOfSkill }) && !live.activity) {
            live.activity = setTimeout(() => {
              live.activity = undefined;
              save(rec(rid));
              void refresh(rid).catch(() => undefined);
            }, 800);
          }
          return;
        }
        if (e.type === 'tool' && e.parent) {
          flushSub(e.parent);
          live.brk = true;
        }
        else if (e.type !== 'usage') flush();
        const x = rec(rid);
        switch (e.type) {
          case 'session':
            x.sessionId = e.id;
            x.sessionKey = { agent: e.agent, ...(e.model ? { model: e.model } : {}), cwd: e.cwd, instructions: e.instructions };
            save(x);
            break;
          case 'tool': {
            // A subagent's tool: say whose (its lane), so parallel agents read apart in the transcript.
            // The orchestrator's Agent call is the line that opens that agent's own transcript.
            line(rid, { kind: 'tool', text: e.name, ok: e.ok, ...(e.tool ? { tool: e.tool } : {}), ...(e.ok === false && e.error && e.error !== 'failed' ? { error: e.error } : {}), ...whose(e.parent), ...(x.lanes?.some((l) => l.id === e.id) ? { opens: e.id } : {}) });
            clearTimeout(live.debounce);
            live.debounce = setTimeout(() => void refresh(rid).catch(() => undefined), 300);
            break;
          }
          case 'notice':
            line(rid, { kind: 'notice', text: e.text });
            break;
          case 'permission': {
            const p = e as PermissionEvent;
            const since = now();
            const n = x.items.filter((i) => i.kind === 'permission').length + 1;
            const item: NeedsItem = {
              id: itemId(rid, 'permission', n, since),
              rid,
              kind: 'permission',
              asks: ORCHESTRATOR,
              question: `Allow ${p.title}?`,
              answers: p.options.map((op) => ({ id: op.optionId, label: op.name, kind: op.kind })),
              show: [],
              tool: { title: p.title, ...(p.kind ? { kind: p.kind } : {}), ...(p.detail ? { detail: p.detail } : {}) },
              since,
            };
            live.acp.set(p.id, item.id);
            x.items = sortItems([...x.items, item]);
            save(x);
            void refresh(rid).catch(() => undefined);
            break;
          }
          case 'permission-done': {
            const id = live.acp.get(e.id);
            const it = x.items.find((i) => i.id === id);
            if (it && isOpen(it) && !e.optionId) {
              it.expired = true;
              save(x);
            }
            break;
          }
          case 'done':
            live.done = e;
            if (e.costUsd !== undefined) x.costUsd = (x.costUsd ?? 0) + e.costUsd;
            if (!e.ok && e.error && e.error !== 'Stopped.') x.note = e.error;
            save(x);
            if (e.error) line(rid, { kind: 'notice', text: e.error });
            break;
          default:
            break;
        }
      };
      const prompt: ContentBlock[] = [{ type: 'text', text: `${promptLine1(r.runId, skillOf(r))}\n${line2}` }];
      await runAcpTurn({
        agent,
        ...(r.model ? { model: r.model } : {}),
        cwd: dirOf(r),
        // the repo too: the run folder (.work/runs/<id>/, fb.sh path) lives in its main checkout
        readDirs: [...new Set([dirOf(r), r.folder])],
        instructions: INSTRUCTIONS,
        prompt,
        ...(r.sessionId && r.sessionKey ? { resume: { sessionId: r.sessionId, key: r.sessionKey } } : {}),
        sessionMeta: agent.runMeta!(),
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
          if (st) live.steer = st;
          else delete live.steer;
        },
        ...(o.connect ? { connect: o.connect } : {}),
      });
    } catch (e) {
      const x = rec(rid);
      x.note = (e as Error).message;
      save(x);
    } finally {
      clearInterval(timer);
      clearTimeout(live.debounce);
      clearTimeout(live.activity);
      flushAll();
      for (const res of live.resolvers.values()) res(undefined);
      const x = rec(rid);
      for (const i of x.items) if (i.kind === 'permission' && isOpen(i) && [...live.acp.values()].includes(i.id)) i.expired = true;
      delete x.turn;
      if (x.lanes) endLanes(x.lanes, now());
      save(x);
    }
    // After the turn: re-read, and when it simply stopped talking, its last message is a question.
    const view = await refresh(rid).catch(() => undefined);
    const d = live.done;
    if (!view || !d || !d.ok || d.stopReason !== 'end_turn' || live.abort.signal.aborted || live.pending) return;
    if (view.state === 'done' || view.state === 'failed' || view.state === 'abandoned') return;
    if (view.items.some((i) => isOpen(i))) return;
    const x = rec(rid);
    const disk = readDisk(x.folder, x.runId);
    const untaken = untakenAnswers(x, disk.waits, disk.log);
    if (untaken.length) {
      // It asked again what the person already answered here: not a new question.
      x.note = `The run asked again at ${untaken[0]!.item.step ?? untaken[0]!.wait.key}. Your answer is kept: Resume sends it.`;
      save(x);
      await refresh(rid).catch(() => undefined);
      return;
    }
    const since = now();
    const n = x.items.filter((i) => i.kind === 'question').length + 1;
    // An agent it started asked (REPORT … ASK): the card is that agent's own question, and the answer goes back to it.
    const asked = agentAsks(view.lanes ?? [], x.items);
    if (asked.length) {
      x.items = sortItems([...x.items, ...asked.map((a, i) => ({ id: itemId(rid, 'question', n + i, since), rid, kind: 'question' as const, asks: a.who, lane: a.lane, ...(a.step ? { step: a.step } : {}), question: a.question, answers: [{ id: 'reply', label: 'Send', needsComment: true }], show: [], since }))]);
      save(x);
      await refresh(rid).catch(() => undefined);
      return;
    }
    x.items = sortItems([
      ...x.items,
      { id: itemId(rid, 'question', n, since), rid, kind: 'question', asks: ORCHESTRATOR, question: live.lastMessage || 'The orchestrator stopped without saying why.', answers: [{ id: 'reply', label: 'Send', needsComment: true }], show: [], since },
    ]);
    save(x);
    await refresh(rid).catch(() => undefined);
  }

  /** Resume's line 2: an answer no turn carried yet, else "Resume it." */
  function resumeLine(r: RunRecord): string {
    if (r.pending) return r.pending;
    const disk = readDisk(r.folder, r.runId);
    const u = untakenAnswers(r, disk.waits, disk.log)[0];
    if (!u?.item.answered) return LINE2.resume;
    const a = u.item.answered;
    return u.item.kind === 'gate' ? LINE2.gate(u.wait.key, a.answer, a.comment) : LINE2.retry(u.wait.key);
  }

  return { startTurn, resumeLine };
}
