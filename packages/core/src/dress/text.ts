/**
 * Text-level merges used by dressing (04-architecture §6): the CLAUDE.md marked block, the
 * .gitignore line append, config.env `--set` and the 3-way merge of an edited managed file.
 * All pure string → string.
 */
import { diff3Merge } from 'node-diff3';
import { must } from '../fault.js';

/* ──────────────── md-block ──────────────── */

export const blockBegin = (name: string): string => `<!-- flowbench:begin ${name} -->`;
export const blockEnd = (name: string): string => `<!-- flowbench:end ${name} -->`;

const BEGIN_RE = /<!-- flowbench:begin (\S+) -->/;

/** The block name inside `content` if it already carries markers. */
export function blockNameIn(content: string): string | undefined {
  return BEGIN_RE.exec(content)?.[1];
}

function withNl(text: string): string {
  return text === '' || text.endsWith('\n') ? text : text + '\n';
}

/** The full marked block for `content` (used as is when it already carries the markers). */
export function markedBlock(name: string, content: string): string {
  if (content.includes(blockBegin(name)) && content.includes(blockEnd(name))) return withNl(content);
  return `${blockBegin(name)}\n${withNl(content)}${blockEnd(name)}\n`;
}

/** [start, end) of the marked block (end includes the end marker's newline), or undefined. */
export function findBlock(text: string, name: string): [number, number] | undefined {
  const start = text.indexOf(blockBegin(name));
  if (start < 0) return undefined;
  const endAt = text.indexOf(blockEnd(name), start);
  if (endAt < 0) return undefined;
  let end = endAt + blockEnd(name).length;
  if (text[end] === '\n') end++;
  return [start, end];
}

/** Replace the block between the markers, else append it after one blank line. */
export function upsertBlock(text: string | undefined, block: string, name: string): string {
  if (text === undefined || text === '') return block;
  const at = findBlock(text, name);
  if (at) return text.slice(0, at[0]) + block + text.slice(at[1]);
  return withNl(text) + '\n' + block;
}

/** Remove the block (and the blank line `upsertBlock` put before it when it appended). */
export function removeBlock(text: string, name: string): string {
  const at = findBlock(text, name);
  if (!at) return text;
  let before = text.slice(0, at[0]);
  const after = text.slice(at[1]);
  if (after === '' && before.endsWith('\n\n')) before = before.slice(0, -1);
  return before + after;
}

/* ──────────────── lines (.gitignore) ──────────────── */

/** Non-empty lines of a file (no trailing newline element). */
export function linesOf(text: string): string[] {
  return text.split('\n').filter((l) => l !== '');
}

/** Lines of `wanted` not already present (exact match), in order, without duplicates. */
export function missingLines(text: string | undefined, wanted: string[]): string[] {
  const have = new Set((text ?? '').split('\n'));
  const out: string[] = [];
  for (const l of wanted) if (!have.has(l) && !out.includes(l)) out.push(l);
  return out;
}

export function appendLines(text: string | undefined, lines: string[]): string {
  if (!lines.length) return text ?? '';
  return withNl(text ?? '') + lines.join('\n') + '\n';
}

/** Remove the last occurrence of each of `lines` (exact match). */
export function removeLines(text: string, lines: string[]): string {
  const parts = text.split('\n');
  for (const l of lines) {
    const i = parts.lastIndexOf(l);
    if (i >= 0 && l !== '') parts.splice(i, 1);
  }
  return parts.join('\n');
}

/* ──────────────── once (config.env) ──────────────── */

const ENV_RE = /^(\s*(?:export\s+)?)([A-Za-z_][\w-]*)=(.*)$/;

/** Apply `--set k=v` to a config.env text: known keys get the value, unknown ones are appended
 *  (sorted, so the result is deterministic). */
export function applySet(content: string, set: Record<string, string> | undefined): string {
  if (!set || !Object.keys(set).length) return content;
  const used = new Set<string>();
  const lines = content.split('\n').map((l) => {
    const m = ENV_RE.exec(l);
    if (!m || !Object.hasOwn(set, must(m[2], 'm[2]'))) return l;
    used.add(must(m[2], 'm[2]'));
    return `${m[1]}${m[2]}=${set[must(m[2], 'm[2]')]}`;
  });
  const extra = Object.keys(set)
    .sort()
    .filter((k) => !used.has(k))
    .map((k) => `${k}=${set[k]}`);
  return appendLines(lines.join('\n'), extra);
}

/** The keys a config.env text sets, in order. */
export function envKeys(content: string): string[] {
  return content.split('\n').flatMap((l) => {
    const m = ENV_RE.exec(l);
    return m ? [must(m[2], 'm[2]')] : [];
  });
}

/** The value of `key` in a config.env text exactly as fb.sh's env_value reads it: the last line
 *  that starts with `key=`, one pair of surrounding quotes dropped; undefined when none does. */
export function envValue(content: string, key: string): string | undefined {
  let v: string | undefined;
  for (const raw of content.split('\n')) {
    const l = raw.replace(/\r$/, '');
    if (/^[ \t]*#/.test(l)) continue;
    if (l.startsWith(`${key}=`)) v = l.slice(key.length + 1);
  }
  if (v === undefined) return undefined;
  return /^".*"$|^'.*'$/.test(v) ? v.slice(1, -1) : v;
}

/**
 * A re-dress of a config.env that is yours: the keys the new harness has and yours lacks are
 * appended, each with the comment above it in the harness's version and `set` applied; every line
 * you have stays as it is. Undefined when nothing is missing.
 */
export function addMissingKeys(yours: string, harness: string, set?: Record<string, string>): { content: string; added: string[] } | undefined {
  const have = new Set(envKeys(yours));
  const lines = harness.split('\n');
  const out: string[] = [];
  const added: string[] = [];
  lines.forEach((l, i) => {
    const m = ENV_RE.exec(l);
    if (!m || have.has(must(m[2], 'm[2]')) || added.includes(must(m[2], 'm[2]'))) return;
    const notes: string[] = [];
    for (let j = i - 1; j >= 0 && /^\s*#/.test(must(lines[j], 'lines[j]')) && !ENV_RE.test(must(lines[j], 'lines[j]')); j--) notes.unshift(must(lines[j], 'lines[j]'));
    // the file's own header is not a key's note
    if (notes.length && notes.length === i) notes.length = 0;
    out.push('', ...notes, set && Object.hasOwn(set, must(m[2], 'm[2]')) ? `${m[1]}${m[2]}=${set[must(m[2], 'm[2]')]}` : l);
    added.push(must(m[2], 'm[2]'));
  });
  if (!added.length) return undefined;
  return { content: withNl(yours) + out.slice(yours.trim() === '' ? 1 : 0).join('\n') + '\n', added };
}

/* ──────────────── 3-way ──────────────── */

/** Line-based 3-way merge (node-diff3): yours vs base vs new. `undefined` on a conflict. */
export function merge3(yours: string, base: string, next: string): string | undefined {
  const regions = diff3Merge(yours.split('\n'), base.split('\n'), next.split('\n'), { excludeFalseConflicts: true });
  const out: string[] = [];
  for (const r of regions) {
    if (r.conflict) return undefined;
    out.push(...r.ok);
  }
  return out.join('\n');
}
