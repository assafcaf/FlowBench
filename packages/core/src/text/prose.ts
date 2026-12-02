/** Small text helpers for the generated Markdown and prose (one line, a sentence end, a table
 *  cell, a code span). Internal to core: not part of the package's exports. */

/** The first letter in lower case, for a description that goes mid-sentence. */
export const decap = (s: string): string => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
/** Trimmed, ending in `.`, `!` or `?` (a `.` is added when it ends in none). */
export const endDot = (s: string): string => (/[.!?]$/.test(s.trim()) ? s.trim() : s.trim() + '.');
/** A Markdown table cell: `|` escaped, line breaks become one space. */
export const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\n+/g, ' ');
/** Every line break (and the blanks around it) as one space, trimmed. */
export const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, ' ').trim();
/** A Markdown code span. */
export const code = (s: string): string => '`' + s + '`';
/** `s` as a literal inside a regular expression. */
export const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
