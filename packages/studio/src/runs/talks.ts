/**
 * Talks: side conversations beside a run. Each talk is its own agent session in the run's folder
 * (its own context, apart from the orchestrator's), told the run's state on every turn: the steps,
 * what waits on the person, the note, the orchestrator's last lines and where log.md is. It can
 * read freely, run commands the person allows, and propose one change to the run (Retry with a
 * note, a message to the orchestrator, Resume) that the person applies with one press.
 *
 * Patterns: Temporal's query / signal (read the run without moving it; send it a message),
 * Copilot's steering vs queueing (the orchestrator composer), Claude Code's /btw (ask on the side
 * without filling the main context), here with tools, because the person wants it to act.
 */
import { randomBytes } from "node:crypto";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import { runAcpTurn, type AcpTurn, type PermissionEvent } from "../acp.js";
import { agentOf } from "../agents.js";
import type { StudioEvent } from "../events.js";
import { isOpen } from "./derive.js";
import type { RunStore } from "./store.js";
import type {
  NeedsItem,
  RunEvent,
  RunRecord,
  RunView,
  Talk,
  TalkAction,
  TalkLine,
  TranscriptLine,
} from "./types.js";

export const TALK_INSTRUCTIONS = [
  "You are a helper the person opened beside a FlowBench run, in the run's folder. The run has its own orchestrator session; you are not it.",
  "Do not follow the workflow's skill, do not run its steps, and do not change the run's state with fb.sh (no step, gate, wait, retry or abandon commands). `bash .flowbench/bin/fb.sh state <run id>` and the files under .work/runs/<run id>/ (log.md first) are yours to read.",
  "You may read anything in the folder, and run commands or edit files when the person asks or agrees (each one asks them first). Fix what blocks the run when that is what they want: its environment, its config, a file.",
  "While the run is working, do not change files it is using unless the person says so.",
  "To change the run itself, end your message with at most one line of exactly one of these forms, and the person gets a button for it:",
  "ACTION retry: <what the orchestrator should know or do differently> (only when a step is halted)",
  "ACTION message: <what to tell the orchestrator>",
  "ACTION resume (only when the run is stopped)",
  "Keep answers short and plain.",
].join("\n");

const ACTION = /^\s*ACTION (retry|message|resume)(?::\s*(.*?))?\s*$/;

/** Splits the proposed actions off an agent message (pure, tested). */
export function parseActions(
  text: string,
  next: () => string,
): { text: string; actions: TalkAction[] } {
  const keep: string[] = [];
  const actions: TalkAction[] = [];
  for (const l of text.split(/\r?\n/)) {
    const m = l.match(ACTION);
    if (!m) {
      keep.push(l);
      continue;
    }
    const kind = m[1] as TalkAction["do"];
    const t = (m[2] ?? "").trim();
    if (kind !== "resume" && !t) continue;
    actions.push({
      id: next(),
      do: kind,
      ...(kind !== "resume" ? { text: t } : {}),
      label:
        kind === "retry"
          ? "Retry with this note"
          : kind === "message"
            ? "Send to the run"
            : "Resume the run",
    });
  }
  return { text: keep.join("\n").trim(), actions };
}

/** What the talk is told about the run on each turn (pure, tested). */
export function runBrief(
  r: Pick<RunRecord, "runId" | "folder" | "dir">,
  v: RunView,
  orchestrator: TranscriptLine[],
  about?: NeedsItem,
): string {
  const out: string[] = [];
  out.push(`<run id="${r.runId}">`);
  out.push(
    `Workflow ${v.workflow} (${v.command}), folder ${r.dir ?? r.folder}${v.branch ? `, branch ${v.branch}` : ""}.`,
  );
  out.push(
    `State: ${v.state}${v.current ? `, at ${v.current}` : ""}.${v.note ? ` Note: ${v.note}` : ""}`,
  );
  const steps = v.steps
    .filter((s) => s.status || s.waiting)
    .map(
      (s) =>
        `- ${s.key} (${s.name}): ${s.waiting ? "waiting on the person" : s.status}${s.tries ? `, try ${s.tries.k} of ${s.tries.max}` : ""}`,
    );
  if (steps.length) out.push("Steps so far:", ...steps);
  const open = v.items.filter(isOpen);
  if (open.length)
    out.push(
      "Waiting on the person:",
      ...open.map(
        (i) =>
          `- ${i.kind} at ${i.step ?? i.key ?? "the run"}: ${oneLine(i.question)}`,
      ),
    );
  out.push(
    `Its log: .work/runs/${r.runId}/log.md. Its files: .work/runs/${r.runId}/.`,
  );
  const tail = orchestrator.filter((l) => l.kind !== "tool").slice(-8);
  if (tail.length)
    out.push(
      "The orchestrator's last lines:",
      ...tail.map(
        (l) =>
          `- ${l.kind === "you" ? "The person" : l.kind === "notice" ? "Notice" : "Orchestrator"}: ${cut(oneLine(l.text), 400)}`,
      ),
    );
  if (about)
    out.push(
      `The person opened this talk about: ${about.kind} at ${about.step ?? about.key ?? "the run"}: ${cut(about.question, 1200)}`,
    );
  out.push("</run>");
  return out.join("\n");
}

const oneLine = (t: string) => t.replace(/\s+/g, " ").trim();
const cut = (t: string, n: number) =>
  t.length > n ? `${t.slice(0, n - 1)}…` : t;

/** A talk's title: the item it is about, else the first message. */
export const talkTitle = (text: string, about?: NeedsItem): string =>
  about
    ? `${about.step ?? about.key ?? "The run"} ${about.kind === "halt" ? "halted" : about.kind === "gate" ? "gate" : about.kind}`
    : cut(oneLine(text), 60) || "Talk";

export class TalkError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface TalkDeps {
  store: RunStore;
  rec: (rid: string) => RunRecord;
  save: (r: RunRecord) => void;
  refresh: (rid: string) => Promise<RunView>;
  send: (e: RunEvent) => void;
  /** The orchestrator's transcript. */
  lines: (rid: string) => TranscriptLine[];
  /** What the run's own buttons do. */
  answer: (
    rid: string,
    item: string,
    answer: string,
    comment?: string,
  ) => Promise<void>;
  message: (rid: string, text: string) => Promise<unknown>;
  resume: (rid: string) => Promise<void>;
  connect?: AcpTurn["connect"];
}

interface Live {
  abort: AbortController;
  finished: Promise<void>;
  permission?: TalkPermissionLive;
}
interface TalkPermissionLive {
  view: NonNullable<Talk["permission"]>;
  resolve: (optionId: string | undefined) => void;
}

export function createTalks(d: TalkDeps) {
  const lives = new Map<string, Live>(); // `${rid}/${tid}`
  const now = () => new Date().toISOString();
  const k = (rid: string, tid: string) => `${rid}/${tid}`;

  function stored(
    rid: string,
    tid: string,
  ): NonNullable<RunRecord["talks"]>[number] {
    const t = d.rec(rid).talks?.find((x) => x.id === tid);
    if (!t) throw new TalkError(404, "There is no such talk.");
    return t;
  }
  function viewOf(
    rid: string,
    t: NonNullable<RunRecord["talks"]>[number],
  ): Talk {
    const { sessionId: _s, sessionKey: _k, ...rest } = t;
    const live = lives.get(k(rid, t.id));
    return {
      ...rest,
      rid,
      ...(live ? { working: true as const } : {}),
      ...(live?.permission ? { permission: live.permission.view } : {}),
    };
  }
  const announce = (rid: string, tid: string) =>
    d.send({ type: "talk", rid, talk: viewOf(rid, stored(rid, tid)) });
  const line = (rid: string, tid: string, l: Omit<TalkLine, "at">) => {
    const full: TalkLine = { at: now(), ...l };
    d.store.talkAppend(rid, tid, full);
    const t = stored(rid, tid);
    t.lastAt = full.at;
    d.save(d.rec(rid));
    d.send({ type: "talkline", rid, tid, line: full });
  };

  function list(rid: string): Talk[] {
    return (d.rec(rid).talks ?? [])
      .map((t) => viewOf(rid, t))
      .sort((a, b) =>
        (b.lastAt ?? b.startedAt).localeCompare(a.lastAt ?? a.startedAt),
      );
  }

  function get(rid: string, tid: string): { talk: Talk; lines: TalkLine[] } {
    return {
      talk: viewOf(rid, stored(rid, tid)),
      lines: d.store.talkLines(rid, tid),
    };
  }

  /** Starts a talk, or continues the one about the same item (related things share one context). */
  async function open(
    rid: string,
    textArg: unknown,
    aboutArg?: unknown,
  ): Promise<string> {
    const text = typeof textArg === "string" ? textArg.trim() : "";
    if (!text) throw new TalkError(400, "Write a message.");
    const r = d.rec(rid);
    const about =
      typeof aboutArg === "string" && aboutArg
        ? r.items.find((i) => i.id === aboutArg)
        : undefined;
    if (typeof aboutArg === "string" && aboutArg && !about)
      throw new TalkError(404, "That question is not in this run.");
    const same = about ? r.talks?.find((t) => t.about === about.id) : undefined;
    if (same) {
      await say(rid, same.id, text);
      return same.id;
    }
    const tid = randomBytes(4).toString("hex");
    r.talks = [
      ...(r.talks ?? []),
      {
        id: tid,
        rid,
        title: talkTitle(text, about),
        ...(about ? { about: about.id } : {}),
        startedAt: now(),
      },
    ];
    d.save(r);
    await say(rid, tid, text);
    return tid;
  }

  /** The person says something in a talk: a turn starts at once. */
  async function say(
    rid: string,
    tid: string,
    textArg: unknown,
  ): Promise<void> {
    const text = typeof textArg === "string" ? textArg.trim() : "";
    if (!text) throw new TalkError(400, "Write a message.");
    stored(rid, tid);
    if (lives.has(k(rid, tid)))
      throw new TalkError(
        409,
        "It is still answering. Wait for it or stop it.",
      );
    const r = d.rec(rid);
    const agent = agentOf(r.agent);
    if (!agent) throw new TalkError(400, "The run’s agent is not available.");
    const v = await d.refresh(rid);
    const t = stored(rid, tid);
    const about = t.about ? r.items.find((i) => i.id === t.about) : undefined;
    const prompt: ContentBlock[] = [
      {
        type: "text",
        text: `${runBrief(r, v, d.lines(rid), about)}\n\nThe person: ${text}`,
      },
    ];
    line(rid, tid, { kind: "you", text });

    const live: Live = {
      abort: new AbortController(),
      finished: Promise.resolve(),
    };
    lives.set(k(rid, tid), live);
    globalThis.__flowbenchBusy = (globalThis.__flowbenchBusy ?? 0) + 1;
    delete t.note;
    d.save(r);
    announce(rid, tid);
    let buf = "";
    let n =
      Object.keys(t.applied ?? {}).length +
      d.store
        .talkLines(rid, tid)
        .reduce((m, l) => m + (l.actions?.length ?? 0), 0);
    const flush = () => {
      const raw = buf.trim();
      buf = "";
      if (!raw) return;
      const { text: said, actions } = parseActions(raw, () => `a${++n}`);
      if (said || actions.length)
        line(rid, tid, {
          kind: "text",
          text: said,
          ...(actions.length ? { actions } : {}),
        });
    };
    const emit = (e: StudioEvent) => {
      if (e.type === "text") {
        buf += e.text;
        return;
      }
      if (e.type !== "usage") flush();
      const x = stored(rid, tid);
      switch (e.type) {
        case "session":
          x.sessionId = e.id;
          x.sessionKey = {
            agent: e.agent,
            ...(e.model ? { model: e.model } : {}),
            cwd: e.cwd,
            instructions: e.instructions,
          };
          d.save(d.rec(rid));
          break;
        case "tool":
          line(rid, tid, { kind: "tool", text: e.name, ok: e.ok });
          break;
        case "notice":
          line(rid, tid, { kind: "notice", text: e.text });
          break;
        case "permission": {
          const p = e as PermissionEvent;
          live.permission = {
            view: {
              id: p.id,
              title: p.title,
              ...(p.kind ? { kind: p.kind } : {}),
              ...(p.detail ? { detail: p.detail } : {}),
              options: p.options.map((o) => ({
                optionId: o.optionId,
                name: o.name,
                ...(o.kind ? { kind: o.kind } : {}),
              })),
            },
            resolve: () => undefined,
          };
          announce(rid, tid);
          break;
        }
        case "permission-done":
          delete live.permission;
          announce(rid, tid);
          break;
        case "done":
          if (!e.ok && e.error && e.error !== "Stopped.") x.note = e.error;
          break;
        default:
          break;
      }
    };
    live.finished = (async () => {
      try {
        await runAcpTurn({
          agent,
          ...(r.model ? { model: r.model } : {}),
          cwd: r.dir ?? r.folder,
          readDirs: r.dir && r.dir !== r.folder ? [r.dir, r.folder] : [r.folder],
          instructions: TALK_INSTRUCTIONS,
          prompt,
          ...(t.sessionId && t.sessionKey
            ? { resume: { sessionId: t.sessionId, key: t.sessionKey } }
            : {}),
          ...(agent.runMeta ? { sessionMeta: agent.runMeta() } : {}),
          permissions: "reads",
          emit,
          turnId: randomBytes(4).toString("hex"),
          askPermission: () =>
            new Promise((resolve) => {
              if (live.permission) live.permission.resolve = resolve;
              else resolve(undefined);
            }),
          signal: live.abort.signal,
          ...(d.connect ? { connect: d.connect } : {}),
        });
      } catch (err) {
        stored(rid, tid).note = (err as Error).message;
      } finally {
        flush();
        live.permission?.resolve(undefined);
        delete live.permission;
        lives.delete(k(rid, tid));
        globalThis.__flowbenchBusy = Math.max(
          0,
          (globalThis.__flowbenchBusy ?? 1) - 1,
        );
        const x = stored(rid, tid);
        if (x.note) line(rid, tid, { kind: "notice", text: x.note });
        d.save(d.rec(rid));
        announce(rid, tid);
      }
    })();
  }

  function permission(rid: string, tid: string, optionId: unknown): void {
    const live = lives.get(k(rid, tid));
    const p = live?.permission;
    if (!p) throw new TalkError(409, "That question is no longer open.");
    const opt = p.view.options.find((o) => o.optionId === optionId);
    if (!opt)
      throw new TalkError(
        400,
        `Answer with one of: ${p.view.options.map((o) => o.name).join(", ")}.`,
      );
    line(rid, tid, { kind: "you", text: opt.name });
    p.resolve(opt.optionId);
  }

  async function stop(rid: string, tid: string): Promise<void> {
    stored(rid, tid);
    const live = lives.get(k(rid, tid));
    if (!live) return;
    live.abort.abort();
    await live.finished;
  }

  /** Applies an action the talk proposed: the same path as the run's own buttons. */
  async function apply(
    rid: string,
    tid: string,
    actionId: unknown,
  ): Promise<void> {
    const t = stored(rid, tid);
    const a = d.store
      .talkLines(rid, tid)
      .flatMap((l) => l.actions ?? [])
      .find((x) => x.id === actionId);
    if (!a) throw new TalkError(404, "There is no such proposal.");
    if (t.applied?.[a.id]) throw new TalkError(409, "It was applied already.");
    const r = d.rec(rid);
    if (a.do === "retry") {
      const halts = r.items.filter((i) => i.kind === "halt" && isOpen(i));
      const it = halts.find((i) => i.id === t.about) ?? halts[0];
      if (!it)
        throw new TalkError(
          409,
          "No step is halted now. Send it to the run as a message instead.",
        );
      await d.answer(rid, it.id, "retry", a.text);
    } else if (a.do === "message") await d.message(rid, a.text ?? "");
    else await d.resume(rid);
    const x = stored(rid, tid);
    x.applied = { ...(x.applied ?? {}), [a.id]: { at: now() } };
    d.save(d.rec(rid));
    line(rid, tid, {
      kind: "notice",
      text:
        a.do === "retry"
          ? "You retried the halted step with this note."
          : a.do === "message"
            ? "You sent it to the run."
            : "You resumed the run.",
    });
    announce(rid, tid);
  }

  return {
    list,
    get,
    open,
    say,
    permission,
    stop,
    apply,
    busy: () => lives.size,
    async idle(): Promise<void> {
      while (lives.size)
        await Promise.all([...lives.values()].map((l) => l.finished));
    },
  };
}

export type Talks = ReturnType<typeof createTalks>;
