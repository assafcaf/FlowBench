/**
 * ADR-0058 item 2: plumbing comes from the platform that runs, not from the stored build. A
 * published version keeps its build (intent and the plumbing of the day it was built); when it is
 * dressed, `freshPlumbing` lays today's plumbing over it, so a run of an old version gets today's
 * fb.sh, guard code and launch wrappers. The workflow's own part (the intent, `splitBuild`) is kept
 * byte for byte, or read the same through its intent view, so the version's pin still holds (the
 * Compiler checks it again).
 *
 * What is replaced, by author (build.ts): the kit's files; the line files; the compiler and kit
 * names in the manifests and the lock; the platform's own deny rules in Claude's settings; the Pi
 * guard's code around its `export const` lines; Codex's launch wrapper around each agent hook.
 */
import type { FileEntry, FileTree, KitFiles } from '@flowbench/schema';
import { LineWriter } from '../text/index.js';
import { byPath, entryOf, treeHash } from './files.js';
import { HARNESS_DENY } from './fbsh.js';
import { emitGitattributes, emitGitignore } from './meta.js';
import { O } from './model.js';
import { codexHookCommand } from './targets/codex.js';
import { GUARD_HEAD } from './targets/pi.js';
import { GUARD_BODY } from './targets/pi-guard.generated.js';

const MANIFESTS = ['manifest.json', 'payload/flowbench/manifest.json'];
const SETTINGS = 'payload/settings.json';
const PI_GUARD = 'payload/pi/extensions/flowbench-guard.ts';
const CODEX_HOOKS = 'payload/codex-hooks.json';
const LOCK = 'harness.lock.json';
const GITIGNORE = 'payload/gitignore.lines';
const GITATTRIBUTES = 'payload/gitattributes.lines';
/** The wrapper's shape, any release: the agent (shell-quoted), the runtime and the script it runs. */
const CODEX_WRAPPED = /^\[ "\$\{FLOWBENCH_AGENT:-\}" = (.+?) \] \|\| exit 0; .*; (\S+) "\$top\/([^"]+)" >&2 \|\| exit 2$/;

export interface Today {
  kit: KitFiles;
  compilerVersion: string;
}

const text = (path: string, content: string, executable = false): FileEntry => entryOf(path, new LineWriter().add(content, O.compiler('plumbing')), executable);
const json = (v: unknown): string => JSON.stringify(v, null, 2) + '\n';
const parsed = (content: string): Record<string, unknown> | undefined => {
  try {
    const v: unknown = JSON.parse(content);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};
const record = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

/** A manifest naming today's compiler and kit. */
function manifest(f: FileEntry, today: Today): FileEntry {
  const o = parsed(f.content);
  const h = record(o?.['harness']);
  if (o === undefined || h === undefined) return f;
  return text(f.path, json({ ...o, harness: { ...h, compilerVersion: today.compilerVersion, kitVersion: today.kit.version } }));
}

/** Claude's settings with today's platform deny rules: today's first, as the compiler writes them, then the workflow's own in their order. */
function settings(f: FileEntry): FileEntry {
  const o = parsed(f.content);
  const p = record(o?.['permissions']);
  if (o === undefined || p === undefined || !Array.isArray(p['deny'])) return f;
  const deny: unknown[] = p['deny'];
  if (HARNESS_DENY.every((r) => deny.includes(r))) return f;
  const own = deny.filter((r) => !(typeof r === 'string' && HARNESS_DENY.includes(r)));
  return text(f.path, json({ ...o, permissions: { ...p, deny: [...HARNESS_DENY, ...own] } }));
}

/** The Pi guard: its name line and its `export const` lines (the workflow's rules, hooks, tools) inside today's code. */
function guard(f: FileEntry): FileEntry {
  const lines = f.content.split('\n');
  const own = lines.filter((l) => l.startsWith('export const '));
  if (!own.length) return f;
  const w = new LineWriter();
  const c = O.compiler('pi-guard');
  w.add(lines[0] ?? '', c);
  for (const l of GUARD_HEAD) w.add(l, c);
  for (const l of own) w.add(l, c);
  w.add(GUARD_BODY.trim(), c);
  return entryOf(f.path, w, f.executable);
}

/** Codex's hooks: each agent's hook inside today's launch wrapper. */
function codexHooks(f: FileEntry): FileEntry {
  if (parsed(f.content) === undefined) return f;
  const rewrapped = JSON.parse(f.content, (k, x: unknown) => {
    if (k !== 'command' || typeof x !== 'string') return x;
    const m = CODEX_WRAPPED.exec(x);
    return m ? codexHookCommand(m[1] ?? '', m[2] ?? '', m[3] ?? '') : x;
  }) as unknown;
  return text(f.path, json(rewrapped));
}

/** The lock naming today's compiler and kit, and the tree it now sits in. */
function lock(f: FileEntry, rest: readonly FileEntry[], today: Today): FileEntry {
  const o = parsed(f.content);
  if (o === undefined) return f;
  return text(f.path, json({ ...o, treeHash: treeHash([...rest].sort(byPath)), compilerVersion: today.compilerVersion, kitVersion: today.kit.version }));
}

/**
 * `build` with today's plumbing. The kit's files are today's (one the build lacks is added); the
 * mixed files keep the workflow's part and take today's; files of a kind this release does not
 * know are left as the build has them.
 */
export function freshPlumbing(build: FileTree, today: Today): FileTree {
  const byName = new Map(build.files.map((f) => [f.path, f]));
  for (const [path, k] of Object.entries(today.kit.files)) byName.set(path, entryOf(path, new LineWriter().add(k.content, O.kit(path)), k.executable));
  if (byName.has(GITIGNORE)) byName.set(GITIGNORE, emitGitignore());
  for (const path of MANIFESTS) {
    const f = byName.get(path);
    if (f) byName.set(path, manifest(f, today));
  }
  const s = byName.get(SETTINGS);
  if (s) byName.set(SETTINGS, settings(s));
  const g = byName.get(PI_GUARD);
  if (g) byName.set(PI_GUARD, guard(g));
  const h = byName.get(CODEX_HOOKS);
  if (h) byName.set(CODEX_HOOKS, codexHooks(h));
  if (byName.has(GITATTRIBUTES)) {
    byName.delete(GITATTRIBUTES);
    byName.set(GITATTRIBUTES, emitGitattributes([...byName.values()]));
  }
  const l = byName.get(LOCK);
  if (l) {
    byName.delete(LOCK);
    byName.set(LOCK, lock(l, [...byName.values()], today));
  }
  const files = [...byName.values()].sort(byPath);
  return { files, hash: treeHash(files), sourceHash: build.sourceHash };
}
