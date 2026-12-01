/**
 * How the run page reads what agents send (docs/runs-workspace.md, "Reading agents"). Pure. Nothing
 * here asks an agent for a shape: the structure comes from what any harness already sends (its
 * words, its tool calls with their act and files, its plan) and from plain parsing of its words.
 */
import type { Lane, TranscriptLine } from './api';

/** The engine's own protocol lines, which a person never needs to read. */
const PROTOCOL = /^[\s>*-]*`*(?:REPORT \S+ (?:DONE|ASK|BLOCKED)\b|WORKFLOW \S+ (?:DONE|FAILED|HALTED)\b).*$/;

/** An agent's words without the engine's protocol lines. */
export function cleanText(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((l) => !PROTOCOL.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** One answer an agent offered in its own words. */
export interface Choice {
  /** What is sent when you pick it: its letter or number and its words ("A: a fixed list"). */
  reply: string;
  label: string;
  detail?: string;
  suggested?: boolean;
}

/** "(A, my suggestion)", "**A (recommended)**:", "A)", "1.", "**B**:", "B -" … at the start of a list item: its mark and whether it is suggested. */
const MARK = /^(?:\*\*)?(?:\(([A-Za-z]|\d{1,2})(?:[,;]\s*([^)]*))?\)|([A-Za-z]|\d{1,2})(?:\s+\(([^)]*)\))?(?:\*\*)?\s*(?:[).:]|\s?[-–—]\s))(?:\*\*)?\s*:?\s*/;
const SUGGESTS = /\b(?:my suggestion|suggested|recommended|recommend|default|preferred)\b/i;

/**
 * The choices a question offers, read from its words: the last list in the message, when its items
 * are marked (A/B/C, 1/2/3) or there are two to six of them right after a line that asks. The
 * person can always write their own answer instead. Undefined when the words offer no list.
 */
export function choicesOf(text: string): { lead: string; choices: Choice[] } | undefined {
  const lines = cleanText(text)
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*>\s?/, ''));
  // the last run of list items (bullets or numbers), allowing wrapped lines inside an item
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^\s*(?:[-*+]|\d{1,2}[.)])\s+/.test(lines[i]!)) { end = i; break; }
  if (end < 0) return undefined;
  let start = end;
  for (let i = end - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (/^\s*(?:[-*+]|\d{1,2}[.)])\s+/.test(l)) start = i;
    else if (/^\s{2,}\S/.test(l)) continue;
    else break;
  }
  const items: string[] = [];
  for (let i = start; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^\s*(?:[-*+]|\d{1,2}[.)])\s+/.test(l)) items.push(l.replace(/^\s*(?:[-*+]|\d{1,2}[.)])\s+/, ''));
    else if (/^\s{2,}\S/.test(l) && items.length) items[items.length - 1] += ` ${l.trim()}`;
    else if (!l.trim()) continue;
    else return undefined; // words after the list: it is not the answer list
  }
  if (items.length < 2 || items.length > 6) return undefined;
  const before = lines.slice(0, start).join('\n').trim();
  const marked = items.every((it) => MARK.test(it));
  const asks = /\?\s*$|:\s*$/.test(before.split(/\r?\n/).filter(Boolean).at(-1) ?? '');
  if (!marked && !asks) return undefined;
  const choices = items.map((raw, i): Choice => {
    const m = raw.match(MARK);
    const mark = m ? (m[1] ?? m[3])! : String(i + 1);
    const note = m?.[2] ?? m?.[4] ?? '';
    const rest = (m ? raw.slice(m[0].length) : raw).replace(/^\*\*|\*\*$/g, '').trim();
    const suggested = SUGGESTS.test(note) || SUGGESTS.test(rest.slice(0, 40));
    const words = rest.replace(/\*\*/g, '');
    const cut = words.search(/(?:\s[-–—]\s|:\s|\.\s)/);
    const label = (cut > 0 && cut < 80 ? words.slice(0, cut) : words.length > 80 ? `${words.slice(0, 79).trimEnd()}…` : words).trim();
    const detail = cut > 0 && cut < 80 ? words.slice(cut).replace(/^\s*[-–—:.]\s*/, '').trim() : undefined;
    return { reply: m ? `${mark}: ${words}` : words, label: label.charAt(0).toUpperCase() + label.slice(1), ...(detail ? { detail } : {}), ...(suggested ? { suggested: true } : {}) };
  });
  return { lead: before, choices };
}

/** The kinds of act a tool call is, from the protocol's kind or, in older transcripts, the tool's name. */
export type Act = 'read' | 'edit' | 'run' | 'search' | 'fetch' | 'other';
export function actOf(l: Pick<TranscriptLine, 'act' | 'tool' | 'text'>): Act {
  const k = l.act;
  if (k === 'read') return 'read';
  if (k === 'edit' || k === 'delete' || k === 'move') return 'edit';
  if (k === 'execute') return 'run';
  if (k === 'search') return 'search';
  if (k === 'fetch') return 'fetch';
  const t = l.tool ?? '';
  if (/^(Read|NotebookRead)$/.test(t)) return 'read';
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(t)) return 'edit';
  if (/^(Bash|PowerShell|BashOutput)$/.test(t)) return 'run';
  if (/^(Grep|Glob|LS)$/.test(t)) return 'search';
  if (/^(WebFetch|WebSearch)$/.test(t)) return 'fetch';
  return 'other';
}

/** The files an agent changed, from its edit calls' paths (the protocol names them), newest last. */
export function changedFiles(lines: TranscriptLine[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    if (l.kind !== 'tool' || l.ok === false || actOf(l) !== 'edit') continue;
    // the call's files as the protocol names them; on older records, the path in its title
    const named = l.paths?.length ? l.paths : [/^(?:Edit|Write|Create|MultiEdit|Update)\s+`?([^\s`]+)/.exec(l.text.trim())?.[1]].filter((p): p is string => !!p);
    for (const p of named) if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** What an agent ended on: its last message, cleaned. Undefined while it has said nothing. */
export function lastMessage(lines: TranscriptLine[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (l.kind === 'text') {
      const t = cleanText(l.text);
      if (t) return t;
    }
    if (l.kind === 'you') return undefined; // you spoke after it: no answer yet
  }
  return undefined;
}

/** What an agent is doing right now, in its own plan's words when it sent one, else its latest act. */
export function doingNow(l: Pick<Lane, 'plan' | 'now' | 'state'>): { plan?: Lane['plan']; now?: string } {
  if (l.state !== 'running') return {};
  if (l.plan?.length) return { plan: l.plan };
  return l.now ? { now: l.now } : {};
}

/** A file's name for a chip: the last part of its path. */
export const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;

/** Natural order ("2.diff" before "10.diff"). */
export const naturally = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
