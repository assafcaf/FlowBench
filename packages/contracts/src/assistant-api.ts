/**
 * The Assistant's API, `assistant-api/1.0` (docs/assistant-spec.md): conversations a person has
 * with an agent inside FlowBench (the editor's Assistant, Ask on a run, a run's review), kept by the
 * Assistant service in its own database and reached only through the Gateway (ADR-0021's pattern:
 * a service token, and the person the Gateway proved, named in `PERSON_HEADER`).
 *
 * Nothing here knows an agent or a purpose. A conversation names a **profile**: what the service's
 * configuration says that kind of conversation gets (instructions, the tool servers it binds). An
 * optional **ref** names what it is about (a project, a run) and is passed to those tool servers.
 *
 * A conversation is a log of events, gap-free by `seq`, one turn at a time. The person's message
 * starts a turn; the agent's words, tool calls, plan and questions follow; one `turn.ended` ends it.
 */
import { z } from 'zod';
import { ok, type Result } from './envelope.js';
import { Person } from './gateway-api.js';
import { isSkipped, readAnswer, readEvent } from './readers.js';
import { VERSIONS } from './versions.gen.js';

// The version is worked out from changes/assistant-api/ (one file per change, ADR-0055 item 7); that folder is its history.
export const ASSISTANT_CONTRACT = VERSIONS['assistant-api'];
export const ASSISTANT_SERVICE = 'assistant-api';

/** The header the Gateway names the acting person in. The Assistant trusts it only with the service token. */
export const PERSON_HEADER = 'flowbench-person';

/** Bounds of the API (rule R5). Reaching one is a refusal that names it. Each is an assumption (AS rows). */
export const ASSISTANT_LIMITS = {
  /** AS1: a request body: a message with its attachments, as JSON text. */
  bodyBytes: 48 * 1024 * 1024,
  /** AS2: the person's message. */
  messageChars: 100_000,
  /** AS3: attachments with one message, and their sizes (text as text, the rest as base64). */
  attachments: 20,
  textAttachmentChars: 256 * 1024,
  imageAttachmentChars: 7 * 1024 * 1024,
  fileAttachmentChars: 28 * 1024 * 1024,
  /** AS3: every attachment of one message together, as sent. */
  attachmentsChars: 40 * 1024 * 1024,
  /** AS4: a conversation's title. */
  titleChars: 120,
  /** AS5: events and conversations in one page. */
  page: 1000,
  defaultPage: 100,
  conversationPage: 100,
  defaultConversationPage: 50,
  /** AS6: events one turn may write; past it the turn is stopped and says why. */
  eventsPerTurn: 20_000,
  /** AS7: one text event's length; longer text is split into several events. */
  textChars: 16 * 1024,
  /** AS8: live streams of one conversation at once, and events a stream may hold unsent. */
  streamsPerConversation: 16,
  streamBacklog: 1000,
  /** An id, a key. */
  idChars: 200,
} as const;

/** A profile's name, as the service's configuration names it (`editor`, `run-ask`, `run-review`…). */
export const ProfileName = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'a profile is 1 to 40 lower-case letters, digits or "-", starting with a letter');
/**
 * The profile of a run's talk with its orchestrator (Ask beside a run): its ref names the run
 * (`<run>` or `<run>:<card>`). The Gateway records such a talk when the person opens it, and a
 * turn of it gets a grant for that one run's controls (ADR-0060, GW20).
 */
export const RUN_TALK_PROFILE = 'run-ask';
/** What a conversation is about: an id of another service (a project, a run). Never a path. */
export const Ref = z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/, 'a ref is 1 to 200 letters, digits, ".", ":", "_" or "-"');
/** A conversation's id, a turn's id, a question's id. */
export const ConversationId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/, 'an id is 1 to 100 letters, digits, "-" or "_"').meta({ direction: 'command' });
export const TurnId = ConversationId;
export const QuestionId = ConversationId;

const title = z.string().trim().min(1).max(ASSISTANT_LIMITS.titleChars);
const iso = z.iso.datetime({ offset: true });
const seq = z.number().int().nonnegative();
const base64 = (max: number) => z.string().max(max).regex(/^[A-Za-z0-9+/]*={0,2}$/, 'is base64');
const fileName = z.string().min(1).max(255).regex(/^[^\0/\\]+$/, 'a file name has no "/", "\\" or NUL');

/** `POST /v1/conversations`: a new conversation of a profile, maybe about something. */
export const NewConversation = z.strictObject({ profile: ProfileName, ref: Ref.optional(), title: title.optional() }).meta({ direction: 'command' });
export type NewConversation = z.infer<typeof NewConversation>;

/** Where a conversation is: waiting for the person, or in a turn. */
export const ConversationState = z.enum(['idle', 'running']);
export type ConversationState = z.infer<typeof ConversationState>;

export const Conversation = z.strictObject({
  id: ConversationId,
  profile: ProfileName,
  ref: Ref.optional(),
  /** The title given, or the start of the first message. */
  title,
  state: ConversationState,
  /** The seq of its last event (0: none yet). */
  last: seq,
  turns: z.number().int().nonnegative(),
  createdAt: iso,
  updatedAt: iso,
});
export type Conversation = z.infer<typeof Conversation>;

/** `GET /v1/conversations`: the person's conversations, newest change first, filtered by profile and ref. */
export const ConversationPageQuery = z.strictObject({
  profile: ProfileName.optional(),
  ref: Ref.optional(),
  /** The `next` of the page before. */
  before: ConversationId.optional(),
  limit: z.coerce.number().int().min(1).max(ASSISTANT_LIMITS.conversationPage).default(ASSISTANT_LIMITS.defaultConversationPage),
}).meta({ direction: 'command' });
export type ConversationPageQuery = z.infer<typeof ConversationPageQuery>;
export const ConversationPage = z.strictObject({ conversations: z.array(Conversation).max(ASSISTANT_LIMITS.conversationPage), next: ConversationId.optional() });
export type ConversationPage = z.infer<typeof ConversationPage>;

/** A file sent with a message: text (read by the client), an image the agent sees, or any other file saved for the agent to read. */
export const Attachment = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), name: fileName, text: z.string().max(ASSISTANT_LIMITS.textAttachmentChars) }),
  z.strictObject({ kind: z.literal('image'), name: fileName, mediaType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']), data: base64(ASSISTANT_LIMITS.imageAttachmentChars) }),
  z.strictObject({ kind: z.literal('file'), name: fileName, data: base64(ASSISTANT_LIMITS.fileAttachmentChars) }),
]);
export type Attachment = z.infer<typeof Attachment>;

/** What the log keeps of an attachment: never its content. */
export const AttachmentNote = z.strictObject({ name: fileName, kind: z.enum(['text', 'image', 'file']), chars: z.number().int().nonnegative() });
export type AttachmentNote = z.infer<typeof AttachmentNote>;

/** 1.1: whether a turn may change what the profile's gated tool server changes. */
export const TurnMode = z.enum(['ask', 'edit']);
export type TurnMode = z.infer<typeof TurnMode>;

/** `POST /v1/conversations/<id>/turns`: the person's message, which starts a turn. */
export const SendMessage = z
  .strictObject({
    text: z.string().trim().min(1).max(ASSISTANT_LIMITS.messageChars),
    attachments: z.array(Attachment).max(ASSISTANT_LIMITS.attachments).default([]),
    /**
     * 1.1: whether this turn may change what the profile's gated tool server changes (`edit`), or
     * only read it (`ask`, the default). In `ask`, a change the agent wants is asked of the person
     * first (a question of kind `edit-mode`); their yes turns the rest of the turn into `edit`.
     */
    mode: TurnMode.default('ask'),
  })
  .refine((m) => m.attachments.reduce((n, a) => n + (a.kind === 'text' ? a.text.length : a.data.length), 0) <= ASSISTANT_LIMITS.attachmentsChars, {
    error: `the attachments together are larger than ${String(ASSISTANT_LIMITS.attachmentsChars)} characters`,
    path: ['attachments'],
  }).meta({ direction: 'command' });
export type SendMessage = z.infer<typeof SendMessage>;
export type SendMessageInput = z.input<typeof SendMessage>;

/** What a command answers: the conversation, the turn it concerns, and the seq of its last event once it was recorded. */
export const TurnAnswer = z.strictObject({ conversation: ConversationId, turn: TurnId, seq });
export type TurnAnswer = z.infer<typeof TurnAnswer>;

/** `POST /v1/conversations/<id>/answers`: the person's answer to a question (`option: null` declines it). */
export const QuestionAnswer = z.strictObject({ question: QuestionId, option: z.string().min(1).max(ASSISTANT_LIMITS.idChars).nullable() }).meta({ direction: 'command' });
export type QuestionAnswer = z.infer<typeof QuestionAnswer>;

/** A profile as a client may list it (`GET /v1/profiles`): its name and what it is for. Never its configuration. */
export const ProfileView = z.strictObject({
  name: ProfileName,
  description: z.string().min(1).max(500),
  /** 1.1: the folders its agent reads without asking, and whether it asks before reading anywhere else (absent: it reads nothing on disk but what a conversation was sent). */
  reads: z.strictObject({ folders: z.array(z.string().min(1).max(4096)).max(100), asks: z.boolean() }).optional(),
  /** 1.1: whether its turns can be `ask` or `edit` (it has a gated tool server). */
  modes: z.boolean().optional(),
});
export type ProfileView = z.infer<typeof ProfileView>;
export const ProfileList = z.strictObject({ profiles: z.array(ProfileView).max(100) });
export type ProfileList = z.infer<typeof ProfileList>;

/** 1.1 `GET /v1/read-grants`, `DELETE /v1/read-grants?folder=`: the folders a person told the Assistant it may always read. */
export const ReadGrants = z.strictObject({ folders: z.array(z.string().min(1).max(4096)).max(1000) });
export type ReadGrants = z.infer<typeof ReadGrants>;
export const ForgetReadGrant = z.strictObject({ folder: z.string().min(1).max(4096) }).meta({ direction: 'command' });

/** 1.3: a model the agent offers, as the agent names it (ACP's model option). */
export const ModelChoice = z.strictObject({ value: z.string().min(1).max(200), name: z.string().min(1).max(200), description: z.string().min(1).max(500).optional() });
export type ModelChoice = z.infer<typeof ModelChoice>;

/**
 * 1.3 `GET /v1/agent`: the agent the Assistant is configured to run, as it answered when the service
 * started it, opened a session in an empty folder and closed it (no prompt, so no tokens). A check
 * that could not start or reach the agent is `ok: false` with why: an answer, not a failed request.
 */
export const AgentCheck = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    /** The agent's name for itself (ACP `agentInfo.title`, else `name`). */
    name: z.string().min(1).max(200),
    version: z.string().min(1).max(100).optional(),
    /** The models it offers and the one a new session starts with; null when it offers no choice. */
    models: z.strictObject({ current: z.string().min(1).max(200), options: z.array(ModelChoice).max(500) }).nullable(),
    /** How it says it can be signed in (ACP `authMethods`, by name). */
    signIn: z.array(z.string().min(1).max(200)).max(20),
    checkedAt: iso,
  }),
  z.strictObject({ ok: z.literal(false), error: z.string().min(1).max(2000), checkedAt: iso }),
]);
export type AgentCheck = z.infer<typeof AgentCheck>;

/**
 * 1.3 `GET /v1/settings`, `PUT /v1/settings`: what a person chose for their own conversations.
 * `model`: the model each new turn's session is set to when the agent offers it; null keeps the agent's own default.
 */
export const AssistantSettings = z.strictObject({ model: z.string().min(1).max(200).nullable() }).meta({ direction: 'command' });
export type AssistantSettings = z.infer<typeof AssistantSettings>;

/** 1.1: what a question is about: a permission the agent asked (`permission`), a read outside the open folders (`read`), or a change while the turn may only read (`edit-mode`). */
export const QuestionKind = z.enum(['permission', 'read', 'edit-mode']);
export type QuestionKind = z.infer<typeof QuestionKind>;

/* ─────────── events ─────────── */

/** How a turn ended. `interrupted`: the service stopped while it ran (a crash or a restart); the agent's work in it is not known. */
export const TurnOutcome = z.enum(['done', 'failed', 'stopped', 'interrupted']);
export type TurnOutcome = z.infer<typeof TurnOutcome>;

/** Who closed a question: the person, Stop, its deadline, the turn's end, or a restart of the service. */
export const AnsweredBy = z.enum(['person', 'stop', 'deadline', 'turn-ended', 'restart']);
export type AnsweredBy = z.infer<typeof AnsweredBy>;

const text = z.string().min(1).max(ASSISTANT_LIMITS.textChars);
const short = z.string().min(1).max(2000);
const count = z.number().int().nonnegative();
/** Tokens as the agent's harness counts them; each absent when it does not say (never a guessed 0). */
const Tokens = z.strictObject({ input: count, output: count, cacheRead: count.optional(), cacheWrite: count.optional() });

const head = { seq: z.number().int().positive(), at: iso, conversation: ConversationId, turn: TurnId };

/** One event of a conversation, as stored and as it travels. */
export const AssistantEvent = z.discriminatedUnion('type', [
  /** The person's message, which started the turn. */
  z.strictObject({ ...head, type: z.literal('turn.started'), by: Person, text: z.string().min(1).max(ASSISTANT_LIMITS.messageChars), attachments: z.array(AttachmentNote).max(ASSISTANT_LIMITS.attachments), mode: TurnMode.optional() }),
  /** 1.1: the person opened edit mode during the turn (their yes to an `edit-mode` question). */
  z.strictObject({ ...head, type: z.literal('mode'), mode: TurnMode }),
  /** The agent session the turn runs in; `resumed`: the conversation's earlier session went on. */
  z.strictObject({ ...head, type: z.literal('session'), session: short, resumed: z.boolean() }),
  /** What the agent said (`thought`: its reasoning, when its harness streams it); `parent`: a subagent's call. */
  z.strictObject({ ...head, type: z.literal('text'), text, thought: z.boolean(), parent: short.optional() }),
  /** The agent's plan, whole, each time it changes. */
  z.strictObject({ ...head, type: z.literal('plan'), entries: z.array(z.strictObject({ text: short, state: z.enum(['pending', 'running', 'done']) })).max(200) }),
  /** A tool call, when it starts and when it ends (`call` names it across both). */
  z.strictObject({
    ...head,
    type: z.literal('tool'),
    call: short,
    title: short,
    kind: short.optional(),
    status: z.enum(['running', 'completed', 'failed']),
    parent: short.optional(),
    error: short.optional(),
    /** 1.1: the profile's tool server and the tool, when the call is one of theirs. */
    server: short.optional(),
    tool: short.optional(),
    /** 1.1: what the tool answered (its text, at most 2000 characters, its start kept), when it ended. */
    result: short.optional(),
  }),
  /** The agent asks the person before it acts. */
  z.strictObject({
    ...head,
    type: z.literal('question'),
    question: QuestionId,
    title: short,
    detail: short.optional(),
    options: z.array(z.strictObject({ id: z.string().min(1).max(ASSISTANT_LIMITS.idChars), label: short, kind: short.optional() })).min(1).max(20),
    /** 1.1: what it is about (absent: `permission`); `folder`: what "always" opens, for a read. */
    kind: QuestionKind.optional(),
    folder: z.string().min(1).max(4096).optional(),
  }),
  /** The question closed: the option chosen, or none. */
  z.strictObject({ ...head, type: z.literal('answered'), question: QuestionId, option: z.string().min(1).max(ASSISTANT_LIMITS.idChars).nullable(), by: AnsweredBy }),
  /** A note from the service or the agent (a session that could not go on, a bound reached). */
  z.strictObject({ ...head, type: z.literal('notice'), text: short }),
  /** 1.2: `agent`, the agent's own name for itself (ACP `agentInfo`), when it gave one. */
  z.strictObject({ ...head, type: z.literal('turn.ended'), outcome: TurnOutcome, stopReason: short.optional(), error: short.optional(), tokens: Tokens.optional(), model: short.optional(), agent: short.optional() }),
])
  // ADR-0055: a minor version may add an event type; a reader skips one it does not know (readEvent)
  .meta({ open: true });
export type AssistantEvent = z.infer<typeof AssistantEvent>;
export type AssistantEventType = AssistantEvent['type'];

/** `GET /v1/conversations/<id>/events`: events with seq above `after`, at most `limit`. */
export const AssistantEventPageQuery = z.strictObject({ after: z.coerce.number().int().nonnegative().default(0), limit: z.coerce.number().int().min(1).max(ASSISTANT_LIMITS.page).default(ASSISTANT_LIMITS.defaultPage) }).meta({ direction: 'command' });
export const AssistantEventPage = z.strictObject({ conversation: ConversationId, events: z.array(AssistantEvent).max(ASSISTANT_LIMITS.page), last: seq });
export type AssistantEventPage = z.infer<typeof AssistantEventPage>;

/** A page as a reader takes it in: the events are proven one by one (readAssistantEventPage). */
const AssistantEventLines = AssistantEventPage.extend({ events: z.array(z.unknown()).max(ASSISTANT_LIMITS.page) });
/** Where an event sits in its conversation, whatever its type: what a reader needs to follow a stream past one it skips. */
const AssistantPlace = z.object({ seq });

/**
 * A page of a conversation's events as another service reads it (ADR-0055): fields this reader does
 * not know are dropped, and an event of a type a newer Assistant added is left out of `events`
 * (`last` still says how far the page went).
 */
export function readAssistantEventPage(json: unknown): Result<AssistantEventPage> {
  const page = readAnswer(AssistantEventLines, json);
  if (!page.ok) return page;
  const events: AssistantEvent[] = [];
  for (const line of page.value.events) {
    const e = readEvent(AssistantEvent, line);
    if (!e.ok) return e;
    if (!isSkipped(e.value)) events.push(e.value);
  }
  return ok({ ...page.value, events });
}

/** One event of a conversation's stream as another service reads it: known, or skipped at its place (`seq`). */
export function readAssistantEvent(json: unknown): Result<AssistantEvent | { unknownType: string; seq: number }> {
  const e = readEvent(AssistantEvent, json);
  if (!e.ok) return e;
  if (!isSkipped(e.value)) return ok(e.value);
  const unknownType = e.value.unknownType;
  const place = readAnswer(AssistantPlace, json);
  return place.ok ? ok({ unknownType, seq: place.value.seq }) : place;
}

/**
 * A live piece of what the agent is saying, on the stream only (`event: delta`, no id). The log keeps
 * the words as `text` events in whole pieces; a delta lets a client show them as they come. A client
 * that reconnects gets the stored events and never a delta twice: a delta is never replayed.
 */
export const AssistantDelta = z.strictObject({ conversation: ConversationId, turn: TurnId, text: z.string().min(1).max(ASSISTANT_LIMITS.textChars), thought: z.boolean(), parent: short.optional() });
export type AssistantDelta = z.infer<typeof AssistantDelta>;

/** The header the Gateway passes a person-scoped grant in, for the tool servers of one turn (`{param:grantFile}`). Never stored, never logged. */
export const GRANT_HEADER = 'flowbench-grant';
