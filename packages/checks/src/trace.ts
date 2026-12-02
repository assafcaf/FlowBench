/**
 * Rule R9 and D1 (docs/engineering-standard.md): a trace table names the tests that hold each
 * scenario or rule, and every test it names exists. Today the table is `tests/scenarios/TRACE.md`.
 *
 * Format of a row: `| <id> | … | <tests> | <why not tested> |`, where the column headed "Tests"
 * holds `—` or entries separated by `;`, each `` `<path>.test.ts` › <title> ``: a path from the
 * repository root and a test's exact title (quotes around it are allowed). A row with no test
 * says why in its last column.
 *
 * Pure: the caller passes the table and a way to read a file.
 */
import type { Finding } from './findings.js';

const ENTRY = /^`(?<file>[^`]+\.test\.ts)`(?:\s+›\s+(?<title>.+))?$/;

export function checkTrace(where: string, table: string, read: (path: string) => string | undefined): Finding[] {
  const out: Finding[] = [];
  const lines = table.split('\n');
  const header = lines.find((l) => /^\|.*\|\s*Tests\s*\|/.test(l));
  if (header === undefined) return [{ rule: 'R9', where, message: 'has no table with a "Tests" column.' }];
  const cells = (l: string): string[] => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const col = cells(header).indexOf('Tests');
  for (const line of lines) {
    const row = cells(line);
    const id = row[0] ?? '';
    if (!/^[A-Z]+\d+$/.test(id) || !line.trim().startsWith('|')) continue;
    const tests = row[col] ?? '';
    const why = row.at(-1) ?? '';
    if (tests === '—' || tests === '') {
      if (why === '—' || why === '') out.push({ rule: 'R9', where, message: `${id} names no test and gives no reason.` });
      continue;
    }
    for (const entry of tests.split(';').map((e) => e.trim())) {
      const m = ENTRY.exec(entry)?.groups;
      const file = m?.['file'];
      if (file === undefined) {
        out.push({ rule: 'R9', where, message: `${id}: "${entry}" is not \`<path>.test.ts\` › <title>.` });
        continue;
      }
      const text = read(file);
      if (text === undefined) {
        out.push({ rule: 'R9', where, message: `${id} names ${file}, which does not exist.` });
        continue;
      }
      const title = m?.['title']?.replace(/^"(.*)"$/, '$1');
      if (title !== undefined && !text.includes(title)) out.push({ rule: 'R9', where, message: `${id} names the test "${title}", which ${file} does not have.` });
    }
  }
  return out;
}
