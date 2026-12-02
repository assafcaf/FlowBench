import { describe, expect, it } from 'vitest';
import { checkDecisions, statusOf, type Adr } from '../src/decisions.js';

const adr = (num: string, status: string, over: Partial<{ title: string; decidedBy: string; date: string; body: string }> = {}): string =>
  [
    `# ADR-${num}: ${over.title ?? 'A decision'}`,
    '',
    `- **Status:** ${status}`,
    `- **Date:** ${over.date ?? '2026-12-02'}`,
    `- **Decided by:** ${over.decidedBy ?? 'assaf'}`,
    '',
    over.body ?? '## Context\n\nWhy.\n\n## Decision\n\nWhat.\n\n## Consequences\n\nThen.\n\n## Alternatives considered\n\nOthers.\n',
  ].join('\n');

const readme = (rows: [string, string][]): string => ['| # | Decision | Status |', '|---|---|---|', ...rows.map(([f, s]) => `| [${f}](${f}) | x | ${s} |`)].join('\n');
const text = (list: { message: string }[]): string => list.map((f) => f.message).join('\n');

describe('decision records (A1)', () => {
  const a1: Adr = { file: '0001-record-decisions.md', text: adr('0001', 'Accepted') };
  const a2: Adr = { file: '0002-event-log.md', text: adr('0002', 'Proposed', { decidedBy: 'waiting for assaf' }) };

  it('passes a well-formed, numbered, listed set', () => {
    expect(checkDecisions([a1, a2], readme([[a1.file, 'Accepted'], [a2.file, 'Proposed']]))).toEqual([]);
  });

  it('reads the status', () => {
    expect(statusOf(a1.text)).toBe('Accepted');
    expect(statusOf('# none')).toBeUndefined();
  });

  it('wants a README that lists each decision with its status', () => {
    expect(text(checkDecisions([a1], undefined))).toMatch(/is missing/);
    expect(text(checkDecisions([a1], readme([])))).toMatch(/does not list 0001-record-decisions\.md/);
    expect(text(checkDecisions([a1], readme([[a1.file, 'Proposed']])))).toMatch(/without its status "Accepted"/);
  });

  it('refuses a bad name, a bad title, a bad status, and missing lines', () => {
    const out = text(
      checkDecisions(
        [
          { file: 'Record.md', text: '' },
          { file: '0001-a.md', text: adr('0001', 'Maybe', { title: '' }).replace('# ADR-0001: ', '# ADR 1 ') },
          { file: '0002-b.md', text: adr('0002', 'Accepted').replace(/- \*\*Date:\*\*.*\n/, '').replace(/- \*\*Decided by:\*\*.*\n/, '') },
        ],
        readme([['0001-a.md', 'Maybe'], ['0002-b.md', 'Accepted']]),
      ),
    );
    expect(out).toMatch(/is not named NNNN-title/);
    expect(out).toMatch(/does not start with "# ADR-0001: <title>"/);
    expect(out).toMatch(/has status "Maybe"/);
    expect(out).toMatch(/no "- \*\*Date:\*\* YYYY-MM-DD" line/);
    expect(out).toMatch(/no "- \*\*Decided by:\*\*" line/);
  });

  it('refuses a missing status', () => {
    const out = text(checkDecisions([{ file: '0001-a.md', text: adr('0001', 'x').replace(/- \*\*Status:\*\*.*\n/, '') }], readme([['0001-a.md', '']])));
    expect(out).toMatch(/has status "none"/);
  });

  it('wants the four sections in order', () => {
    const out = text(checkDecisions([{ file: '0001-a.md', text: adr('0001', 'Accepted', { body: '## Decision\n\nx\n\n## Context\n\ny\n' }) }], readme([['0001-a.md', 'Accepted']])));
    expect(out).toMatch(/has no "## Decision" section after the ones before it/);
  });

  it('only lets the owner move a decision out of Proposed', () => {
    const out = text(checkDecisions([{ file: '0001-a.md', text: adr('0001', 'Accepted', { decidedBy: 'waiting for assaf' }) }], readme([['0001-a.md', 'Accepted']])));
    expect(out).toMatch(/still waiting for a decision/);
  });

  it('follows a supersession to a decision that exists', () => {
    const old: Adr = { file: '0001-a.md', text: adr('0001', 'Superseded by ADR-0002') };
    const gone: Adr = { file: '0001-a.md', text: adr('0001', 'Superseded by ADR-0009') };
    const next: Adr = { file: '0002-b.md', text: adr('0002', 'Accepted') };
    expect(checkDecisions([old, next], readme([[old.file, 'Superseded by ADR-0002'], [next.file, 'Accepted']]))).toEqual([]);
    expect(text(checkDecisions([gone, next], readme([[gone.file, 'Superseded by ADR-0009'], [next.file, 'Accepted']])))).toMatch(/ADR-0009, which does not exist/);
  });

  it('numbers without gaps or duplicates', () => {
    const gap = [a1, { file: '0003-c.md', text: adr('0003', 'Accepted') }];
    expect(text(checkDecisions(gap, readme([[a1.file, 'Accepted'], ['0003-c.md', 'Accepted']])))).toMatch(/gap or a duplicate at 0003/);
    const dup = [a1, { file: '0001-other.md', text: adr('0001', 'Accepted') }];
    expect(text(checkDecisions(dup, readme([[a1.file, 'Accepted'], ['0001-other.md', 'Accepted']])))).toMatch(/two decisions with one number/);
  });
});
