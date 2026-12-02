/** FileEntry assembly, the origin-tagged JSON writer and the tree hash. */
import type { FileEntry, Origin } from '@flowbench/schema';
import { policyOf, targetOf } from '../dress/layout.js';
import { sha256Hex, type LineWriter } from '../text/index.js';

export { ownerOf, policyOf, targetOf, PAYLOAD_DIRS, PAYLOAD_FILES } from '../dress/layout.js';

/** A JSON value whose lines (including its closing bracket) come from `origin`. */
export class Tagged {
  constructor(
    readonly value: unknown,
    readonly origin: Origin,
  ) {}
}
export const tag = (value: unknown, origin: Origin): Tagged => new Tagged(value, origin);

const unwrap = (v: unknown): unknown => (v instanceof Tagged ? unwrap(v.value) : v);

/**
 * Writes `value` as JSON.stringify(value, null, 2) would (same bytes, plus a final newline),
 * one line at a time, each line tagged with the nearest enclosing `Tagged` origin.
 */
export function writeJson(w: LineWriter, value: unknown, origin: Origin): LineWriter {
  const emit = (v: unknown, o: Origin, ind: string, head: string, tail: string): void => {
    if (v instanceof Tagged) { emit(v.value, v.origin, ind, head, tail); return; }
    if (Array.isArray(v)) {
      const items = v.filter((x) => unwrap(x) !== undefined);
      if (!items.length) return void w.add(`${ind}${head}[]${tail}`, o);
      w.add(`${ind}${head}[`, o);
      items.forEach((x, i) => { emit(x, o, ind + '  ', '', i < items.length - 1 ? ',' : ''); });
      return void w.add(`${ind}]${tail}`, o);
    }
    if (v !== null && typeof v === 'object') {
      const entries = Object.entries(v).filter(([, x]) => unwrap(x) !== undefined);
      if (!entries.length) return void w.add(`${ind}${head}{}${tail}`, o);
      w.add(`${ind}${head}{`, o);
      entries.forEach(([k, x], i) => { emit(x, o, ind + '  ', `${JSON.stringify(k)}: `, i < entries.length - 1 ? ',' : ''); });
      return void w.add(`${ind}}${tail}`, o);
    }
    w.add(`${ind}${head}${JSON.stringify(v)}${tail}`, o);
  };
  emit(value, origin, '', '', '');
  return w;
}

export function entryOf(path: string, w: LineWriter, executable = false): FileEntry {
  const t = w.finish();
  const target = targetOf(path);
  return {
    path,
    ...(target ? { target } : {}),
    content: t.content,
    executable,
    policy: policyOf(path),
    lines: t.lines,
    sources: t.sources,
    sha256: t.sha256,
  };
}

export const byPath = (a: { path: string }, b: { path: string }): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** FileTree.hash: sha256 over "path\0(755|644)\0sha256\n" for every file, in order. */
export function treeHash(files: FileEntry[]): string {
  return sha256Hex(files.map((f) => `${f.path}\0${f.executable ? 755 : 644}\0${f.sha256}\n`).join(''));
}
