/**
 * ADR-0058 in the page: a version whose build the one-time upgrade recorded says by which compiler
 * and when; one that must be published again to run says that; any other says nothing.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SavedVersion } from '../../src/store/persist';
import { BuildNote } from '../../src/versions/VersionsPage';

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

  it('says a version must be published again to run, and says nothing for one built at publish', () => {
    const v: SavedVersion = { ...V, verdict: { runnable: false, problems: [{ message: 'x' }] }, republish: 'build-missing' };
    expect(decode(renderToStaticMarkup(<BuildNote v={v} />))).toContain('Publish again to run');
    expect(decode(renderToStaticMarkup(<BuildNote v={v} full />))).toContain("today's compiler cannot build it. Publish it again to run it.");
    expect(renderToStaticMarkup(<BuildNote v={V} />)).toBe('');
  });
});
