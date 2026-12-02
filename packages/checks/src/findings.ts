/** What every check returns: a list of findings, empty when the tree meets the rule. */
export interface Finding {
  /** The rule the finding breaks, as named in docs/engineering-standard.md (for example A3). */
  rule: string;
  /** The file or package the finding is about, relative to the repository root. */
  where: string;
  /** What is wrong and how to fix it, in plain words. */
  message: string;
}

/** A fault in the checker itself: the tree could not be read as the check needs. It is never a finding to ignore. */
export class CheckFault extends Error {
  override readonly name = 'CheckFault';
}

/** Stable order, so two runs print the same report. */
export function sortFindings(list: readonly Finding[]): Finding[] {
  return [...list].sort((a, b) => a.rule.localeCompare(b.rule) || a.where.localeCompare(b.where) || a.message.localeCompare(b.message));
}

export function formatFindings(list: readonly Finding[]): string {
  return sortFindings(list)
    .map((f) => `${f.rule}  ${f.where}: ${f.message}`)
    .join('\n');
}
