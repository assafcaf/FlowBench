/** Plain text rules the engine applies to what it reads (pure). */

/** `{run}`, `{item}` and `{copy}` filled in. */
export const fill = (p: string, run: string, item?: number, copy?: string): string =>
  p.replace(/\{run\}/g, run).replace(/\{item\}/g, item !== undefined ? String(item) : '1').replace(/\{copy\}/g, copy ?? '1');

/**
 * Whether a message ends by asking the person something: its last paragraph ends with "?", or it
 * ends with a list of choices under a line that does.
 */
export function endsWithQuestion(text: string | undefined): boolean {
  const blocks = (text ?? '').trim().split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const last = blocks.at(-1);
  if (!last) return false;
  const q = (l: string | undefined) => !!l && /\?$/.test(l.trim().replace(/[*_`)\]"'”’]+$/, ''));
  const lines = last.split(/\r?\n/);
  if (q(lines.at(-1))) return true;
  const isItem = (l: string) => /^\s*([-*•]|\d+[.)]|[A-Za-z][.)])\s+/.test(l);
  if (lines.every(isItem)) return q(blocks.at(-2)?.split(/\r?\n/).at(-1));
  const head = lines.findIndex(isItem);
  return head > 0 && lines.slice(head).every((l) => isItem(l) || /^\s{2,}\S/.test(l)) && q(lines[head - 1]);
}

/** Whether a turn asks the person something: it ends with a question, or one of its last paragraphs holds one. */
export function asksSomething(text: string | undefined): boolean {
  if (endsWithQuestion(text)) return true;
  const blocks = (text ?? '').trim().split(/\n\s*\n/).slice(-3);
  return blocks.some((b) => b.split(/\r?\n/).some((l) => /\?[*_`)\]"'”’]*(\s|$)/.test(l.trim())));
}

/** Why a turn that ended on its own did not end its work (ACP stop reasons other than end_turn). */
export const STOP_WORDS: Record<string, string> = {
  refusal: 'declined to go on',
  max_tokens: 'ran out of room for its answer',
  max_turn_requests: 'reached its limit of turns',
};

/** The last few meaningful lines of a script's output. */
export const lastLines = (t: string, n = 3): string =>
  t
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-n)
    .join(' ')
    .slice(0, 400);

export const times = (n: number): string => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
