/**
 * A conversation's events folded into the panel's messages (pure, tested): each turn is your
 * message and the assistant's answer; its words (live deltas until the stored text replaces them,
 * never twice), its tool calls as short lines, its questions, notices and how it ended.
 */
import type { AssistantDelta, AssistantEvent, QuestionKind } from '@flowbench/contracts';
import { FLOWBENCH_SERVER, READ_ONLY, withoutContext } from './client';

export type ToolKind = 'edit' | 'look' | 'read';

export interface ToolLine {
  id: string;
  name: string;
  ok: boolean;
  text: string;
  kind?: ToolKind;
  /** Errors left after this call (edits and checks). */
  errors?: number;
  /** Started, not ended yet. */
  running?: boolean;
}

export interface AskOption {
  optionId: string;
  name: string;
  kind?: string;
}

/**
 * A question from the agent. kind "edit-mode": locked, and the agent wants to change the workflow
 * (open edit mode?). kind "read": a read outside the open folders; `detail` = the path, `folder` =
 * what "always" opens. Anything else is the agent's own permission.
 */
export interface Ask {
  id: string;
  title: string;
  kind: QuestionKind;
  options: AskOption[];
  detail?: string;
  folder?: string;
  /** The option chosen, "(cancelled)", or "(not answered)" when the turn closed it. */
  answer?: string;
}

export interface ChatMessage {
  id: string;
  role: 'you' | 'claude';
  text: string;
  /** Names of the files sent with this message. */
  files?: string[];
  tools: ToolLine[];
  error?: string;
  /** The turn changed the draft on this page (offer Undo). */
  changed?: boolean;
  asks?: Ask[];
  /** Short notes from the agent or the service (a refused read, a bound reached). */
  notices?: string[];
  running?: boolean;
  /** What the answer used, as the agent reports it (input and output tokens). */
  tokens?: { input: number; output: number };
  /** The agent that answered, by its own name, and its model. */
  agent?: string;
  model?: string;
}

const READS = new Set(['Read', 'Glob', 'Grep']);
const LOOKS = READ_ONLY;
export const toolKind = (name: string, acpKind?: string): ToolKind =>
  READS.has(name) || acpKind === 'read' || acpKind === 'search' ? 'read' : LOOKS.has(name) || (acpKind !== undefined && acpKind !== 'edit') ? 'look' : 'edit';

/** What a flowbench tool answers, as far as its text (maybe cut at 2000 characters) can be read. */
export interface ToolResult {
  ok?: boolean;
  did?: string;
  error?: string;
  errors?: number;
  warnings?: number;
  valid?: boolean;
}

const count = (v: unknown): number | undefined => (typeof v === 'number' ? v : Array.isArray(v) ? v.length : undefined);

/** A flowbench tool's JSON answer, read defensively: a cut or odd answer gives what can be found. */
export function readResult(text: string | undefined): ToolResult {
  if (!text) return {};
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    // Cut at 2000 characters: pick the scalar fields that made it.
    const out: ToolResult = {};
    const bool = (k: string) => new RegExp(`"${k}"\\s*:\\s*(true|false)`).exec(text)?.[1];
    const num = (k: string) => new RegExp(`"${k}"\\s*:\\s*(\\d+)`).exec(text)?.[1];
    const str = (k: string) => new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(text)?.[1];
    const ok = bool('ok');
    const valid = bool('valid');
    const did = str('did');
    const error = str('error');
    const errors = num('errors');
    const warnings = num('warnings');
    if (ok) out.ok = ok === 'true';
    if (valid) out.valid = valid === 'true';
    if (did !== undefined) out.did = did.replace(/\\(.)/g, '$1');
    if (error !== undefined) out.error = error.replace(/\\(.)/g, '$1');
    if (errors) out.errors = Number(errors);
    if (warnings) out.warnings = Number(warnings);
    return out;
  }
  if (typeof j !== 'object' || j === null || Array.isArray(j)) return {};
  const o = j as Record<string, unknown>;
  const out: ToolResult = {};
  if (typeof o.ok === 'boolean') out.ok = o.ok;
  if (typeof o.valid === 'boolean') out.valid = o.valid;
  if (typeof o.did === 'string') out.did = o.did;
  if (typeof o.error === 'string') out.error = o.error;
  const errors = count(o.errors);
  const warnings = count(o.warnings);
  if (errors !== undefined) out.errors = errors;
  if (warnings !== undefined) out.warnings = warnings;
  return out;
}

/** A short line for a flowbench tool call: what it did, or why it was refused. */
export function toolText(name: string, ok: boolean, r: ToolResult): string {
  const label = name.replace(/_/g, ' ');
  if (!ok) return `${label}: ${r.error ?? 'refused'}`;
  const checks = r.valid === undefined ? '' : r.valid ? (r.warnings ? ` · valid, ${r.warnings} warning${r.warnings > 1 ? 's' : ''}` : ' · valid') : ` · ${r.errors ?? 0} error${r.errors === 1 ? '' : 's'} left`;
  return `${r.did ?? label}${checks}`;
}

type ToolEvent = Extract<AssistantEvent, { type: 'tool' }>;

/** Whether a tool event is a finished flowbench call that may have changed the draft. */
export const changesDraft = (e: ToolEvent): boolean => e.server === FLOWBENCH_SERVER && e.tool !== undefined && !READ_ONLY.has(e.tool) && e.status === 'completed';

/** A tool event as the panel's line: flowbench tools from their answer, others from title and kind. */
export function toolLine(e: ToolEvent): ToolLine {
  const running = e.status === 'running';
  if (e.server === FLOWBENCH_SERVER && e.tool) {
    const r = readResult(e.result);
    const ok = e.status !== 'failed' && r.ok !== false;
    const errors = r.errors ?? (r.valid ? 0 : undefined);
    const text = running ? e.tool.replace(/_/g, ' ') : toolText(e.tool, ok, { ...r, ...(r.error === undefined && e.error !== undefined ? { error: e.error } : {}) });
    return { id: e.call, name: e.tool, ok, text, kind: toolKind(e.tool), ...(errors !== undefined && !running ? { errors } : {}), ...(running ? { running } : {}) };
  }
  const ok = e.status !== 'failed';
  return { id: e.call, name: e.title, ok, text: ok ? e.title : `${e.title}: ${e.error ?? 'failed'}`, kind: e.kind === 'read' || e.kind === 'search' ? 'read' : 'look', ...(running ? { running } : {}) };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One line for all of a turn's tool calls, e.g. "✎ 14 edits · 2 reads · 0 errors left". */
export function toolSummary(tools: ToolLine[]): string {
  const done = tools.filter((t) => !t.running);
  const of = (t: ToolLine) => t.kind ?? toolKind(t.name);
  const edits = done.filter((t) => t.ok && of(t) === 'edit').length;
  const reads = done.filter((t) => t.ok && of(t) === 'read').length;
  const looks = done.filter((t) => t.ok && of(t) === 'look').length;
  const refused = done.filter((t) => !t.ok).length;
  const lastChecked = [...done].reverse().find((t) => t.ok && t.errors !== undefined);
  const parts = [
    edits ? `✎ ${plural(edits, 'edit')}` : '',
    reads ? plural(reads, 'read') : '',
    looks && !edits ? plural(looks, 'check') : '',
    refused ? plural(refused, 'refused call') : '',
    lastChecked ? (lastChecked.errors ? `${plural(lastChecked.errors, 'error')} left` : '0 errors left') : '',
  ].filter(Boolean);
  return parts.join(' · ') || plural(tools.length, 'tool call');
}

interface TurnRec {
  you: ChatMessage;
  claude: ChatMessage;
  /** The stored words, and the live words not yet stored. */
  stored: string;
  live: string;
}

const PENDING = 'pending';

/** Folds a conversation's events (and live deltas) into messages, one event at a time. */
export class Fold {
  private readonly order: TurnRec[] = [];
  private readonly turns = new Map<string, TurnRec>();
  private waiting: TurnRec | undefined;
  /** The seq of the last event folded. */
  last = 0;

  constructor(events: readonly AssistantEvent[] = []) {
    for (const e of events) this.push(e);
  }

  /** Your message, shown before the service has started its turn. */
  pending(text: string, files: string[] = []): void {
    const rec = this.rec(PENDING, text, files);
    this.waiting = rec;
  }

  /** The turn could not start, or its stream broke: the answer says why and stops. */
  fail(error: string): void {
    const rec = this.waiting ?? this.order[this.order.length - 1];
    if (!rec) return;
    rec.claude.error = error;
    rec.claude.running = false;
    this.waiting = undefined;
  }

  /** A note under the latest answer (a call of the page's that did not go through). */
  note(text: string): void {
    const rec = this.order[this.order.length - 1];
    if (rec) rec.claude.notices = [...(rec.claude.notices ?? []), text];
  }

  /** Whether a turn is still going. */
  get running(): boolean {
    return this.order.some((r) => r.claude.running === true);
  }

  /** The question `id` asked, wherever it is. */
  ask(id: string): Ask | undefined {
    for (const r of this.order) {
      const a = r.claude.asks?.find((x) => x.id === id);
      if (a) return a;
    }
    return undefined;
  }

  /** The person answered on this page (the service's `answered` event follows). */
  answer(id: string, option: string): void {
    const a = this.ask(id);
    if (a && a.answer === undefined) a.answer = option;
  }

  /** The turn's change is on the canvas (offer Undo). */
  markChanged(turn: string): void {
    const r = this.turns.get(turn);
    if (r) r.claude.changed = true;
  }

  delta(d: AssistantDelta): void {
    if (d.thought || d.parent !== undefined) return;
    const r = this.turns.get(d.turn);
    if (!r) return;
    r.live += d.text;
    r.claude.text = r.stored + r.live;
  }

  push(e: AssistantEvent): void {
    if (e.seq <= this.last) return;
    this.last = e.seq;
    if (e.type === 'turn.started') {
      const files = e.attachments.map((a) => a.name);
      const w = this.waiting;
      if (w) {
        this.waiting = undefined;
        w.you.id = `${e.turn}:you`;
        w.claude.id = `${e.turn}:claude`;
        this.turns.set(e.turn, w);
        return;
      }
      this.turns.set(e.turn, this.rec(e.turn, withoutContext(e.text), files));
      return;
    }
    const r = this.turns.get(e.turn);
    if (!r) return;
    const m = r.claude;
    switch (e.type) {
      case 'text':
        if (e.thought || e.parent !== undefined) return;
        r.stored += e.text;
        r.live = r.live.startsWith(e.text) ? r.live.slice(e.text.length) : '';
        m.text = r.stored + r.live;
        return;
      case 'tool': {
        const line = toolLine(e);
        const i = m.tools.findIndex((t) => t.id === line.id);
        m.tools = i < 0 ? [...m.tools, line] : m.tools.map((t, j) => (j === i ? line : t));
        return;
      }
      case 'question': {
        const ask: Ask = { id: e.question, title: e.title, kind: e.kind ?? 'permission', options: e.options.map((o) => ({ optionId: o.id, name: o.label, ...(o.kind ? { kind: o.kind } : {}) })), ...(e.detail ? { detail: e.detail } : {}), ...(e.folder ? { folder: e.folder } : {}) };
        m.asks = [...(m.asks ?? []), ask];
        return;
      }
      case 'answered': {
        const a = m.asks?.find((x) => x.id === e.question);
        if (a) a.answer = e.option ?? (e.by === 'person' || e.by === 'stop' ? '(cancelled)' : '(not answered)');
        return;
      }
      case 'notice':
        m.notices = [...(m.notices ?? []), e.text];
        return;
      case 'turn.ended':
        m.running = false;
        r.live = '';
        m.text = r.stored.trim();
        m.tools = m.tools.map((t) => (t.running ? { ...t, running: false } : t));
        if (e.tokens !== undefined) m.tokens = { input: e.tokens.input, output: e.tokens.output };
        if (e.agent !== undefined) m.agent = e.agent;
        if (e.model !== undefined) m.model = e.model;
        if (e.outcome === 'failed') m.error = e.error ?? 'The assistant stopped.';
        else if (e.outcome === 'stopped') m.error = 'Stopped.';
        else if (e.outcome === 'interrupted') m.error = 'The Assistant stopped while it answered.';
        return;
      default:
        // session, plan, mode: nothing to show
        return;
    }
  }

  /** The messages as they stand (copies: a store can hold them while folding goes on). */
  messages(): ChatMessage[] {
    const copy = (m: ChatMessage): ChatMessage => ({ ...m, tools: [...m.tools], ...(m.asks ? { asks: m.asks.map((a) => ({ ...a })) } : {}), ...(m.notices ? { notices: [...m.notices] } : {}) });
    return this.order.flatMap((r) => [copy(r.you), copy(r.claude)]);
  }

  private rec(turn: string, text: string, files: string[]): TurnRec {
    const rec: TurnRec = {
      you: { id: `${turn}:you`, role: 'you', text, tools: [], ...(files.length ? { files } : {}) },
      claude: { id: `${turn}:claude`, role: 'claude', text: '', tools: [], running: true },
      stored: '',
      live: '',
    };
    this.order.push(rec);
    return rec;
  }
}

/** A token count for a glance: 950, 1.2k, 34k, 1.5M. */
export function tokenCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  if (n < 1_000_000) return `${String(Math.round(n / 1000))}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}
