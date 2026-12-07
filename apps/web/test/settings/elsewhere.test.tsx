/** Settings › Runs (QA P6-4): runs kept in another engine store are never silent: one line, and Look lists them. */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ElsewhereView } from '../../src/settings/RunsSettings';

const at = '2026-12-06T10:00:00.000Z';
const runs = [{ rid: 'run-a', project: 'p1', createdAt: at }, { rid: 'run-b', createdAt: at }];
const view = (found: Parameters<typeof ElsewhereView>[0]['found'], open: boolean): string => renderToStaticMarkup(<ElsewhereView found={found} open={open} onToggle={() => undefined} />);

describe('runs kept in another engine store', () => {
  it('one line with their count and Look; the list only once opened', () => {
    const closed = view({ count: 2, runs }, false);
    expect(closed).toContain('2 runs belong to another engine store.');
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain('>Look<');
    expect(closed).not.toContain('run-a');
  });

  it('opened: each run links to its page, an imported one says so, and the ones past the page are counted', () => {
    const open = view({ count: 5, runs }, true);
    expect(open).toContain('>Hide<');
    expect(open).toMatch(/<a class="fb-link" href="[^"]*run-a[^"]*"><code>run-a<\/code><\/a>/);
    expect(open).toContain('p1 · started');
    expect(open).toContain('imported · started');
    expect(open).toContain('and 3 older');
    expect(view({ count: 2, runs }, true)).not.toContain('older');
  });

  it('nothing when there are none; a failed check says so', () => {
    expect(view({ count: 0, runs: [] }, false)).toBe('');
    expect(view({ error: 'The engine does not answer.' }, false)).toContain('Could not check for runs kept in another engine store: The engine does not answer.');
  });
});
