/** The words the run page shows, made the way the earlier run pages made them. Pure. */
import type { Tokens } from '@flowbench/schema/runs';

/** A gate answer as a button label: "needs-work" → "Needs work". */
export function answerLabel(answer: string): string {
  const t = answer.replace(/[-_]+/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** An item line without its list marker or checkbox: "- [ ] T3: Rename" → "T3: Rename". */
export const itemTitle = (line: string): string =>
  line
    .trim()
    .replace(/^(?:[-*+]\s+|\d+[.)]\s+)?(?:\[[ xX]\]\s+)?/, '')
    .trim();

/** At most 60 characters, cut with "…". */
export const short = (t: string): string => (t.length > 60 ? `${t.slice(0, 59)}…` : t);

/** A copy's label and title from its item line: "- T3: Lists can be renamed" → "T3" and "Lists can be renamed"; no id → its number. */
export function copyLabel(line: string | undefined, n: string): { label: string; title?: string } {
  const text = itemTitle(line ?? '');
  if (!text) return { label: n };
  const m = /^([#A-Za-z]{0,6}[-_]?\d+[A-Za-z0-9._-]*)\s*(?:[:.)]|\s[-–—])\s*(.+)$/.exec(text);
  const id = m?.[1];
  const rest = m?.[2];
  if (id !== undefined && rest !== undefined) return { label: id, title: rest.trim() };
  return { label: n, title: text };
}

/** Evidence files, each named by as much of its folder as tells it from the others. */
export function shown(paths: readonly string[]): Array<{ path: string; name: string }> {
  const all = [...new Set(paths)];
  const tail = (p: string, k: number): string => p.split(/[\\/]/).slice(-k).join('/');
  return all.map((path) => {
    const depth = path.split(/[\\/]/).length;
    for (let k = 1; k < depth; k++) {
      const name = tail(path, k);
      if (all.filter((q) => tail(q, k) === name).length === 1) return { path, name };
    }
    return { path, name: path };
  });
}

/** A step's output paths with the run's values in: `{run}`, and `{item}` / `{copy}` where known; a path still holding a placeholder is left out. */
export function outputPaths(paths: readonly string[], v: { run: string; item?: number; copy?: string }): string[] {
  const out: string[] = [];
  for (const p of paths) {
    // an item writes its own file of an {item} path; the step lists only the paths all items share
    if ((v.item !== undefined) !== p.includes('{item}')) continue;
    let x = p.replaceAll('{run}', v.run);
    if (v.item !== undefined) x = x.replaceAll('{item}', String(v.item));
    if (v.copy !== undefined) x = x.replaceAll('{copy}', v.copy);
    if (!x.includes('{') && !out.includes(x)) out.push(x);
  }
  return out;
}

/** Tokens as the harness counts them (the contract's shape). */
export interface RawTokens {
  input: number;
  output: number;
  cacheRead?: number | undefined;
  cacheWrite?: number | undefined;
}

/** Tokens summed; `total` counts the cache reads and writes too. Undefined when there are none. */
export function sumTokens(list: Iterable<RawTokens>): Tokens | undefined {
  let any = false;
  const t = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let read = false;
  let write = false;
  for (const x of list) {
    any = true;
    t.input += x.input;
    t.output += x.output;
    if (x.cacheRead !== undefined) {
      read = true;
      t.cacheRead += x.cacheRead;
    }
    if (x.cacheWrite !== undefined) {
      write = true;
      t.cacheWrite += x.cacheWrite;
    }
  }
  if (!any) return undefined;
  return {
    input: t.input,
    output: t.output,
    ...(read ? { cacheRead: t.cacheRead } : {}),
    ...(write ? { cacheWrite: t.cacheWrite } : {}),
    total: t.input + t.output + t.cacheRead + t.cacheWrite,
  };
}

/** The first line with words; undefined when there is none. */
export function firstLine(text: string): string | undefined {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '');
}
