/**
 * Review (docs/run-view-spec.md §Review): the pure parts of the run page's look back. The review
 * itself is worked out from the run's engine log by @flowbench/run-view (`ReviewFold`), read
 * through the Gateway (runs-client `review`). "Talk it through" is a conversation of the
 * Assistant's `run-review` profile about the run: its own agent, told by its profile to read only
 * and to leave the workflow to the person. It gets the review and a record of the run as
 * attachments of the person's first message; nothing reaches the run's own agents.
 */
import { ASSISTANT_LIMITS, type Attachment } from '@flowbench/contracts';
import { durWord, tokWord, type ReviewRef, type RunReview } from '@flowbench/run-view';
import type { Lane, RunView, TranscriptLine } from '@flowbench/schema';

/** The profile "Talk it through" opens (ADR-0029: what it gets is the Assistant's configuration). */
export const REVIEW_PROFILE = 'run-review';

/** The person's first words in a review talk; the evidence goes with them as attachments. */
export const TALK_TEXT =
  'Look back at this run with me. Explain in plain words what happened and why, and point at the evidence in the review and the record attached. The workflow is mine: tell me what in it led to what happened, and leave what to change to me.';

/** Most of a record attachment, under the Assistant's bound for one text attachment. */
const RECORD_CHARS = Math.floor(ASSISTANT_LIMITS.textAttachmentChars * 0.9);

const refLine = (r: ReviewRef, names: Map<string, string>): string => {
  const where = r.step !== undefined ? ` (at ${names.get(r.step) ?? r.step})` : '';
  return `  - ${r.text}${where}${r.at !== undefined ? ` · ${r.at}` : ''}`;
};

/** The review as Markdown, for the review talk's agent to read. */
export function reviewDoc(r: RunReview): string {
  const names = new Map(r.steps.map((s) => [s.id, s.name]));
  const out = [`# Review of a run of ${r.workflow}${r.version !== undefined ? ` (v${String(r.version)})` : ''}`, ''];
  out.push(`- How it ended: ${r.end}${r.result !== undefined ? ` (${r.result})` : ''}`);
  out.push(`- Took ${durWord(r.ms)}; waited on a person ${durWord(r.waitedMs)}${r.tokens !== undefined ? `; ${tokWord(r.tokens)} tokens` : ''}`);
  out.push('', '## Ran as defined (checked by the platform against the plan the run is pinned to)', '');
  for (const c of r.checks) {
    out.push(`- ${c.ok ? 'Held' : 'Did not hold'}: ${c.text} (${String(c.checked)} looked at)`);
    for (const i of c.issues) out.push(refLine(i, names));
    if (c.more) out.push(`  - and ${String(c.more)} more`);
  }
  out.push('', '## Steps', '', '| Step | Kind | Ended | Ran | Took | Waited on a person | Tokens | Agent turns | Models |', '|---|---|---|---|---|---|---|---|---|');
  for (const s of r.steps) out.push(`| ${s.name} | ${s.kind} | ${s.state} | ${String(s.runs)} | ${durWord(s.ms)} | ${durWord(s.waitedMs)} | ${s.tokens !== undefined ? tokWord(s.tokens) : '—'} | ${String(s.turns)} | ${s.models.join(', ') || '—'} |`);
  out.push('', '## Worth a look', '');
  if (!r.notes.length) out.push('Nothing stood out.');
  for (const n of r.notes) {
    out.push(`- ${n.title}`);
    for (const x of n.refs) out.push(refLine(x, names));
  }
  return `${out.join('\n')}\n`;
}

const laneName = (lanes: readonly Lane[], id: string | undefined): string => {
  const l = id !== undefined ? lanes.find((x) => x.id === id) : undefined;
  return l ? `${l.who}${l.title !== undefined ? ` · ${l.title}` : ''}` : 'the run';
};

/** One transcript line as a line of the record. */
function recordLine(l: TranscriptLine, lanes: readonly Lane[]): string | undefined {
  const who = laneName(lanes, l.lane);
  const text = l.text.trim();
  switch (l.kind) {
    case 'milestone':
      return `${l.at} · ${text}`;
    case 'you':
      return `${l.at} · the person to ${who}: ${text}`;
    case 'notice':
      return `${l.at} · ${who}: ${text}`;
    case 'tool':
      return `${l.at} · ${who} used ${text}${l.ok === false ? ` (failed${l.error !== undefined ? `: ${l.error.trim().split('\n')[0] ?? ''}` : ''})` : ''}`;
    case 'text':
      return `${l.at} · ${who} said:\n${text}`;
    case 'thought':
      return undefined;
  }
}

/**
 * The run as it happened, as Markdown: the request, each step and its state, what each agent said
 * and did, the questions and how they were answered. Under the Assistant's bound for one text
 * attachment: when it is longer, its start and its end are kept and the cut is said.
 */
export function runRecord(run: Pick<RunView, 'workflow' | 'request' | 'steps' | 'items' | 'lanes'>, lines: readonly TranscriptLine[], limit = RECORD_CHARS): string {
  const head = [`# Record of a run of ${run.workflow}`, ''];
  if (run.request?.trim()) head.push('## What the person asked', '', run.request.trim(), '');
  head.push('## Steps', '');
  for (const s of run.steps) head.push(`${'  '.repeat(s.depth)}- ${s.name} (${s.kind}): ${s.status ?? 'not reached'}${s.gate ? ` · decided ${s.gate.decision}${s.gate.comment !== undefined ? `: ${s.gate.comment}` : ''}` : ''}`);
  head.push('', '## Questions and answers', '');
  if (!run.items.length) head.push('None.');
  for (const it of run.items) head.push(`- ${it.step ?? 'The run'} asked (${it.kind}): ${it.question.trim()}\n  ${it.answered ? `Answered ${it.answered.label}${it.answered.comment !== undefined ? `: ${it.answered.comment}` : ''}` : it.expired ? 'No longer asked.' : 'Not answered.'}`);
  head.push('', '## What happened, in order', '');
  const body = lines.flatMap((l) => recordLine(l, run.lanes) ?? []);
  const start = `${head.join('\n')}\n`;
  const all = `${start}${body.join('\n')}\n`;
  if (all.length <= limit) return all;
  // keep the start and the end of what happened; say how much was left out between
  const room = Math.max(0, limit - start.length - 200);
  const front: string[] = [];
  const back: string[] = [];
  let used = 0;
  let i = 0;
  let j = body.length - 1;
  while (i <= j) {
    const a = body[i] ?? '';
    if (used + a.length + 1 > room / 2) break;
    front.push(a);
    used += a.length + 1;
    i++;
  }
  while (j >= i) {
    const b = body[j] ?? '';
    if (used + b.length + 1 > room) break;
    back.unshift(b);
    used += b.length + 1;
    j--;
  }
  const left = j - i + 1;
  return `${start}${front.join('\n')}\n\n[${String(left)} lines left out here]\n\n${back.join('\n')}\n`;
}

/** What "Talk it through" sends: its words, the review, and the record of the run. */
export function reviewMessage(r: RunReview, run: Pick<RunView, 'workflow' | 'request' | 'steps' | 'items' | 'lanes'>, lines: readonly TranscriptLine[]): { text: string; attachments: Attachment[] } {
  return {
    text: TALK_TEXT,
    attachments: [
      { kind: 'text', name: 'review.md', text: reviewDoc(r) },
      { kind: 'text', name: 'run-record.md', text: runRecord(run, lines) },
    ],
  };
}
