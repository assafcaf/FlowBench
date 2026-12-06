/** The needs-you card draws an agent's words as the conversation does: Markdown, not raw marks. */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NeedsCard } from '../../src/runs/NeedsCard';
import type { NeedsItem } from '../../src/runs/api';
import { momentAfter, momentKey, splitAsk } from '../../src/runs/needsModel';

// as the engine writes a halt's why: what is missing, a blank line, then the agent's last message
const REPORT = 'implementer ended without writing `report.md`.\n\n**Implement the task (copy 3) halted**\n\nWhat failed:\n\n- `npm test` exited 1\n- the **build** step never ran';
const item = (kind: NeedsItem['kind'], question: string): NeedsItem => ({ id: `r:${kind}:x`, rid: 'r', kind, key: 'main.implement', step: 'Implement', question, answers: [{ id: 'retry', label: 'Retry' }], show: [], since: new Date().toISOString() });
const card = (it: NeedsItem): string => renderToStaticMarkup(<NeedsCard item={it} onFile={() => undefined} onAbandon={() => undefined} now={Date.now()} />);

describe('the needs-you card', () => {
  it('a halt quoting the agent report renders it as Markdown: bold, a list, code, no literal marks', () => {
    const html = card(item('halt', REPORT));
    expect(html).toContain('<p class="x-q">implementer ended without writing report.md.</p>');
    expect(html).toContain('<strong>Implement the task (copy 3) halted</strong>');
    expect(html).toMatch(/<li>\s*<code>npm test<\/code> exited 1\s*<\/li>/);
    expect(html).toContain('<strong>build</strong>');
    const q = html.slice(html.indexOf('x-q is-md'));
    expect(q.slice(0, q.indexOf('</div>'))).not.toMatch(/\*\*|`/);
  });
  it('splitAsk: the first line is the heading, the rest Markdown; one line has no rest', () => {
    expect(splitAsk(REPORT).head).toBe('implementer ended without writing report.md.');
    expect(splitAsk(REPORT).rest.startsWith('**Implement the task')).toBe(true);
    expect(splitAsk('Ship it?')).toEqual({ head: 'Ship it?', rest: '' });
  });
  it('a halt after a turn shows what the agent wrote to stderr on its way out, as written; none when it wrote nothing', () => {
    const html = card({ ...item('halt', 'pi ended without writing plan.md.'), stderr: 'pi v0.9\nYou have no credits remaining <here>.' });
    expect(html).toContain('What the agent said on its way out');
    expect(html).toContain('<pre class="x-detail">pi v0.9\nYou have no credits remaining &lt;here&gt;.</pre>');
    expect(card(item('halt', 'Tests failed.'))).not.toContain('on its way out');
  });
  it('a permission title stays plain words', () => {
    expect(card(item('permission', 'Allow **Bash**?'))).toContain('<p class="x-q">Allow **Bash**?</p>');
  });
});

describe('the message box note about your last send', () => {
  const q1 = { id: 'q1' };
  const lane = { id: 'a-1', state: 'waiting' };
  it('"Answered its question" shows right after the answer, and goes once the agent asks again or the run moves on', () => {
    const before = { state: 'needs-you', items: [q1] };
    const at = momentAfter({ tone: 'ok', text: "Answered spec-writer's question." }, momentKey(before, lane, 'q1'), before, lane);
    // just answered: the question is answered, the agent has not picked it up yet
    expect(momentKey({ state: 'needs-you', items: [{ ...q1, answered: true }] }, lane, undefined)).toBe(at);
    // it asked a second question: the note is stale
    expect(momentKey({ state: 'needs-you', items: [{ ...q1, answered: true }, { id: 'q2' }] }, lane, 'q2')).not.toBe(at);
    // it went on working, or the box now speaks to another agent of a later step
    expect(momentKey({ state: 'running', items: [{ ...q1, answered: true }] }, { ...lane, state: 'running' }, undefined)).not.toBe(at);
    expect(momentKey({ state: 'running', items: [{ ...q1, answered: true }] }, { id: 'a-2', state: 'running' }, undefined)).not.toBe(at);
  });
  it('any other note is about the moment it was said in', () => {
    const run = { state: 'running', items: [] };
    const now = momentKey(run, { id: 'a-1', state: 'running' }, undefined);
    expect(momentAfter({ tone: 'ok', text: 'Delivered to planner.' }, now, run, { id: 'a-1', state: 'running' })).toBe(now);
  });
});
