/**
 * A saved version that cannot run says why, in the Registry's own words: the sentence the Run
 * button says (QA P13-1 follow-up). Nothing is worked out from the document: a version kept as
 * runnable shows no note, whatever its document holds. (The page itself: tests/e2e/web.test.ts.)
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { blankProject } from '../../src/store/projects';
import type { SavedVersion, Verdict } from '../../src/store/persist';
import { wontRun } from '../../src/store/versions';
import { runBlocker } from '../../src/runs/dialogModel';
import { VerdictNote } from '../../src/versions/VersionsPage';

const doc = blankProject('Matt'); // Main is only Start → Done
const saved = (n: number, verdict: Verdict): SavedVersion => ({ id: `p@v${String(n)}`, n, at: 1_000 * n, note: `v${String(n)} note`, hash: `sha256:${String(n)}`, doc, verdict });
const notRunnable: Verdict = { runnable: false, problems: [{ message: "The Registry's first problem." }, { message: 'Its second.' }] };

describe("a version's note says why it won't run", () => {
  it('is the sentence the Run button says, with every problem the Registry keeps', () => {
    const v = saved(3, notRunnable);
    expect(wontRun(3, notRunnable)).toBe("v3 won't run yet: The Registry's first problem.");
    expect(runBlocker({ version: v, workflow: doc.root })).toBe(wontRun(3, notRunnable));
    const html = renderToStaticMarkup(<VerdictNote v={v} full />);
    expect(html).toContain('data-verdict="not-runnable"');
    expect(html).toContain('role="note"');
    expect(html).toContain('v3 won&#x27;t run yet: The Registry&#x27;s first problem.');
    expect(html).toContain('<li>Its second.</li>');
  });

  it("on a row, is a Won't run mark with the reason as its tooltip", () => {
    const html = renderToStaticMarkup(<VerdictNote v={saved(3, notRunnable)} />);
    expect(html).toContain('title="v3 won&#x27;t run yet: The Registry&#x27;s first problem."');
    expect(html).toContain('Won&#x27;t run');
  });

  it('is nothing for a version the Registry keeps as runnable, even with an empty workflow in its document', () => {
    expect(renderToStaticMarkup(<VerdictNote v={saved(2, { runnable: true, entries: [doc.root] })} full />)).toBe('');
    expect(wontRun(2, { runnable: true, entries: [] })).toBeUndefined();
  });
});
