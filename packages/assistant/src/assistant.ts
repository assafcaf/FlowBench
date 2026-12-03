/**
 * What the Assistant decides (docs/assistant-spec.md): that a person reaches only their own
 * conversations (AS2), that a key answers the same request the same way (AS3), that a conversation
 * runs one turn at a time and the service at most `maxTurns` (AS4), how a turn's story is written
 * (AS5–AS8), how the agent's questions reach the person and close (AS9), and what a restart finds
 * (AS11). The agent itself is behind the `TurnRunner` port.
 *
 * Conversation states (D2): `idle` ⇄ `running`. `send` moves idle → running and writes
 * `turn.started`; the end of the turn (done, failed, stopped, interrupted) writes `turn.ended` and
 * moves it back, in the same transaction. Nothing else changes the state.
 */
import {
  ASSISTANT_LIMITS,
  AssistantSettings,
  Conversation,
  ServiceErrorSchema,
  TurnAnswer,
  fail,
  ok,
  type QuestionAnswer,
  type QuestionKind,
  type AgentCheck,
  type AnsweredBy,
  type AssistantEvent,
  type AssistantEventPage,
  type ConversationPage,
  type ConversationPageQuery,
  type NewConversation,
  type ProfileView,
  type ReadGrants,
  type Result,
  type SendMessage,
  type ServiceError,
  type TurnMode,
  type TurnOutcome,
} from '@flowbench/contracts';
import type { ServerDefs } from '@flowbench/agent-acp';
import { fingerprint } from '@flowbench/service-node';
import { z } from 'zod';
import type { Profile, Profiles } from './config.js';
import type { Files } from './files.js';
import { dirname, isAbsolute, join } from 'node:path';
import { EDIT_OPTIONS, READ_OPTIONS, decide, optionOf, pathsInMessage } from './policy.js';
import { bindServers } from './servers.js';
import { READ_GRANTS_MAX, StoreFault, type AssistantStore, type ConversationRecord, type NewEvent } from './store.js';
import type { AgentChecker, Ask, TurnEnd, TurnRunner, Update } from './turns.js';

/** Where events go once they are stored, and live words. */
export interface Publisher {
  publish(conversation: string, events: readonly AssistantEvent[]): void;
  delta(d: { conversation: string; turn: string; text: string; thought: boolean; parent?: string }): void;
  end(conversation: string): void;
}

export interface AssistantDeps {
  store: AssistantStore;
  hub: Publisher;
  runner: TurnRunner;
  /** Starts the configured agent and reads what it offers (AS18). */
  check: AgentChecker;
  files: Files;
  profiles: Profiles;
  servers: ServerDefs;
  maxTurns: number;
  turnDeadlineMs: number;
  questionDeadlineMs: number;
  /** ms since the epoch. */
  now: () => number;
  /** A new random id (a UUID). */
  id: () => string;
  /** Run `f` once after `ms`; the answer cancels it. */
  after: (ms: number, f: () => void) => () => void;
  report: (what: string, error: unknown) => void;
}

/** Why a turn's signal was aborted. */
type Why = 'person' | 'deadline' | 'bound' | 'shutdown';

interface Question {
  options: ReadonlySet<string>;
  close: (option: string | null, by: AnsweredBy) => void;
}

/** A turn running now, in this process. */
interface Live {
  conversation: string;
  turn: string;
  /** What the turn may change (AS15): its message's mode, `edit` once the person opened edit mode. */
  mode: TurnMode;
  stop: AbortController;
  why: Why | undefined;
  questions: Map<string, Question>;
  done: Promise<void>;
}

/** What a delete answers. */
export const Removed = z.strictObject({ conversation: z.string().min(1) });

const iso = (ms: number): string => new Date(ms).toISOString();
const clip = (s: string, n = 2000): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
/** AA8: a title from the first message is its first 80 characters, on one line. */
export const TITLE_FROM_MESSAGE = 80;
const titleOf = (text: string): string => clip(text.replace(/\s+/g, ' ').trim(), TITLE_FROM_MESSAGE);

/** An error as kept, without the `details` key when it had none (exact optional properties). */
function dropUndefined(e: z.infer<typeof ServiceErrorSchema>): ServiceError {
  return e.details === undefined ? { code: e.code, message: e.message, retryable: e.retryable } : { code: e.code, message: e.message, retryable: e.retryable, details: e.details };
}

export class Assistant {
  private readonly live = new Map<string, Live>();
  private closing = false;
  private checking: Promise<Result<AgentCheck>> | undefined;

  constructor(private readonly d: AssistantDeps) {}

  /** The profiles a client may start a conversation of. */
  profiles(): ProfileView[] {
    return Object.entries(this.d.profiles).map(([name, p]) => ({
      name,
      description: p.description,
      ...(p.reads !== undefined ? { reads: { folders: p.reads.folders, asks: p.reads.ask } } : {}),
      ...(p.gate !== undefined ? { modes: true } : {}),
    }));
  }

  /** The folders the person told the Assistant it may always read (AS16). */
  readGrants(person: string): Result<ReadGrants> {
    return ok({ folders: this.d.store.readGrants(person) });
  }

  /** Forget one of them; a folder never allowed changes nothing, so no key is needed (AS16). */
  forgetRead(person: string, folder: string): Result<ReadGrants> {
    this.d.store.forgetRead(person, folder);
    return ok({ folders: this.d.store.readGrants(person) });
  }

  /**
   * The configured agent, checked now (AS18). Checks asked while one runs share it, so many people
   * pressing Check start one agent process.
   */
  agent(): Promise<Result<AgentCheck>> {
    this.checking ??= this.d
      .check()
      .then((found): Result<AgentCheck> => ok({ ...found, checkedAt: iso(this.d.now()) }))
      .finally(() => {
        this.checking = undefined;
      });
    return this.checking;
  }

  /** What the person chose for their own conversations (AS17). */
  settings(person: string): Result<AssistantSettings> {
    return ok(this.d.store.settings(person));
  }

  /** Keep the person's choice; it applies from their next turn. */
  saveSettings(person: string, key: string, body: AssistantSettings): Result<AssistantSettings> {
    return this.once(person, key, { settings: body }, AssistantSettings, () => {
      this.d.store.saveSettings(person, body.model, this.d.now());
      return { r: ok(this.d.store.settings(person)) };
    });
  }

  /** Turns running now. */
  running(): number {
    return this.live.size;
  }

  /* ─────────── reads ─────────── */

  list(person: string, q: ConversationPageQuery): Result<ConversationPage> {
    const rows = this.d.store.list(person, { profile: q.profile, ref: q.ref, before: q.before, limit: q.limit + 1 });
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return ok({ conversations: page.map(view), ...(rows.length > q.limit && last !== undefined ? { next: last.id } : {}) });
  }

  get(person: string, id: string): Result<Conversation> {
    const c = this.own(person, id);
    return c.ok ? ok(view(c.value)) : c;
  }

  events(person: string, id: string, after: number, limit: number): Result<AssistantEventPage> {
    const c = this.own(person, id);
    if (!c.ok) return c;
    return ok({ conversation: id, events: this.d.store.events(id, after, limit), last: c.value.last });
  }

  /** The conversation, when it is the person's (AS2). Another's and none answer alike: nothing to learn by asking. */
  own(person: string, id: string): Result<ConversationRecord> {
    const c = this.d.store.conversation(id);
    return c?.person === person ? ok(c) : fail('not_found', `You have no conversation ${id}.`);
  }

  /* ─────────── commands ─────────── */

  create(person: string, key: string, body: NewConversation): Result<Conversation> {
    return this.once(person, key, { create: body }, Conversation, () => {
      const p = this.d.profiles[body.profile];
      if (p === undefined) return { r: fail('not_found', `There is no profile "${body.profile}". Ask for the profiles this Assistant has: GET /v1/profiles.`) };
      if (p.needsRef && body.ref === undefined) return { r: fail('invalid', `A conversation of profile "${body.profile}" says what it is about: give a ref.`) };
      const c = this.d.store.create({ id: `c-${this.d.id()}`, person, profile: body.profile, ref: body.ref, title: body.title ?? 'New conversation', titled: body.title !== undefined, createdAt: this.d.now() });
      return { r: ok(view(c)) };
    });
  }

  /**
   * The person's message: starts a turn (AS4). The answer comes when `turn.started` is stored;
   * the turn goes on after it. `grant` (from the Gateway) is for this turn's tool servers only and
   * is never part of the request's fingerprint, never stored.
   */
  send(person: string, key: string, id: string, message: SendMessage, grant?: string): Result<TurnAnswer> {
    return this.once(person, key, { send: id, message }, TurnAnswer, () => {
      const c = this.own(person, id);
      if (!c.ok) return { r: c };
      if (this.closing) return { r: fail('unavailable', 'The Assistant is shutting down. Send it again in a moment.') };
      if (c.value.state === 'running') return { r: fail('conflict', `Conversation ${id} is in a turn. Wait for it to end, or stop it, then send.`) };
      if (this.live.size >= this.d.maxTurns) return { r: fail('unavailable', `The Assistant is running ${String(this.d.maxTurns)} turns, its most at once. Send it again in a moment.`) };
      const turn = `t-${this.d.id()}`;
      const at = this.d.now();
      const started: NewEvent = {
        type: 'turn.started',
        at: iso(at),
        conversation: id,
        turn,
        by: person,
        text: message.text,
        attachments: message.attachments.map((a) => ({ name: a.name, kind: a.kind, chars: a.kind === 'text' ? a.text.length : a.data.length })),
        mode: message.mode,
      };
      const written = this.d.store.append(id, [started], at, { state: 'running', turn, turns: c.value.turns + 1, ...(!c.value.titled && c.value.turns === 0 ? { title: titleOf(message.text) } : {}) });
      const seq = written.at(-1)?.seq ?? c.value.last;
      return {
        r: ok({ conversation: id, turn, seq }),
        then: () => {
          this.d.hub.publish(id, written);
          this.begin(c.value, turn, message, grant);
        },
      };
    });
  }

  /** Stop the conversation's turn (AS10). Its end is written when the agent has stopped. */
  stop(person: string, key: string, id: string): Result<TurnAnswer> {
    return this.once(person, key, { stop: id }, TurnAnswer, () => {
      const c = this.own(person, id);
      if (!c.ok) return { r: c };
      const l = this.live.get(id);
      if (l === undefined) return { r: fail('conflict', `Conversation ${id} has no turn running.`) };
      return { r: ok({ conversation: id, turn: l.turn, seq: c.value.last }), then: () => { this.abort(l, 'person'); } };
    });
  }

  /** The person's answer to an open question (AS9). */
  answer(person: string, key: string, id: string, a: QuestionAnswer): Result<TurnAnswer> {
    return this.once(person, key, { answer: id, a }, TurnAnswer, () => {
      const c = this.own(person, id);
      if (!c.ok) return { r: c };
      const l = this.live.get(id);
      const q = l?.questions.get(a.question);
      if (l === undefined || q === undefined) return { r: fail('conflict', `Question ${a.question} is not open: it was answered, or its turn ended.`) };
      if (a.option !== null && !q.options.has(a.option)) return { r: fail('invalid', `Question ${a.question} has no option "${a.option}". Its options: ${[...q.options].join(', ')}.`) };
      return { r: ok({ conversation: id, turn: l.turn, seq: c.value.last }), then: () => { q.close(a.option, 'person'); } };
    });
  }

  /** Forget a conversation, its log and its files (AS13). Not while it is in a turn. */
  remove(person: string, key: string, id: string): Result<{ conversation: string }> {
    return this.once(person, key, { remove: id }, Removed, () => {
      const c = this.own(person, id);
      if (!c.ok) return { r: c };
      if (c.value.state === 'running') return { r: fail('conflict', `Conversation ${id} is in a turn. Stop it first.`) };
      this.d.store.delete(id);
      return {
        r: ok({ conversation: id }),
        then: () => {
          this.d.hub.end(id);
          this.d.files.remove(id).catch((e: unknown) => {
            this.d.report(`Could not remove the files of conversation ${id}`, e);
          });
        },
      };
    });
  }

  /**
   * What a restart finds (AS11): a conversation left `running` by a process that stopped. Its open
   * questions close (by `restart`) and its turn ends `interrupted`; the agent's session is kept, so
   * the next message continues it. Answers how many turns it ended.
   */
  recover(): number {
    const left = this.d.store.running();
    for (const c of left) {
      const turn = c.turn ?? 'unknown';
      const at = this.d.now();
      const open = new Set<string>();
      // a turn writes at most eventsPerTurn events, so all of this one's are in the last that many
      let after = Math.max(0, c.last - ASSISTANT_LIMITS.eventsPerTurn);
      for (let i = 0; i < ASSISTANT_LIMITS.eventsPerTurn / ASSISTANT_LIMITS.page + 1; i++) {
        const page = this.d.store.events(c.id, after, ASSISTANT_LIMITS.page);
        for (const e of page) {
          if (e.turn !== turn) continue;
          if (e.type === 'question') open.add(e.question);
          if (e.type === 'answered') open.delete(e.question);
        }
        const last = page.at(-1);
        if (last === undefined || page.length < ASSISTANT_LIMITS.page) break;
        after = last.seq;
      }
      const events: NewEvent[] = [...open].map((q): NewEvent => ({ type: 'answered', at: iso(at), conversation: c.id, turn, question: q, option: null, by: 'restart' }));
      events.push({ type: 'turn.ended', at: iso(at), conversation: c.id, turn, outcome: 'interrupted', error: 'The Assistant stopped while this turn ran. What the agent did in it is not known; send the message again to go on.' });
      this.d.store.append(c.id, events, at, { state: 'idle', turn: null });
    }
    return left.length;
  }

  /** Stop every turn and wait for each to write its end (shutdown). */
  async close(): Promise<void> {
    this.closing = true;
    const all = [...this.live.values()];
    for (const l of all) this.abort(l, 'shutdown');
    await Promise.all(all.map((l) => l.done));
  }

  /* ─────────── a turn ─────────── */

  private begin(c: ConversationRecord, turn: string, message: SendMessage, grant: string | undefined): void {
    const l: Live = { conversation: c.id, turn, mode: message.mode, stop: new AbortController(), why: undefined, questions: new Map(), done: Promise.resolve() };
    this.live.set(c.id, l);
    l.done = this.drive(c, l, message, grant)
      .catch((e: unknown) => {
        this.d.report(`Turn ${turn} of conversation ${c.id} could not write its end`, e);
      })
      .finally(() => {
        this.live.delete(c.id);
      });
  }

  private abort(l: Live, why: Why): void {
    if (l.stop.signal.aborted) return;
    l.why = why;
    l.stop.abort();
  }

  private async drive(c: ConversationRecord, l: Live, message: SendMessage, grant: string | undefined): Promise<void> {
    const id = c.id;
    const turn = l.turn;
    let written = 0;
    let buf: { text: string; thought: boolean; parent: string | undefined } | undefined;
    let qn = 0;
    const stopDeadline = this.d.after(this.d.turnDeadlineMs, () => {
      this.abort(l, 'deadline');
    });

    /** Store events and publish them; a turn near its bound is stopped (AS6). */
    const write = (events: NewEvent[], patch?: Parameters<AssistantStore['append']>[3]): void => {
      if (events.length === 0) return;
      const at = this.d.now();
      const out = this.d.store.append(id, events, at, patch);
      written += out.length;
      this.d.hub.publish(id, out);
      // room is kept for the words held, a notice, the questions' ends and the turn's end
      if (written >= ASSISTANT_LIMITS.eventsPerTurn - 64 && l.why === undefined) {
        this.abort(l, 'bound');
      }
    };
    const head = () => ({ at: iso(this.d.now()), conversation: id, turn });
    const flush = (): void => {
      if (buf === undefined) return;
      const b = buf;
      buf = undefined;
      const t = b.text.trim();
      if (t === '') return;
      const events: NewEvent[] = [];
      for (let i = 0; i < t.length; i += ASSISTANT_LIMITS.textChars) events.push({ type: 'text', ...head(), text: t.slice(i, i + ASSISTANT_LIMITS.textChars), thought: b.thought, ...(b.parent !== undefined ? { parent: b.parent } : {}) });
      write(events);
    };

    const report = (u: Update): void => {
      if (l.why === 'bound') return;
      try {
        if (u.kind === 'say') {
          for (let i = 0; i < u.text.length; i += ASSISTANT_LIMITS.textChars) this.d.hub.delta({ conversation: id, turn, text: u.text.slice(i, i + ASSISTANT_LIMITS.textChars), thought: u.thought, ...(u.parent !== undefined ? { parent: u.parent } : {}) });
          if (buf !== undefined && (buf.thought !== u.thought || buf.parent !== u.parent)) flush();
          buf ??= { text: '', thought: u.thought, parent: u.parent };
          buf.text += u.text;
          // bounded: a piece is written once it is a whole event long
          if (buf.text.length >= ASSISTANT_LIMITS.textChars * 4) flush();
          return;
        }
        flush();
        switch (u.kind) {
          case 'session':
            write([{ type: 'session', ...head(), session: clip(u.session), resumed: u.resumed }], { session: u.session });
            return;
          case 'tool':
            write([
              {
                type: 'tool',
                ...head(),
                call: clip(u.call),
                title: clip(u.title),
                status: u.status,
                ...(u.toolKind !== undefined ? { kind: clip(u.toolKind) } : {}),
                ...(u.parent !== undefined ? { parent: clip(u.parent) } : {}),
                ...(u.error !== undefined ? { error: clip(u.error) } : {}),
                ...(u.server !== undefined ? { server: clip(u.server) } : {}),
                ...(u.tool !== undefined ? { tool: clip(u.tool) } : {}),
                ...(u.result !== undefined ? { result: clip(u.result) } : {}),
              },
            ]);
            return;
          case 'plan':
            write([{ type: 'plan', ...head(), entries: u.entries }]);
            return;
          case 'notice':
            write([{ type: 'notice', ...head(), text: clip(u.text) }]);
            return;
        }
      } catch (e) {
        // the story cannot be written (the store failed): the turn stops rather than run unrecorded
        this.d.report(`Could not write turn ${turn} of conversation ${id}`, e);
        this.abort(l, 'bound');
      }
    };

    /** A question to the person (AS9); resolves with their option, or null. */
    const question = (q: { title: string; detail?: string; options: ReadonlyArray<{ id: string; label: string; kind?: string }>; kind: QuestionKind; folder?: string }): Promise<string | null> => {
      flush();
      if (l.stop.signal.aborted) return Promise.resolve(null);
      qn += 1;
      const question = `${turn}-q${String(qn)}`;
      const options = q.options.slice(0, 20).map((o) => ({ id: o.id, label: clip(o.label), ...(o.kind !== undefined ? { kind: clip(o.kind) } : {}) }));
      return new Promise<string | null>((resolve) => {
        let open = true;
        const close = (option: string | null, by: AnsweredBy): void => {
          if (!open) return;
          open = false;
          cancel();
          l.questions.delete(question);
          l.stop.signal.removeEventListener('abort', onAbort);
          try {
            write([{ type: 'answered', ...head(), question, option, by }]);
          } catch (e) {
            this.d.report(`Could not write the answer to ${question}`, e);
          }
          resolve(option);
        };
        const onAbort = (): void => {
          close(null, l.why === 'person' ? 'stop' : 'turn-ended');
        };
        const cancel = this.d.after(this.d.questionDeadlineMs, () => {
          close(null, 'deadline');
        });
        try {
          write([{ type: 'question', ...head(), question, title: clip(q.title), ...(q.detail !== undefined ? { detail: clip(q.detail) } : {}), options, ...(q.kind !== 'permission' ? { kind: q.kind } : {}), ...(q.folder !== undefined ? { folder: q.folder.slice(0, 4096) } : {}) }]);
        } catch (e) {
          this.d.report(`Could not write question ${question}`, e);
          open = false;
          cancel();
          resolve(null);
          return;
        }
        l.questions.set(question, { options: new Set(options.map((o) => o.id)), close });
        l.stop.signal.addEventListener('abort', onAbort, { once: true });
      });
    };

    // set once the turn's profile and folder are known (before the runner starts, so before any ask)
    let profile: Profile | undefined;
    let cwd = '';
    let modeFile: string | undefined;
    const once: string[] = [];
    let editAsked: Promise<boolean> | undefined;
    const named = pathsInMessage(message.text);

    /** The person opens edit mode, once per turn however many calls want it (AS15). */
    const openEdit = (server: string): Promise<boolean> => {
      editAsked ??= question({ title: `Let the agent change what ${server} edits?`, detail: 'This turn may only read. Open edit mode to let the agent make its change.', options: EDIT_OPTIONS, kind: 'edit-mode' }).then(async (choice) => {
        if (choice !== 'open') return false;
        l.mode = 'edit';
        if (modeFile !== undefined) await this.d.files.mode(turn, 'edit');
        write([{ type: 'mode', ...head(), mode: 'edit' }]);
        return true;
      });
      return editAsked;
    };

    /** The agent asks before it acts: the profile's permissions decide what reaches the person (AS14). */
    const ask = async (q: Ask): Promise<string | null> => {
      flush();
      const p = profile;
      if (p === undefined || l.stop.signal.aborted) return null;
      const real = (x: string): Promise<string> => this.d.files.real(isAbsolute(x) ? x : join(cwd, x));
      const [paths, files, open] = await Promise.all([
        Promise.all(q.paths.map(real)),
        Promise.all(named.map(real)),
        Promise.all([...(p.reads?.folders ?? []), ...this.d.store.readGrants(c.person), ...once, cwd].map(real)),
      ]);
      const d = decide(p, q, { mode: l.mode, open, files, paths });
      switch (d.act) {
        case 'answer':
          if (d.notice !== undefined) write([{ type: 'notice', ...head(), text: clip(d.notice) }]);
          return d.option;
        case 'ask':
          return question({ title: q.title, ...(q.detail !== undefined ? { detail: q.detail } : {}), options: q.options, kind: 'permission' });
        case 'edit-mode':
          return (await openEdit(q.server ?? 'the tool')) ? optionOf(q, 'allow') : optionOf(q, 'reject');
        case 'read': {
          const folder = q.toolKind === 'search' ? d.folder : dirname(d.folder);
          const choice = await question({ title: `Read ${d.shown}`, detail: d.shown, options: READ_OPTIONS, kind: 'read', folder });
          if (choice === 'always' && !this.d.store.grantRead(c.person, folder, this.d.now())) {
            // AA14: the person's list is full: allowed for this turn only, and said so
            once.push(folder);
            write([{ type: 'notice', ...head(), text: `${folder} is allowed for this turn only: you already always allow ${String(READ_GRANTS_MAX)} folders. Forget one to keep another.` }]);
          }
          if (choice === 'once') once.push(folder);
          return choice === 'once' || choice === 'always' ? optionOf(q, 'allow') : optionOf(q, 'reject');
        }
      }
    };

    let end: { outcome: TurnOutcome; result?: TurnEnd; error?: string };
    let grantFile: string | undefined;
    try {
      profile = this.d.profiles[c.profile];
      // a conversation outlives a change of configuration: a profile that is gone is said plainly
      if (profile === undefined) throw new Error(`This conversation's profile "${c.profile}" is no longer configured on this Assistant.`);
      cwd = await this.d.files.folder(id);
      const prompt = await this.d.files.prompt(id, turn, message);
      const instructions = profile.instructions === undefined ? undefined : { text: await this.d.files.instructions(profile.instructions), via: profile.via };
      if (grant !== undefined) grantFile = await this.d.files.grant(turn, grant);
      if (profile.gate !== undefined) modeFile = await this.d.files.mode(turn, l.mode);
      const servers = bindServers(this.d.servers, profile.servers, { person: c.person, conversation: id, ...(c.ref !== undefined ? { ref: c.ref } : {}), ...(grantFile !== undefined ? { grantFile } : {}), ...(modeFile !== undefined ? { modeFile } : {}) });
      if (l.stop.signal.aborted) throw new Error('Stopped.');
      const model = this.d.store.settings(c.person).model;
      const result = await this.d.runner({ conversation: id, turn, cwd, prompt, session: c.session, instructions, servers, ...(profile.meta !== undefined ? { meta: profile.meta } : {}), ...(model !== null ? { model } : {}), signal: l.stop.signal, report, ask });
      end = l.why === undefined ? { outcome: 'done', result } : this.aborted(l.why);
    } catch (e) {
      end = l.why === undefined ? { outcome: 'failed', error: e instanceof Error ? e.message : String(e) } : this.aborted(l.why);
    } finally {
      stopDeadline();
      if (grantFile !== undefined) await this.d.files.dropGrant(turn).catch((e: unknown) => { this.d.report(`Could not remove the grant file of turn ${turn}`, e); });
      if (modeFile !== undefined) await this.d.files.dropMode(turn).catch((e: unknown) => { this.d.report(`Could not remove the mode file of turn ${turn}`, e); });
    }
    if (l.why === 'bound') buf = undefined;
    else flush();
    // the turn is over for every decision from here: a message sent once its end is seen finds room
    this.live.delete(id);
    for (const q of [...l.questions.values()]) q.close(null, 'turn-ended');
    const r = end.result;
    write(
      [
        {
          type: 'turn.ended',
          ...head(),
          outcome: end.outcome,
          ...(r !== undefined ? { stopReason: clip(r.stopReason) } : {}),
          ...(end.error !== undefined ? { error: clip(end.error) } : {}),
          ...(r?.tokens !== undefined ? { tokens: r.tokens } : {}),
          ...(r?.model !== undefined ? { model: clip(r.model) } : {}),
          ...(r?.agent !== undefined ? { agent: clip(r.agent) } : {}),
        },
      ],
      { state: 'idle', turn: null },
    );
  }

  private aborted(why: Why): { outcome: TurnOutcome; error?: string } {
    switch (why) {
      case 'person':
        return { outcome: 'stopped' };
      case 'deadline':
        return { outcome: 'failed', error: `The turn ran past its deadline of ${String(Math.round(this.d.turnDeadlineMs / 60_000))} minutes and was stopped.` };
      case 'bound':
        return { outcome: 'failed', error: `The turn wrote ${String(ASSISTANT_LIMITS.eventsPerTurn - 64)} events, the most one turn may, and was stopped.` };
      case 'shutdown':
        return { outcome: 'interrupted', error: 'The Assistant shut down while this turn ran. Send the message again to go on.' };
    }
  }

  /* ─────────── idempotency (AS3) ─────────── */

  /**
   * Do `f` once per (person, key): the same key and request answer what they answered the first
   * time (refusals too); the same key with another request is a conflict. The decision, its writes
   * and the kept answer are one transaction; `then` runs after it commits.
   */
  private once<T>(person: string, key: string, request: unknown, schema: z.ZodType<T>, f: () => { r: Result<T>; then?: () => void }): Result<T> {
    const fp = fingerprint(request);
    let then: (() => void) | undefined;
    const r = this.d.store.atomically((): Result<T> => {
      const kept = this.d.store.recall(person, key);
      if (kept !== undefined) {
        if (kept.fingerprint !== fp) return fail('conflict', `The idempotency key "${key}" was used for another request. Use a new key for a new request.`);
        // what was kept is proven like any read (R4): a kept answer the contract no longer allows is a fault
        const k = z.union([z.strictObject({ ok: z.literal(true), value: schema }), z.strictObject({ ok: z.literal(false), error: ServiceErrorSchema })]).safeParse(JSON.parse(kept.answer));
        if (!k.success) throw new StoreFault(`The answer kept under key "${key}" is not one this Assistant gives: ${k.error.message}`);
        return k.data.ok ? ok(k.data.value) : { ok: false, error: dropUndefined(k.data.error) };
      }
      const out = f();
      then = out.then;
      // a refusal that may pass later (unavailable) is not kept: the same key may try again
      if (out.r.ok || out.r.error.code !== 'unavailable') this.d.store.remember(person, key, fp, JSON.stringify(out.r));
      return out.r;
    });
    then?.();
    return r;
  }
}

/** A conversation as the contract shows it. */
export function view(c: ConversationRecord): Conversation {
  return { id: c.id, profile: c.profile, ...(c.ref !== undefined ? { ref: c.ref } : {}), title: c.title, state: c.state, last: c.last, turns: c.turns, createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt) };
}
