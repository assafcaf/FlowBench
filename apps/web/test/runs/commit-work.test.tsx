/**
 * QA P10-1: an ended run that left work uncommitted shows the files and a "Commit to the run's
 * branch" button with a message field prefilled from the step name. The engine commits only the
 * run's files; this card says what will be committed and in whose words.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DRESS_LIMITS } from '@flowbench/contracts';
import { CommitWork, commitMessageOf, messageProblem } from '../../src/runs/CommitWork';

const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"');

describe('the run page offers the person a commit of what the run left (QA P10-1)', () => {
  it('names the files, how many more, and prefills the message from the last step that worked', () => {
    const files = Array.from({ length: 10 }, (_, i) => `src/f${String(i)}.ts`);
    const html = decode(renderToStaticMarkup(<CommitWork run={{ rid: 'r1', branch: 'flowbench/run-1', uncommitted: { n: 12, files, step: 'Build' } }} />));
    expect(html).toContain('Done · 12 files not committed');
    for (const f of files.slice(0, 8)) expect(html).toContain(`<code>${f}</code>`);
    expect(html).not.toContain('src/f8.ts');
    expect(html).toContain('and 4 more files');
    expect(html).toContain('value="Build: work the run left uncommitted"');
    expect(html).toContain("Commit to the run's branch");
    expect(html).toContain('Commits these files on flowbench/run-1');
  });

  it('says "Committing…" and takes no second press while a commit is under way', () => {
    const html = renderToStaticMarkup(<CommitWork run={{ rid: 'r1', uncommitted: { n: 1, files: ['a.md'], committing: true } }} />);
    expect(html).toContain('Committing…');
    expect(html).toMatch(/<button[^>]*disabled=""/);
    expect(html).toContain('Done · 1 file not committed');
  });

  it('draws nothing when nothing is left', () => {
    expect(renderToStaticMarkup(<CommitWork run={{ rid: 'r1' }} />)).toBe('');
  });

  it('a message is one line within the engine\'s limit, and a step-less run still gets one', () => {
    expect(commitMessageOf({ n: 1, files: [] })).toBe('Work the run left uncommitted');
    expect(messageProblem('  ')).toBe('Say what the commit holds.');
    expect(messageProblem('a\nb')).toBe('Keep the message to one line.');
    expect(messageProblem('x'.repeat(DRESS_LIMITS.messageChars + 1))).toMatch(/under 500 characters/);
    expect(messageProblem('Build: done')).toBeUndefined();
  });
});
