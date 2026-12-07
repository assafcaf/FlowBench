/**
 * QA P10-1 and its follow-ups: an ended run that left work uncommitted shows the files and a
 * "Commit to the run's branch" button with a message prefilled from the run's title. The author is
 * the repository's own (shown), else the person is asked for a name and an address; after the
 * commit the card says what was committed, by whom.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DRESS_LIMITS } from '@flowbench/contracts';
import { CommitWork, commitMessageOf, messageProblem } from '../../src/runs/CommitWork';
import { authorProblem } from '../../src/runs/author';

const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const base = { rid: 'r1', workflow: 'Feature', title: 'Add CSV export', branch: 'flowbench/run-1' };

describe('the run page offers the person a commit of what the run left (QA P10-1)', () => {
  it('names the files, how many more, prefills the message from the run\'s title, and names the repository\'s author', () => {
    const files = Array.from({ length: 10 }, (_, i) => `src/f${String(i)}.ts`);
    const html = decode(renderToStaticMarkup(<CommitWork run={{ ...base, uncommitted: { n: 12, files, author: { name: 'Dana Q', email: 'dana@example.com' } } }} />));
    expect(html).toContain('Done · 12 files not committed');
    for (const f of files.slice(0, 8)) expect(html).toContain(`<code>${f}</code>`);
    expect(html).not.toContain('src/f8.ts');
    expect(html).toContain('and 4 more files');
    expect(html).toContain('value="Add CSV export"');
    expect(html).toContain("Commit to the run's branch");
    expect(html).toContain("As Dana Q <dana@example.com>, from your repository's git settings");
    expect(html).toContain('committed by FlowBench on flowbench/run-1');
    expect(html).not.toContain('data-author="ask"');
  });

  it('asks for a name and an address when the repository names no author', () => {
    const html = decode(renderToStaticMarkup(<CommitWork run={{ ...base, uncommitted: { n: 1, files: ['a.md'] } }} />));
    expect(html).toContain('data-author="ask"');
    expect(html).toContain("Your repository's git settings name no author");
    expect(html).toContain('type="email"');
  });

  it('says "Committing…" and takes no second press while a commit is under way', () => {
    const html = renderToStaticMarkup(<CommitWork run={{ ...base, uncommitted: { n: 1, files: ['a.md'], committing: true } }} />);
    expect(html).toContain('Committing…');
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });

  it('after the commit, says what was committed and by whom; with nothing either way, draws nothing', () => {
    const html = decode(renderToStaticMarkup(<CommitWork run={{ ...base, committed: { commit: 'abcdef1234567890abcdef1234567890abcdef12', by: 'dana', message: 'Add CSV export', at: '2026-12-06T20:00:00.000Z' } }} />));
    expect(html).toContain('Committed <code>abcdef1</code> by dana on flowbench/run-1: “Add CSV export”');
    expect(renderToStaticMarkup(<CommitWork run={base} />)).toBe('');
  });

  it('a message is one line within the engine\'s limit; a run with no title takes its workflow\'s name; an author is a name and an address', () => {
    expect(commitMessageOf({ workflow: 'Feature' })).toBe("Feature: the run's work");
    expect(commitMessageOf({ workflow: 'Feature', title: '  Fix login  ' })).toBe('Fix login');
    expect(messageProblem('  ')).toBe('Say what the commit holds.');
    expect(messageProblem('a\nb')).toBe('Keep the message to one line.');
    expect(messageProblem('x'.repeat(DRESS_LIMITS.messageChars + 1))).toMatch(/under 500 characters/);
    expect(messageProblem('Build: done')).toBeUndefined();
    expect(authorProblem({ name: '', email: 'a@b' })).toBe('Give your name for the commit.');
    expect(authorProblem({ name: 'A <x>', email: 'a@b' })).toBe('Give your name for the commit.');
    expect(authorProblem({ name: 'Dana', email: 'dana' })).toBe('Give the email address your commits use.');
    expect(authorProblem({ name: 'Dana', email: 'dana@example.com' })).toBeUndefined();
  });
});
