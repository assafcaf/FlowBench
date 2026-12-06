/**
 * What an ACP agent's session updates mean for the engine's live story (`Progress`). Pure: a
 * `Story` takes each update in order and says what to report. Text is gathered and reported in
 * whole pieces (when a tool call starts, when the agent switches between thinking and talking, and
 * when the turn ends), never one event per streamed chunk, so the run log holds sentences, not
 * tokens (R5). A tool call is reported when it starts and again whenever what it shows changes (its
 * words, its status, the paths it touched), each report carrying the call's id, so a call that is
 * still running is on the page while it runs (ADR-0051). Once it has ended it is never reported
 * again.
 */
import { MODELS_MAX, type Progress } from '@flowbench/contracts';

/** A report the engine records (a permission is asked another way). */
export type Report = Exclude<Progress, { kind: 'permission' }>;

/** The most text one piece holds; a longer one is cut at the start, saying so (P15). */
export const TEXT_LIMIT = 64 * 1024;

interface Call {
  title?: string;
  kind?: string;
  detail?: string;
  tool?: string;
  paths: string[];
  status: ToolStatus;
  /** The last report made for this call, as JSON: an update that changes nothing shown is not reported. */
  shown?: string;
}

type ToolStatus = 'pending' | 'running' | 'completed' | 'failed';
/** ACP's tool call statuses, in the log's words (ACP says `in_progress` for running). */
const STATUSES: Readonly<Record<string, ToolStatus>> = { pending: 'pending', in_progress: 'running', completed: 'completed', failed: 'failed' };
const statusOf = (v: unknown): ToolStatus | undefined => (typeof v === 'string' && Object.hasOwn(STATUSES, v) ? STATUSES[v] : undefined);
const ended = (s: ToolStatus): boolean => s === 'completed' || s === 'failed';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/** The text of a content block, when it is text. */
export function textOf(c: unknown): string {
  return isObj(c) && c['type'] === 'text' && typeof c['text'] === 'string' ? c['text'] : '';
}

/** Whether an update belongs to a subagent the agent started (Claude Code's `parentToolUseId`). */
function nested(u: Obj): boolean {
  const meta = u['_meta'];
  const cc = isObj(meta) ? meta['claudeCode'] : undefined;
  return isObj(cc) && typeof cc['parentToolUseId'] === 'string';
}

/** What a tool call ran or touched, from its raw input. */
export function detailOf(raw: unknown): string | undefined {
  if (!isObj(raw)) return undefined;
  for (const k of ['command', 'file_path', 'path']) {
    const v = str(raw[k]);
    if (v !== undefined) return v;
  }
  return undefined;
}

/** Titles an agent sends before it knows a call's input, or for no tool in particular. */
const PLACEHOLDER = new Set(['Terminal', 'Tool', 'Unknown Tool', 'Task', '']);

/** A tool line's words: the agent's title when it says something; else what it ran or touched; else the tool's name or kind. */
export function callName(c: { title?: string; kind?: string; detail?: string; tool?: string }): string {
  const t = c.title?.trim() ?? '';
  if (!PLACEHOLDER.has(t)) return t;
  const kind = c.kind !== undefined && c.kind !== 'other' ? c.kind.charAt(0).toUpperCase() + c.kind.slice(1) : 'Tool';
  if (c.detail !== undefined) return c.kind === 'execute' ? `Ran ${c.detail}` : `${kind} ${c.detail}`;
  if (c.tool !== undefined) return c.tool;
  return t || kind;
}

/** Why a call failed, in its own words: the last lines of its text output, at most 300 characters. */
function errorOf(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const b of content) if (isObj(b) && b['type'] === 'content') parts.push(textOf(b['content']));
  const lines = parts.join('\n').split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.length > 0);
  if (lines.length === 0) return undefined;
  const tail = lines.slice(-3).join('\n');
  return tail.length > 300 ? `…${tail.slice(-299)}` : tail;
}

/** The story of one turn, update by update. */
export class Story {
  private said = '';
  private thought = '';
  /** The model the agent named on its last usage report, when it names one. */
  private named: string | undefined;
  /** What the agent said since its last tool call: at the end, its last message. */
  private sinceTool = '';
  private readonly calls = new Map<string, Call>();

  /** The reports one session update makes, in order. */
  take(update: unknown): Report[] {
    if (!isObj(update)) return [];
    switch (update['sessionUpdate']) {
      case 'agent_message_chunk': {
        const t = textOf(update['content']);
        if (t === '' || nested(update)) return [];
        const out = this.flushThought();
        this.said = bounded(this.said + t);
        this.sinceTool = bounded(this.sinceTool + t);
        return out;
      }
      case 'agent_thought_chunk': {
        const t = textOf(update['content']);
        if (t === '' || nested(update)) return [];
        const out = this.flushSaid();
        this.thought = bounded(this.thought + t);
        return out;
      }
      case 'tool_call':
      case 'tool_call_update':
        return this.call(update);
      case 'plan': {
        const entries = Array.isArray(update['entries']) ? update['entries'] : [];
        const e = entries.flatMap((x) => (isObj(x) && typeof x['content'] === 'string' && typeof x['status'] === 'string' ? [{ content: x['content'], status: x['status'] }] : []));
        return [{ kind: 'plan', entries: e }];
      }
      case 'usage_update': {
        const meta = update['_meta'];
        const named = isObj(meta) ? str(meta['_claude/model']) : undefined;
        if (named !== undefined) this.named = named;
        const used = num(update['used']);
        const size = num(update['size']);
        if (used === undefined && size === undefined) return [];
        return [{ kind: 'usage', ...(used !== undefined ? { used } : {}), ...(size !== undefined ? { size } : {}) }];
      }
      default:
        return [];
    }
  }

  /** What is still gathered, at the end of the turn. */
  end(): Report[] {
    return [...this.flushThought(), ...this.flushSaid()];
  }

  /** The model the agent named on its last usage report. */
  model(): string | undefined {
    return this.named;
  }

  /** The agent's last message: what it said after its last tool call. */
  last(): string {
    return this.sinceTool.trim();
  }

  private call(u: Obj): Report[] {
    const id = str(u['toolCallId']);
    if (id === undefined) return [];
    const c = this.calls.get(id) ?? { paths: [], status: 'pending' };
    this.calls.set(id, c);
    // one ending per call: a late repeat of its end (a hook's result) changes nothing
    if (ended(c.status)) return [];
    const title = str(u['title']);
    if (title !== undefined) c.title = title;
    const kind = str(u['kind']);
    if (kind !== undefined) c.kind = kind;
    const detail = detailOf(u['rawInput']);
    if (detail !== undefined) c.detail = detail;
    const meta = u['_meta'];
    const cc = isObj(meta) ? meta['claudeCode'] : undefined;
    const tool = isObj(cc) ? str(cc['toolName']) : undefined;
    if (tool !== undefined) c.tool = tool;
    const locations = Array.isArray(u['locations']) ? u['locations'] : [];
    for (const l of locations) if (isObj(l) && typeof l['path'] === 'string' && !c.paths.includes(l['path'])) c.paths.push(l['path']);
    const status = statusOf(u['status']);
    if (status !== undefined) c.status = status;
    // a subagent's own calls belong to its parent call's line, not the step's story
    if (nested(u)) return [];
    const out = [...this.flushThought(), ...this.flushSaid()];
    this.sinceTool = '';
    const done = ended(c.status);
    const error = c.status === 'failed' ? (errorOf(u['content']) ?? 'failed') : undefined;
    const line: Report = {
      kind: 'tool',
      name: callName(c),
      call: id,
      status: c.status,
      ...(done ? { ok: c.status === 'completed' } : {}),
      ...(c.tool !== undefined ? { tool: c.tool } : {}),
      ...(c.kind !== undefined ? { act: c.kind } : {}),
      ...(c.paths.length > 0 ? { paths: [...c.paths] } : {}),
      ...(error !== undefined ? { error } : {}),
    };
    const shown = JSON.stringify(line);
    if (shown !== c.shown) {
      c.shown = shown;
      out.push(line);
    }
    return out;
  }

  private flushSaid(): Report[] {
    const t = this.said.trim();
    this.said = '';
    return t === '' ? [] : [{ kind: 'text', text: t }];
  }

  private flushThought(): Report[] {
    const t = this.thought.trim();
    this.thought = '';
    return t === '' ? [] : [{ kind: 'text', text: t, thought: true }];
  }
}

/** Text kept within TEXT_LIMIT, its end kept. */
function bounded(t: string): string {
  return t.length <= TEXT_LIMIT ? t : `…${t.slice(-(TEXT_LIMIT - 1))}`;
}

/** A turn's tokens as ACP reports them on the prompt's answer (`usage`); undefined when it gives none. */
export function tokensOf(u: unknown): { input: number; output: number; cacheRead?: number; cacheWrite?: number } | undefined {
  if (!isObj(u)) return undefined;
  const input = num(u['inputTokens']);
  const output = num(u['outputTokens']);
  if (input === undefined || output === undefined) return undefined;
  const cacheRead = num(u['cachedReadTokens']);
  const cacheWrite = num(u['cachedWriteTokens']);
  return { input, output, ...(cacheRead !== undefined ? { cacheRead } : {}), ...(cacheWrite !== undefined ? { cacheWrite } : {}) };
}

/** A harness's per-model token count (`token_count`, the shape codex-acp and claude-agent-acp share). */
function countOf(t: unknown): { input: number; output: number; cacheRead?: number; cacheWrite?: number } | undefined {
  if (!isObj(t)) return undefined;
  const input = num(t['inputTokens']);
  const output = num(t['outputTokens']);
  if (input === undefined || output === undefined) return undefined;
  const cacheRead = num(t['cachedInputTokens']);
  const cacheWrite = num(t['cachedWriteTokens']);
  return { input, output, ...(cacheRead !== undefined ? { cacheRead } : {}), ...(cacheWrite !== undefined ? { cacheWrite } : {}) };
}

export interface ModelUse {
  model: string;
  tokens?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
}

/**
 * Every model a turn's work ran on, with its tokens, as the harness reports them on the prompt's
 * answer (`_meta.quota.model_usage`: the turn's own accounting, subagents included). Empty when the
 * harness reports none. Bounded by what the harness sent (at most MODELS_LIMIT rows kept).
 */
export function modelsOf(meta: unknown): ModelUse[] {
  const quota = isObj(meta) ? meta['quota'] : undefined;
  const rows = isObj(quota) && Array.isArray(quota['model_usage']) ? quota['model_usage'] : [];
  const out: ModelUse[] = [];
  for (const r of rows.slice(0, MODELS_LIMIT)) {
    const model = isObj(r) ? str(r['model']) : undefined;
    if (model === undefined || !isObj(r)) continue;
    const tokens = countOf(r['token_count']);
    out.push({ model, ...(tokens !== undefined ? { tokens } : {}) });
  }
  return out;
}

/** The most model rows one turn keeps: the contract's bound. */
export const MODELS_LIMIT = MODELS_MAX;

/** All of a count's tokens, cache included. */
const sum = (t: ModelUse['tokens']): number => (t === undefined ? 0 : t.input + t.output + (t.cacheRead ?? 0) + (t.cacheWrite ?? 0));

/**
 * The model a turn ran on, as the harness says it: the model that did most of the turn's work by
 * the harness's own accounting; else the model it named on its last usage report; else the
 * session's model option, only when the step chose a model (an option the step left alone names
 * the harness's default, such as "default", which says nothing about the model that ran).
 * Undefined when the harness tells nothing: the page then shows the model the step asked for.
 */
export function ranOn(models: readonly ModelUse[], named: string | undefined, options: unknown, chosen: boolean): string | undefined {
  let best: ModelUse | undefined;
  for (const m of models) if (best === undefined || sum(m.tokens) > sum(best.tokens)) best = m;
  return best?.model ?? named ?? (chosen ? modelOf(options) : undefined);
}

/** The current value of the session's model option (category "model"), as the agent names it. */
export function modelOf(options: unknown): string | undefined {
  if (!Array.isArray(options)) return undefined;
  for (const o of options) if (isObj(o) && o['category'] === 'model' && typeof o['currentValue'] === 'string' && o['currentValue'] !== '') return o['currentValue'];
  return undefined;
}

/** A model the agent offers, as it names it. */
export interface ModelOption {
  value: string;
  name: string;
  description?: string;
}

/**
 * A session's select option, by its category ("model", "thought_level", "mode"…) or, with `by:
 * 'id'`, by its id: the option's id, its current value and every choice, groups flattened.
 * Undefined when the agent offers no such option.
 */
export function selectChoices(options: unknown, key: string, by: 'category' | 'id' = 'category'): { id: string; current: string; options: ModelOption[] } | undefined {
  if (!Array.isArray(options)) return undefined;
  const o: unknown = options.find((x: unknown) => isObj(x) && x[by] === key && x['type'] === 'select');
  if (!isObj(o) || typeof o['id'] !== 'string' || typeof o['currentValue'] !== 'string' || !Array.isArray(o['options'])) return undefined;
  const flat: ModelOption[] = [];
  const add = (c: unknown): void => {
    if (!isObj(c) || typeof c['value'] !== 'string' || c['value'] === '') return;
    const name = typeof c['name'] === 'string' && c['name'] !== '' ? c['name'] : c['value'];
    const d = c['description'];
    flat.push({ value: c['value'], name, ...(typeof d === 'string' && d !== '' ? { description: d } : {}) });
  };
  for (const item of o['options']) {
    if (isObj(item) && Array.isArray(item['options'])) for (const g of item['options']) add(g);
    else add(item);
  }
  return { id: o['id'], current: o['currentValue'], options: flat };
}

/** The session's model option (category "model", type "select"), or undefined when the agent offers no model choice. */
export function modelChoices(options: unknown): { id: string; current: string; options: ModelOption[] } | undefined {
  return selectChoices(options, 'model');
}
