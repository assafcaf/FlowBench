/**
 * A fake Assistant service for the panel's tests: conversations with a gap-free event log, a stream
 * that follows it (stored events and live deltas) until aborted, and every call recorded. `onSend`
 * and `onAnswer` script what the agent does.
 */
import { ok, type AgentCheck, type AssistantEvent, type AssistantSettings, type Conversation, type ProfileView, type QuestionAnswer, type Result, type SendMessageInput } from '@flowbench/contracts';
import type { AssistantItem } from '@flowbench/gateway-client';
import type { AssistantPort } from '../../src/claude/client';
import type { SettingsPort } from '../../src/claude/settings';
import type { FindPort } from '../../src/find/ask';

export const AT = '2026-12-03T10:00:00.000Z';

type Dist<T> = T extends unknown ? Omit<T, 'seq' | 'at' | 'conversation' | 'turn'> : never;
export type EventBody = Dist<AssistantEvent>;

interface Log {
  c: Conversation;
  items: AssistantItem[];
  seq: number;
}

export class FakeAssistant {
  readonly calls: Array<{ call: string; args: unknown[] }> = [];
  readonly logs = new Map<string, Log>();
  profileList: ProfileView[] = [{ name: 'editor', description: 'The editor', reads: { folders: ['/work'], asks: true }, modes: true }];
  grants = ['/home/me/notes', '/home/me/specs'];
  /** What the agent check answers (assistant-api/1.3), and the person's settings. */
  check: AgentCheck = { ok: true, name: 'Claude Code', version: '0.9.0', models: { current: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'fast', name: 'Fast', description: 'Quicker' }] }, signIn: ['Subscription'], checkedAt: AT };
  settings: AssistantSettings = { model: null };
  /** What the agent does with a message (the turn has started). */
  onSend: (turn: string, m: SendMessageInput, conv: string) => void = (turn, _m, conv) => this.push(conv, turn, { type: 'turn.ended', outcome: 'done' });
  onAnswer: (a: QuestionAnswer, conv: string) => void = () => undefined;
  /** A refusal for the next call of this name. */
  refuse = new Map<string, string>();
  private n = 0;
  private wake: Array<() => void> = [];

  conversation(id: string, title = 'Chat', updatedAt = AT): Conversation {
    const c: Conversation = { id, profile: 'editor', ref: 'p1', title, state: 'idle', last: 0, turns: 0, createdAt: AT, updatedAt };
    this.logs.set(id, { c, items: [], seq: 0 });
    return c;
  }

  push(conv: string, turn: string, body: EventBody): AssistantEvent {
    const log = this.logs.get(conv);
    if (!log) throw new Error(`no conversation ${conv}`);
    const event = { ...body, seq: ++log.seq, at: AT, conversation: conv, turn } as AssistantEvent;
    log.items.push({ kind: 'event', event });
    log.c = { ...log.c, last: event.seq };
    this.ping();
    return event;
  }

  delta(conv: string, turn: string, text: string, thought = false): void {
    this.logs.get(conv)?.items.push({ kind: 'delta', delta: { conversation: conv, turn, text, thought } });
    this.ping();
  }

  private ping(): void {
    const w = this.wake;
    this.wake = [];
    for (const f of w) f();
  }

  private no<T>(call: string): Result<T> | undefined {
    const why = this.refuse.get(call);
    if (why === undefined) return undefined;
    this.refuse.delete(call);
    return { ok: false, error: { code: 'unavailable', message: why, retryable: false } };
  }

  readonly port: AssistantPort & SettingsPort & FindPort = {
    agent: async () => this.no('agent') ?? ok(this.check),
    settings: async () => this.no('settings') ?? ok(this.settings),
    saveSettings: async (key, st) => {
      this.calls.push({ call: 'saveSettings', args: [key, st] });
      const refused = this.no<never>('saveSettings');
      if (refused) return refused;
      this.settings = st;
      return ok(st);
    },
    remove: async (key, id) => {
      this.calls.push({ call: 'remove', args: [key, id] });
      this.logs.delete(id);
      return ok({ conversation: id });
    },
    profiles: async () => this.no('profiles') ?? ok({ profiles: this.profileList }),
    readGrants: async () => this.no('readGrants') ?? ok({ folders: this.grants }),
    forgetReadGrant: async (key, folder) => {
      this.calls.push({ call: 'forgetReadGrant', args: [key, folder] });
      this.grants = this.grants.filter((g) => g !== folder);
      return ok({ folders: this.grants });
    },
    conversations: async (q = {}) => {
      this.calls.push({ call: 'conversations', args: [q] });
      const list = [...this.logs.values()].map((l) => l.c).filter((c) => (q.ref === undefined || c.ref === q.ref) && (q.profile === undefined || c.profile === q.profile));
      return ok({ conversations: list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) });
    },
    create: async (key, c) => {
      this.calls.push({ call: 'create', args: [key, c] });
      const made = this.conversation(`c${String(++this.n)}`, c.title, `2026-12-03T11:00:0${String(this.n)}.000Z`);
      const withRef = { ...made, ...(c.ref ? { ref: c.ref } : {}) };
      const log = this.logs.get(made.id);
      if (log) log.c = withRef;
      return this.no('create') ?? ok(withRef);
    },
    send: async (key, id, m) => {
      this.calls.push({ call: 'send', args: [key, id, m] });
      const refused = this.no<never>('send');
      if (refused) return refused;
      const turn = `t${String(++this.n)}`;
      const started = this.push(id, turn, { type: 'turn.started', by: 'me', text: m.text, attachments: (m.attachments ?? []).map((a) => ({ name: a.name, kind: a.kind, chars: a.kind === 'text' ? a.text.length : a.data.length })), mode: m.mode ?? 'ask' });
      this.onSend(turn, m, id);
      return ok({ conversation: id, turn, seq: started.seq });
    },
    stop: async (key, id) => {
      this.calls.push({ call: 'stop', args: [key, id] });
      const refused = this.no<never>('stop');
      if (refused) return refused;
      const log = this.logs.get(id);
      const last = log?.items.filter((i) => i.kind === 'event').pop();
      const turn = last?.kind === 'event' ? last.event.turn : 't0';
      const e = this.push(id, turn, { type: 'turn.ended', outcome: 'stopped' });
      return ok({ conversation: id, turn, seq: e.seq });
    },
    answer: async (key, id, a) => {
      this.calls.push({ call: 'answer', args: [key, id, a] });
      const refused = this.no<never>('answer');
      if (refused) return refused;
      this.onAnswer(a, id);
      return ok({ conversation: id, turn: 't', seq: 1 });
    },
    events: async (id, after = 0, limit = 100) => {
      this.calls.push({ call: 'events', args: [id, after, limit] });
      const log = this.logs.get(id);
      const all = (log?.items ?? []).flatMap((i) => (i.kind === 'event' && i.event.seq > after ? [i.event] : []));
      // Pages of two, so a restore reads several.
      return ok({ conversation: id, events: all.slice(0, 2), last: log?.seq ?? 0 });
    },
    stream: (id, after, signal) => this.follow(id, after, signal),
  };

  private async *follow(id: string, after: number, signal: AbortSignal): AsyncGenerator<AssistantItem, Result<null>> {
    this.calls.push({ call: 'stream', args: [id, after] });
    const refused = this.no<null>('stream');
    if (refused) return refused;
    const log = this.logs.get(id);
    if (!log) return ok(null);
    let i = log.items.findIndex((x) => x.kind === 'event' && x.event.seq > after);
    if (i < 0) i = log.items.length;
    for (;;) {
      while (i < log.items.length) {
        const item = log.items[i++];
        if (item) yield item;
        if (signal.aborted) return ok(null);
      }
      if (signal.aborted) return ok(null);
      await new Promise<void>((r) => {
        this.wake.push(r);
        signal.addEventListener('abort', () => r(), { once: true });
      });
    }
  }
}
