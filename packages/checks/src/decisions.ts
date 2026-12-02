/**
 * Architecture rule A1 (docs/engineering-standard.md): every architecture decision is an ADR in
 * `docs/decisions/` in one format (Nygard, 2011, with the owner's approval added), numbered without
 * gaps, and listed in the folder's README with the same status.
 *
 * Pure: the caller reads the files and passes them in.
 */
import type { Finding } from './findings.js';

export const STATUSES = ['Proposed', 'Accepted', 'Rejected', 'Deprecated'] as const;
const SECTIONS = ['## Context', '## Decision', '## Consequences', '## Alternatives considered'] as const;
const FILE = /^(?<num>\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

export interface Adr {
  file: string;
  text: string;
}

/** The status of an ADR as its file states it, or undefined when it states none. */
export function statusOf(text: string): string | undefined {
  return /^- \*\*Status:\*\* (?<s>.+)$/m.exec(text)?.groups?.['s']?.trim();
}

export function checkDecisions(adrs: readonly Adr[], readme: string | undefined): Finding[] {
  const out: Finding[] = [];
  const dir = 'docs/decisions';
  if (readme === undefined) out.push({ rule: 'A1', where: `${dir}/README.md`, message: 'is missing. It lists every decision with its status.' });
  const numbers = new Map<number, string>();
  for (const a of adrs) {
    const where = `${dir}/${a.file}`;
    const num = FILE.exec(a.file)?.groups?.['num'];
    if (num === undefined) {
      out.push({ rule: 'A1', where, message: 'is not named NNNN-title-in-kebab-case.md.' });
      continue;
    }
    numbers.set(Number(num), a.file);
    const title = new RegExp(`^# ADR-${num}: \\S`);
    if (!title.test(a.text)) out.push({ rule: 'A1', where, message: `does not start with "# ADR-${num}: <title>".` });
    const status = statusOf(a.text);
    const superseded = status !== undefined && /^Superseded by ADR-\d{4}$/.test(status);
    if (status === undefined || (!superseded && !(STATUSES as readonly string[]).includes(status))) {
      out.push({ rule: 'A1', where, message: `has status "${status ?? 'none'}". Use one of ${STATUSES.join(', ')}, or "Superseded by ADR-NNNN".` });
    }
    if (superseded) {
      const by = status.slice('Superseded by ADR-'.length);
      if (!adrs.some((x) => x.file.startsWith(`${by}-`))) out.push({ rule: 'A1', where, message: `is superseded by ADR-${by}, which does not exist.` });
    }
    if (!/^- \*\*Date:\*\* \d{4}-\d{2}-\d{2}$/m.test(a.text)) out.push({ rule: 'A1', where, message: 'has no "- **Date:** YYYY-MM-DD" line.' });
    const decidedBy = /^- \*\*Decided by:\*\* (?<who>.+)$/m.exec(a.text)?.groups?.['who']?.trim();
    if (decidedBy === undefined) out.push({ rule: 'A1', where, message: 'has no "- **Decided by:**" line.' });
    else if (status !== 'Proposed' && /waiting/i.test(decidedBy)) out.push({ rule: 'A1', where, message: `is ${status ?? 'without a status'}, but is still waiting for a decision. Only the owner's decision moves an ADR out of Proposed.` });
    let from = 0;
    for (const s of SECTIONS) {
      const at = a.text.indexOf(`\n${s}\n`, from);
      if (at < 0) {
        out.push({ rule: 'A1', where, message: `has no "${s}" section after the ones before it. The sections are ${SECTIONS.join(', ')}, in that order.` });
        break;
      }
      from = at + s.length;
    }
    if (readme !== undefined) {
      const row = readme.split('\n').find((l) => l.includes(`(${a.file})`));
      if (row === undefined) out.push({ rule: 'A1', where: `${dir}/README.md`, message: `does not list ${a.file}.` });
      else if (status !== undefined && !row.includes(`| ${status} |`)) out.push({ rule: 'A1', where: `${dir}/README.md`, message: `lists ${a.file} without its status "${status}".` });
    }
  }
  const sorted = [...numbers.keys()].sort((x, y) => x - y);
  for (const [i, n] of sorted.entries()) {
    if (n !== i + 1) {
      out.push({ rule: 'A1', where: dir, message: `numbers decisions with a gap or a duplicate at ${String(n).padStart(4, '0')}. Number them 0001, 0002, … and never reuse a number.` });
      break;
    }
  }
  if (numbers.size !== adrs.filter((a) => FILE.test(a.file)).length) out.push({ rule: 'A1', where: dir, message: 'has two decisions with one number.' });
  return out;
}

/** What still waits for the owner: Proposed decisions, and assumptions whose status starts with "Proposed". */
export interface Waiting {
  decisions: string[];
  assumptions: string[];
}

/**
 * Everything the code relies on that assaf has not approved yet. The gate prints it on every run,
 * so a Proposed decision or assumption can't be forgotten (it is not a finding: approving is the
 * owner's act, not the author's).
 */
export function waitingFor(adrs: readonly Adr[], assumptions: string | undefined): Waiting {
  const decisions = adrs.filter((a) => statusOf(a.text) === 'Proposed').map((a) => `ADR-${a.file.slice(0, 4)}`);
  const ids: string[] = [];
  for (const line of (assumptions ?? '').split('\n')) {
    const m = /^\|\s*(?<id>[A-Z]+\d+)\s*\|.*\|\s*(?<status>[^|]*?)\s*\|\s*$/.exec(line);
    const id = m?.groups?.['id'];
    if (id !== undefined && m?.groups?.['status']?.startsWith('Proposed') === true) ids.push(id);
  }
  return { decisions, assumptions: ids };
}
