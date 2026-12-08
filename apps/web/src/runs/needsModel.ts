/** A "needs you" card's pure parts (design §4.2): its head, buttons and answered line, and the answer check. */
import type { AnswerOption, NeedsItem, StepRow } from './api';
import { primaryOption } from '../ui/permission';
import { clock } from './words';
import { cleanText } from './present';

export const SAY_WHAT = 'Say what must change.';

/** The card's element id, so a link (the Inbox, a notification) can land on that request. */
export const needDomId = (item: string): string => `need-${item}`;

/** The past tense of an answer's first word: "Approve" → "Approved", "Send" → "Sent". */
export function pastOf(label: string): string {
  const clean = label.replace(/…$/, '').trim();
  const [first = '', ...rest] = clean.split(/\s+/);
  const irregular: Record<string, string> = { send: 'Sent', stop: 'Stopped', reject: 'Rejected', allow: 'Allowed', deny: 'Denied', retry: 'Retried' };
  const w = first.toLowerCase();
  const past = irregular[w] ?? (w.endsWith('e') ? `${first}d` : `${first}ed`);
  return [past.charAt(0).toUpperCase() + past.slice(1), ...rest].join(' ');
}

export interface CardView {
  open: boolean;
  /** "Approve design · you decide", "coder asks · Build" */
  head: string;
  /** The answer buttons (none once answered). */
  buttons: Array<AnswerOption & { primary: boolean; danger: boolean }>;
  /** A comment field is drawn: some answer needs one. */
  comment: boolean;
  commentLabel: string;
  /** The one line an answered item collapses to. */
  outcome?: string;
  /** Its whole comment when the line shows only the start of it. */
  full?: string;
}

const negative = (a: AnswerOption) => /^(reject|abandon|deny|cancel)/i.test(a.id) || /^reject/.test(a.kind ?? '');

/** `primary: false` when another card on the view already holds the one primary. */
/** A comment longer than this folds to its start on the answered line; the whole of it is its tooltip. */
const SHORT = 80;
const short = (c: string): string => (c.length > SHORT ? `${c.slice(0, SHORT).replace(/\s+\S*$/, '')}…` : c);

/** `after`: the status its step has now. A halt you retried whose step then passed says so. */
export function cardView(item: NeedsItem, now: number = Date.now(), primary = true, after?: StepRow['status']): CardView {
  // Who asks, in plain words: the agent by name, a gate as your decision (its role name is the workflow's, not yours).
  // A halt with no step is the run's own (ADR-0051 amendment 2: its end could not read its checkout).
  const went = item.kind === 'halt' ? item.answered?.answer : undefined;
  const passed = (went === 'retry' || went === 'continue') && after === 'done';
  const step = item.step ? ` · ${item.step}` : '';
  const head =
    item.kind === 'permission'
      ? `${item.asks ?? 'An agent'} asks${step}`
      : item.kind === 'question'
        ? `${item.asks ?? 'The run'} asks${step}`
        : item.kind === 'halt'
          ? `${item.step ?? item.key ?? (item.at === undefined ? 'The run' : 'A step')} ${passed ? (went === 'continue' ? 'passed after it continued' : 'passed after a retry') : 'halted'}`
          : `${item.step ?? item.key ?? 'A gate'} · you decide`;
  // a halt's note goes to the agent that works next: Continue needs one, Retry takes one only when an agent works next (ADR-0051)
  const continues = item.answers.some((a) => a.id === 'continue');
  const commentLabel = item.kind === 'question' ? 'Your reply' : item.kind === 'halt' ? (continues ? 'Note for Retry or Continue: what to do differently (Continue needs one)' : 'Note for the retry (optional): what to do differently') : 'Comment';
  if (item.answered || item.expired) {
    const a = item.answered;
    let outcome: string;
    if (!a) outcome = 'Expired: the turn ended before an answer';
    else if (a.by === 'elsewhere') outcome = `Answered elsewhere · ${a.label || a.answer}`;
    else {
      const verb = item.kind === 'question' ? 'Replied' : item.kind === 'permission' ? `“${a.label}”` : pastOf(a.label || a.answer);
      outcome = [`${verb} by you`, clock(a.at, now), a.comment ? `‘${short(a.comment)}’` : ''].filter(Boolean).join(' · ');
    }
    const full = a?.comment && a.comment.length > SHORT ? a.comment : undefined;
    return { open: false, head, buttons: [], comment: false, commentLabel, outcome, ...(full ? { full } : {}) };
  }
  // A permission's primary is the first option that allows (ui/permission.ts, as in the Assistant); else the first positive answer.
  const first = item.kind === 'permission' ? primaryOption(item.answers) : item.answers.findIndex((a) => !negative(a));
  const buttons = item.answers.map((a, i) => ({ ...a, primary: primary && i === first, danger: a.id === 'abandon' }));
  // Abandon asks for its reason in its own confirm (it ends the run), not in the card.
  // a note field only where an answer takes one: a halt whose way on reaches no agent takes no note
  return { open: true, head, buttons, comment: item.answers.some((a) => a.takesNote === true || (a.needsComment === true && a.id !== 'abandon')), commentLabel };
}

/** What pressing an answer does before it is sent: needs a comment that is missing → ask for it. */
export function checkAnswer(a: Pick<AnswerOption, 'needsComment'>, comment: string): string | undefined {
  return a.needsComment && !comment.trim() ? SAY_WHAT : undefined;
}

/**
 * The open question the message box answers: an agent waiting on a question takes no messages
 * (the engine takes words only while it works), so typed words there are its reply. With `lane`,
 * that agent's own question; else the run's first open one. Its reply option (the one that takes
 * words), or undefined when the question only offers fixed answers (pick one on its card).
 */
export function replyTarget(items: readonly NeedsItem[], lane?: string): { item: NeedsItem; answer: AnswerOption } | { item: NeedsItem; answer?: undefined } | undefined {
  const open = items.filter((i) => i.kind === 'question' && !i.answered && !i.expired && (lane === undefined || i.lane === lane));
  const item = open[0];
  if (!item) return undefined;
  const answer = item.answers.find((a) => a.id === 'reply') ?? item.answers.find((a) => a.needsComment);
  return answer ? { item, answer } : { item };
}

/**
 * A halt's why or a gate's question, as the card shows it: the first line is the heading (Markdown
 * marks dropped), the rest is Markdown below it (a halt quotes the agent's last message there).
 */
export function splitAsk(text: string): { head: string; rest: string } {
  const lines = cleanText(text).split(/\r?\n/);
  const at = lines.findIndex((l) => l.trim());
  if (at < 0) return { head: '', rest: '' };
  const head = lines[at]!.trim().replace(/^(#{1,6}\s+|[-*]\s+|>\s+)/, '').replace(/\*\*|__|`/g, '').trim();
  return { head, rest: lines.slice(at + 1).join('\n').trim() };
}

type Moment = { state: string; items: ReadonlyArray<{ id: string; answered?: unknown; expired?: boolean }> };

/**
 * Where the message box stands now: the run's state, the agent's state and the question it waits on.
 * A note about your last send ("Answered its question", "Delivered") is shown only while this key is
 * the one it was said at, so it never outlives what it was about.
 */
export function momentKey(run: Moment, lane: { id: string; state: string } | undefined, asking: string | undefined): string {
  const open = run.items.filter((i) => !i.answered && !i.expired).length;
  return [run.state, lane?.id ?? '', lane?.state ?? '', asking ?? '', open].join('|');
}

/**
 * The key a note is said at. Answering a question closes it: the note is about the moment after (that
 * question answered, the agent still waiting until it picks it up), so it shows at once and goes when
 * the agent moves on. Any other note is about now.
 */
export function momentAfter(s: { tone: string; text: string }, now: string, run: Moment, lane: { id: string; state: string } | undefined): string {
  if (s.tone !== 'ok' || !s.text.startsWith('Answered ')) return now;
  const open = run.items.filter((i) => !i.answered && !i.expired).length;
  return [run.state, lane?.id ?? '', lane?.state ?? '', '', Math.max(0, open - 1)].join('|');
}
