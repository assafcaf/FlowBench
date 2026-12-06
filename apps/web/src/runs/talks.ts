/**
 * Ask (side talks beside a run) on the Assistant service (docs/assistant-spec.md), reached through
 * the door like every other service: a talk is a conversation of the `run-ask` profile whose ref
 * names the run (and the card it was opened from, `<run>:<item>`). The service keeps it; the page
 * folds its events into the Talk and lines it always showed. `talkOf` and `linesOf` are the pure
 * parts (tested). Nothing here is kept in the browser beyond the open page.
 */
import { AssistantClient } from '@flowbench/gateway-client';
import { Ref, type AssistantEvent, type Conversation, type Result, type SendMessageInput } from '@flowbench/contracts';
import type { Talk, TalkLine } from '@flowbench/schema';
import { ServerError } from '../server/http';
import { onLive } from '../live';
import { REVIEW_PROFILE } from './review';

/** The profile Ask opens; the Assistant's configuration says what it gets (ADR-0029). */
export const ASK_PROFILE = 'run-ask';
/** The door the dev server serves to the Gateway (packages/stack, `gatewayDoor`). */
const DOOR = '/__flowbench/gateway';

let client: AssistantClient | undefined;
/** The app's one Assistant client, through the door; a conversation's events come over the browser's one live stream (ADR-0050). */
export const assistant = (): AssistantClient => (client ??= new AssistantClient({ url: DOOR, client: 'web', live: onLive }));

/** A fresh idempotency key: one per press; a retry of the same press is not made here. */
const key = (): string => crypto.randomUUID();

/** A refusal in words, as the app's one error. */
export async function value<T>(r: Promise<Result<T>>): Promise<T> {
  const a = await r;
  if (a.ok) return a.value;
  throw new ServerError(a.error.message, a.error.code === 'not_found' ? 404 : a.error.code === 'unavailable' ? 503 : 400);
}

/** What a talk is about: the run, and the card it was opened from when that fits a ref. */
export function refOf(rid: string, about?: string): string {
  const both = about ? `${rid}:${about}` : rid;
  return Ref.safeParse(both).success ? both : rid;
}

/** Whether `ref` is about this run, and which card. */
export function aboutOf(rid: string, ref: string | undefined): { mine: boolean; about?: string } {
  if (ref === rid) return { mine: true };
  if (ref?.startsWith(`${rid}:`)) return { mine: true, about: ref.slice(rid.length + 1) };
  return { mine: false };
}

/** A conversation as the Talk the panel shows; its events, when read, say what it waits on. */
export function talkOf(rid: string, c: Conversation, events: readonly AssistantEvent[] = []): Talk {
  const { about } = aboutOf(rid, c.ref);
  const t: Talk = { id: c.id, rid, title: c.title, startedAt: c.createdAt, lastAt: c.updatedAt, ...(about ? { about } : {}) };
  let working = c.state === 'running';
  const asked = new Map<string, Extract<AssistantEvent, { type: 'question' }>>();
  for (const e of events) {
    if (e.type === 'turn.started') {
      working = true;
      delete t.note;
    } else if (e.type === 'turn.ended') {
      working = false;
      if (e.outcome === 'failed') t.note = e.error ?? 'The turn failed.';
    } else if (e.type === 'question') asked.set(e.question, e);
    else if (e.type === 'answered') asked.delete(e.question);
    if (e.at > (t.lastAt ?? '')) t.lastAt = e.at;
  }
  if (working) t.working = true;
  const q = [...asked.values()].pop();
  if (q) t.permission = { id: q.question, title: q.title, ...(q.detail ? { detail: q.detail } : {}), options: q.options.map((o) => ({ optionId: o.id, name: o.label, ...(o.kind ? { kind: o.kind } : {}) })) };
  return t;
}

/** A conversation's events as the lines a talk shows: your words, the agent's (merged), its tools, notices. */
export function linesOf(events: readonly AssistantEvent[]): TalkLine[] {
  const out: TalkLine[] = [];
  const tools = new Map<string, TalkLine>();
  let open: { line: TalkLine; turn: string; thought: boolean; parent?: string } | undefined;
  for (const e of events) {
    if (e.type === 'text') {
      if (open && open.turn === e.turn && open.thought === e.thought && open.parent === e.parent) {
        open.line.text += e.text;
        continue;
      }
      const line: TalkLine = { at: e.at, kind: e.thought ? 'thought' : 'text', text: e.text };
      out.push(line);
      open = { line, turn: e.turn, thought: e.thought, ...(e.parent ? { parent: e.parent } : {}) };
      continue;
    }
    if (e.type === 'session' || e.type === 'plan' || e.type === 'question' || e.type === 'answered' || e.type === 'mode') continue;
    open = undefined;
    if (e.type === 'turn.started') out.push({ at: e.at, kind: 'you', text: e.text });
    else if (e.type === 'notice') out.push({ at: e.at, kind: 'notice', text: e.text });
    else if (e.type === 'tool') {
      const had = tools.get(e.call);
      const line: TalkLine = had ?? { at: e.at, kind: 'tool', text: e.title };
      line.text = e.title;
      if (e.kind) line.act = e.kind;
      if (e.status !== 'running') line.ok = e.status === 'completed';
      if (e.error) line.error = e.error;
      if (!had) {
        tools.set(e.call, line);
        out.push(line);
      }
    } else if (e.outcome === 'failed' || e.outcome === 'interrupted') out.push({ at: e.at, kind: 'notice', text: e.error ?? (e.outcome === 'failed' ? 'The turn failed.' : 'The Assistant stopped while it answered.') });
  }
  return out;
}

/** Every event of a conversation, page by page. */
export async function eventsOf(id: string, after = 0): Promise<AssistantEvent[]> {
  const out: AssistantEvent[] = [];
  let from = after;
  for (;;) {
    const page = await value(assistant().events(id, from, 1000));
    out.push(...page.events);
    const last = page.events[page.events.length - 1];
    if (last === undefined || last.seq >= page.last) return out;
    from = last.seq;
  }
}

/** This run's talks, most recent first (the person's newest Ask conversations). */
export async function listTalks(rid: string): Promise<Talk[]> {
  const page = await value(assistant().conversations({ profile: ASK_PROFILE, limit: 100 }));
  return page.conversations.filter((c) => aboutOf(rid, c.ref).mine).map((c) => talkOf(rid, c));
}

/** This run's review talks ("Talk it through"), most recent first. */
export async function listReviewTalks(rid: string): Promise<Talk[]> {
  const page = await value(assistant().conversations({ profile: REVIEW_PROFILE, ref: refOf(rid), limit: 20 }));
  return page.conversations.filter((c) => c.ref === refOf(rid)).map((c) => talkOf(rid, c));
}

/** A new review talk about the run, with its first message and what it attaches; answers its id. */
export async function openReviewTalk(rid: string, m: SendMessageInput): Promise<string> {
  const c = await value(assistant().create(key(), { profile: REVIEW_PROFILE, ref: refOf(rid), title: 'Looking back at the run' }));
  await value(assistant().send(key(), c.id, m));
  return c.id;
}

/** A new talk about the run (and a card), with its first message; answers its id. */
export async function openTalk(rid: string, text: string, about?: string): Promise<string> {
  const c = await value(assistant().create(key(), { profile: ASK_PROFILE, ref: refOf(rid, about) }));
  await value(assistant().send(key(), c.id, { text }));
  return c.id;
}

export async function getTalk(rid: string, tid: string): Promise<{ talk: Talk; lines: TalkLine[]; conversation: Conversation; events: AssistantEvent[] }> {
  const [c, events] = await Promise.all([value(assistant().conversation(tid)), eventsOf(tid)]);
  return { talk: talkOf(rid, c, events), lines: linesOf(events), conversation: c, events };
}

/** How long to wait before the `n`th try to open a dropped stream again: 0.5 s, doubling, at most 30 s. */
export const backoff = (n: number): number => Math.min(30_000, 500 * 2 ** (n - 1));

/**
 * Follows a talk's events as the Assistant appends them, from those already read, until `signal`
 * ends it; `show` hears the talk and its lines after each one. Live deltas are not shown: the
 * stored words follow them within the same turn.
 */
export async function followTalk(rid: string, c: Conversation, have: readonly AssistantEvent[], signal: AbortSignal, show: (talk: Talk, lines: TalkLine[]) => void, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
  const events = [...have];
  const it = assistant().stream(c.id, events[events.length - 1]?.seq ?? 0, signal, (n) => wait(backoff(n)));
  for (let r = await it.next(); r.done !== true; r = await it.next()) {
    if (r.value.kind !== 'event') continue;
    events.push(r.value.event);
    show(talkOf(rid, c, events), linesOf(events));
  }
}

export const sayInTalk = async (tid: string, text: string): Promise<void> => {
  await value(assistant().send(key(), tid, { text }));
};
export const answerTalkPermission = async (tid: string, option: string): Promise<void> => {
  const c = await value(assistant().conversation(tid));
  const q = talkOf('', c, await eventsOf(tid)).permission;
  if (!q) throw new ServerError('Nothing waits on an answer in this talk.', 409);
  await value(assistant().answer(key(), tid, { question: q.id, option }));
};
export const stopTalk = async (tid: string): Promise<void> => {
  await value(assistant().stop(key(), tid));
};
