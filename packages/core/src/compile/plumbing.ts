/**
 * ADR-0058 item 2: plumbing comes from the platform that runs, not from the stored build. A
 * published version keeps its build (intent and the plumbing of the day it was built); when it is
 * dressed, `freshPlumbing` lays today's plumbing over it, so a run of an old version gets today's
 * fb.sh, guard code and launch wrappers. The workflow's own part (the intent, `splitBuild`) is kept
 * byte for byte, or read the same through its intent view, so the version's pin still holds (the
 * Compiler checks it again).
 *
 * What is replaced, by author (build.ts): the kit's files; the line files; the compiler and kit
 * names in the manifests and the lock; the platform's own deny rules in Claude's settings and its
 * hook runner (`claude-hook.mjs`) with the calls of it there; the Pi guard's code around its
 * `export const` lines. Codex's hooks file of older releases is left as the build has it: this
 * release emits none (Codex hooks are refused) and has no wrapper of its own to put around them.
 */
import type { FileEntry, FileTree, KitFiles } from '@flowbench/schema';
import { LineWriter } from '../text/index.js';
import { byPath, entryOf, treeHash } from './files.js';
import { HARNESS_DENY } from './fbsh.js';
import { emitGitattributes, emitGitignore } from './meta.js';
import { O } from './model.js';
import { HOOK_RUNNER, HOOK_RUNNER_PATH } from './hookrunner.js';
import { SESSION_RECORDER, hookCommand, hookOf } from './perms.js';
import { GUARD_HEAD } from './targets/pi.js';
import { GUARD_BODY } from './targets/pi-guard.generated.js';

const MANIFESTS = ['manifest.json', 'payload/flowbench/manifest.json'];
const SETTINGS = 'payload/settings.json';
const PI_GUARD = 'payload/pi/extensions/flowbench-guard.ts';
const RUNNER = `payload/${HOOK_RUNNER_PATH.slice(1)}`;
const LOCK = 'harness.lock.json';
const GITIGNORE = 'payload/gitignore.lines';
const GITATTRIBUTES = 'payload/gitattributes.lines';
/** A session recorder of any release: the runner's `session` call. */
const RECORDER = /claude-hook\.mjs" session$/;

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

/** Claude's hooks with today's runner calls: each agent hook a release wrote as a runner call, and the
 *  runner's session recorder, as today writes them; any other hook (the repo's own) as it is. */
function hooks(v: unknown): unknown {
  const o = record(v);
  if (o === undefined) return v;
  const call = (h: unknown): unknown => {
    const r = record(h);
    if (r === undefined || typeof r['command'] !== 'string') return h;
    const own = hookOf(r['command']);
    if (own) return { ...r, command: hookCommand(own.agent, own.runtime, own.script) };
    return RECORDER.test(r['command']) ? { ...r, command: SESSION_RECORDER } : h;
  };
  return Object.fromEntries(Object.entries(o).map(([event, entries]) => [event, Array.isArray(entries) ? entries.map((e: unknown) => { const r = record(e); return r && Array.isArray(r['hooks']) ? { ...r, hooks: r['hooks'].map(call) } : e; }) : entries]));
}

/** Claude's settings with today's platform part: its deny rules first, as the compiler writes them,
 *  then the workflow's own in their order; its hook runner calls as today writes them. */
function settings(f: FileEntry): FileEntry {
  const o = parsed(f.content);
  if (o === undefined) return f;
  const p = record(o['permissions']);
  const deny: unknown[] | undefined = p && Array.isArray(p['deny']) ? p['deny'] : undefined;
  const next = {
    ...o,
    ...(p && deny && !HARNESS_DENY.every((r) => deny.includes(r)) ? { permissions: { ...p, deny: [...HARNESS_DENY, ...deny.filter((r) => !(typeof r === 'string' && HARNESS_DENY.includes(r)))] } } : {}),
    ...(o['hooks'] === undefined ? {} : { hooks: hooks(o['hooks']) }),
  };
  return JSON.stringify(next) === JSON.stringify(o) ? f : text(f.path, json(next));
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
  if (byName.has(RUNNER)) byName.set(RUNNER, entryOf(RUNNER, new LineWriter().add(HOOK_RUNNER, O.compiler('hooks'))));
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

/** The agent of a Codex hook command older releases wrapped (the agent shell-quoted). */
const CODEX_AGENT = /^\[ "\$\{FLOWBENCH_AGENT:-\}" = '([^']+)' \] \|\| exit 0; /;
const HOOKS_LINE = 'export const HOOKS: Hook[] = ';

/**
 * The agents whose hooks a build declares, in any form a release wrote them: Claude's settings
 * (runner calls), Pi's guard (`HOOKS`), Codex's hooks file of older releases. Whether the machine's
 * harness runs them is the engine's to check at admission (ADR-0046 readiness, T10's words), so a
 * stored build's hooks never silently go unrun.
 */
export function declaredHooks(files: readonly FileEntry[]): string[] {
  const agents = new Set<string>();
  const commands = (content: string, each: (command: string) => void): void => {
    try {
      JSON.parse(content, (k, x: unknown) => {
        if (k === 'command' && typeof x === 'string') each(x);
        return x;
      });
    } catch {
      // not JSON: declares nothing this can read
    }
  };
  for (const f of files) {
    if (f.path === SETTINGS)
      commands(f.content, (c) => {
        const own = hookOf(c);
        if (own) agents.add(own.agent);
      });
    else if (f.path === 'payload/codex-hooks.json')
      commands(f.content, (c) => {
        const m = CODEX_AGENT.exec(c);
        if (m?.[1] !== undefined) agents.add(m[1]);
      });
    else if (f.path === PI_GUARD) {
      const line = f.content.split('\n').find((l) => l.startsWith(HOOKS_LINE));
      if (line === undefined) continue;
      try {
        const hooks: unknown = JSON.parse(line.slice(HOOKS_LINE.length).replace(/;$/, ''));
        if (Array.isArray(hooks)) for (const h of hooks) if (typeof record(h)?.['agent'] === 'string') agents.add(record(h)?.['agent'] as string);
      } catch {
        // a guard line this release cannot read declares nothing it can check
      }
    }
  }
  return [...agents].sort();
}
