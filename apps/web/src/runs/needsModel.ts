/** A "needs you" card's pure parts (design §4.2): its head, buttons and answered line, and the answer check. */
import type { AnswerOption, NeedsItem, StepRow } from './api';
import { primaryOption } from '../ui/permission';
import { clock } from './words';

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
  const passed = item.kind === 'halt' && item.answered?.answer === 'retry' && after === 'done';
  const step = item.step ? ` · ${item.step}` : '';
  const head =
    item.kind === 'permission'
      ? `${item.asks ?? 'An agent'} asks${step}`
      : item.kind === 'question'
        ? `${item.asks ?? 'The run'} asks${step}`
        : item.kind === 'halt'
          ? `${item.step ?? item.key ?? 'A step'} ${passed ? 'passed after a retry' : 'halted'}`
          : `${item.step ?? item.key ?? 'A gate'} · you decide`;
  const commentLabel = item.kind === 'question' ? 'Your reply' : item.kind === 'halt' ? 'Note for the retry (optional): what to do differently' : 'Comment';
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
  return { open: true, head, buttons, comment: item.kind === 'halt' || item.answers.some((a) => a.needsComment && a.id !== 'abandon'), commentLabel };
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
