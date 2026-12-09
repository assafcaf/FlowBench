/**
 * ADR-0058 in the page: a version whose build the one-time upgrade recorded says by which compiler
 * and when; one that must be published again to run has the one "won't run" note (VerdictNote);
 * any other says nothing.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SavedVersion } from '../../src/store/persist';
import { BuildNote, VerdictNote } from '../../src/versions/VersionsPage';

const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
const V = { id: 'p@v1', n: 1, at: 0, note: 'first', hash: 'h', doc: {} as SavedVersion['doc'], verdict: { runnable: true, entries: ['main'] } } satisfies SavedVersion;

describe('a version\'s build (ADR-0058)', () => {
  it('names the compiler that recorded a build at upgrade, on the list and on the version\'s page', () => {
    const v: SavedVersion = { ...V, rebuilt: { compiler: '@flowbench/core 0.2.0 · kit 0.9.0', at: Date.UTC(2026, 11, 7, 9, 0) } };
    expect(decode(renderToStaticMarkup(<BuildNote v={v} />))).toContain('Build recorded at upgrade');
    const page = decode(renderToStaticMarkup(<BuildNote v={v} full />));
    expect(page).toContain('Build recorded on @flowbench/core 0.2.0 · kit 0.9.0 at upgrade');
    expect(page).toContain('runs of it dress this build');
  });

  it('a version that must be published again to run has the one "won\'t run" note, with the Registry\'s problem; one built at publish says nothing', () => {
    const v: SavedVersion = { ...V, verdict: { runnable: false, problems: [{ message: 'Agent "x" is gone.' }] }, republish: 'does-not-compile', rebuilt: { compiler: 'c', at: 0 } };
    expect(renderToStaticMarkup(<BuildNote v={v} full />)).toBe('');
    expect(decode(renderToStaticMarkup(<VerdictNote v={v} />))).toContain('title="v1 won\'t run yet: Agent "x" is gone."');
    const page = decode(renderToStaticMarkup(<VerdictNote v={v} full />));
    expect(page).toContain('v1 won\'t run yet: Agent "x" is gone.');
    expect(page).toContain("It cannot run as it is kept, and today's compiler cannot build it.");
    // the act is a fix in a draft: the same document fails the same way, so never "publish again"
    expect(page).toContain('Fix it in a draft and save a new version');
    expect(page).not.toMatch(/publish it again/i);
    expect(renderToStaticMarkup(<BuildNote v={V} />)).toBe('');
  });

  it('a version whose kept plan this FlowBench cannot read, and that compiles today, offers to publish it again as the next version (P7-2)', () => {
    const v: SavedVersion = { ...V, verdict: { runnable: false, problems: [{ message: 'Its run plan is in the format flowbench.runplan/v2, which this FlowBench cannot read (it reads flowbench.runplan/v1).' }] }, republish: 'plan-unreadable' };
    const page = decode(renderToStaticMarkup(<VerdictNote v={v} full />));
    expect(page).toContain('v1 won\'t run yet: Its run plan is in the format flowbench.runplan/v2');
    expect(page).toContain('data-republish');
    expect(page).toContain('Publish again as v2');
    expect(page).not.toContain('Fix it in a draft');
  });
});
