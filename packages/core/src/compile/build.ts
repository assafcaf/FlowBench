/**
 * ADR-0058 item 2: a compiled harness is two trees. **Intent** is what the workflow says: its agents,
 * rules, skills, scripts, settings, servers, manifest, the document itself. **Plumbing** is the
 * platform's: the kit's files (fb.sh, install scripts, the dress applier), version stamps, the lock,
 * origins, the line files git reads. A published version's pin is the hash of its intent alone, so a
 * compiler or kit release, which changes plumbing, never changes a pin.
 *
 * Two files mix both. Their intent view leaves the platform's part out:
 * - a manifest names the compiler and kit that wrote it (`harness.compilerVersion`, `harness.kitVersion`);
 * - Claude's settings carry the platform's own deny rules on its files (`HARNESS_DENY`);
 * - Pi's guard extension is the platform's runtime with the harness's rules, hooks and tools as
 *   its `export const` lines: only those lines are intent;
 * - Claude's settings carry the agents' hooks as calls of the platform's hook runner
 *   (`.flowbench/bin/claude-hook.mjs`): each command's intent is its agent, runtime and script, and
 *   the runner's own SessionStart record is the platform's.
 * - Codex's hooks file, which older releases emitted, holds the agents' hooks inside the platform's
 *   launch wrapper: each command's intent is its agent, runtime and script. Kept so a stored build
 *   that has one keeps its pin.
 *
 * The rule (tech lead, ADR-0058): class by author, not by file. What the workflow declares (its
 * agents, hooks, permission rules, tools) is intent; the mechanism that enforces it (guard code,
 * launch wrappers, anything the platform adds for itself) is plumbing. A file holding both is read
 * through an intent view here.
 *
 * Every path the compiler emits is classed here; the inventory test fails on one it does not know.
 */
import type { FileEntry, FileTree } from '@flowbench/schema';
import { sha256Hex } from '../text/hash.js';
import { HARNESS_DENY } from './fbsh.js';
import { hookOf, SESSION_RECORDER } from './perms.js';

export type BuildKind = 'intent' | 'plumbing';

/** Codex's hooks file, which releases before QA P15-5 part 3 emitted (Codex hooks are refused since):
 *  still classed and read through its intent view, so a build stored with one keeps its pin. */
const CODEX_HOOKS_PATH = 'payload/codex-hooks.json';
/** The launch wrapper those releases put around an agent's hook script. */
const CODEX_WRAPPED = /^\[ "\$\{FLOWBENCH_AGENT:-\}" = (.+?) \] \|\| exit 0; .*; (\S+) "\$top\/([^"]+)" >&2 \|\| exit 2$/;
const codexIntent = (command: string): unknown => {
  const m = CODEX_WRAPPED.exec(command);
  return m ? { agent: m[1], runtime: m[2], script: m[3] } : command;
};

/** Plumbing by exact path: version stamps, metadata about the build, the kit's own files, the line files git reads. */
const PLUMBING_PATHS = new Set([
  'VERSION',
  'README.md',
  'harness.lock.json',
  'origins.json',
  'install.sh',
  'uninstall.sh',
  'bin/dress.mjs',
  '.gitattributes',
  'payload/flowbench/VERSION',
  'payload/flowbench/bin/fb.sh',
  'payload/flowbench/bin/claude-hook.mjs',
  'payload/gitignore.lines',
  'payload/gitattributes.lines',
]);

/** Intent by exact path or folder: what the workflow's own definitions compile to. */
const INTENT_PATHS = new Set(['harness.json', 'manifest.json', 'payload/settings.json', 'payload/mcp.json', 'payload/AGENTS.md', 'payload/CLAUDE.md', 'payload/flowbench/workflow.json', 'payload/flowbench/manifest.json', 'payload/config.env', CODEX_HOOKS_PATH]);
const INTENT_DIRS = ['payload/claude/', 'payload/codex/', 'payload/pi/', 'payload/agents/', 'payload/flowbench/rules/', 'payload/flowbench/scripts/', 'payload/flowbench/artifacts/', 'payload/flowbench/briefs/', 'payload/flowbench/skills/', 'payload/flowbench/agents/'];

/**
 * Which tree a harness path belongs to; `undefined` for a path this table does not know (the
 * inventory test fails on it, so a new emitted file is classed on purpose). `kitPaths`: the kit's
 * own files, all plumbing.
 */
export function buildKind(path: string, kitPaths: ReadonlySet<string> = new Set()): BuildKind | undefined {
  if (kitPaths.has(path) || PLUMBING_PATHS.has(path)) return 'plumbing';
  if (INTENT_PATHS.has(path) || INTENT_DIRS.some((d) => path.startsWith(d))) return 'intent';
  return undefined;
}

const MANIFESTS = new Set(['manifest.json', 'payload/flowbench/manifest.json']);
const SETTINGS = new Set(['payload/settings.json']);
const PI_GUARD = 'payload/pi/extensions/flowbench-guard.ts';
const DENIED = new Set(HARNESS_DENY);

/** The settings hooks as intent: each agent hook as its agent, runtime and script; the runner's
 *  session recorder (the platform's) left out, and an event left with nothing dropped. */
function hooksIntent(hooks: unknown): unknown {
  if (typeof hooks !== 'object' || hooks === null) return hooks;
  const out: Record<string, unknown> = {};
  for (const [event, entries] of Object.entries(hooks as Record<string, unknown>)) {
    if (!Array.isArray(entries)) {
      out[event] = entries;
      continue;
    }
    const kept = entries.filter((e) => !(isRecord(e) && Array.isArray(e['hooks']) && e['hooks'].every((h) => isRecord(h) && h['command'] === SESSION_RECORDER)));
    const asIntent = (h: unknown): unknown => (isRecord(h) && typeof h['command'] === 'string' ? (hookOf(h['command']) ?? h) : h);
    const read = kept.map((e: unknown): unknown => (isRecord(e) && Array.isArray(e['hooks']) ? { ...e, hooks: (e['hooks'] as unknown[]).map(asIntent) } : e));
    if (read.length) out[event] = read;
  }
  return out;
}
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A file's text as the intent hash reads it: the platform's part of a mixed file left out (see the
 * top of this file). Text that is not the JSON it should be is read whole: it is then all intent,
 * and a change to it changes the pin, which is the safe side.
 */
export function intentView(path: string, content: string): string {
  if (path === PI_GUARD) return content.split('\n').filter((l) => l.startsWith('export const ')).join('\n');
  if (!MANIFESTS.has(path) && !SETTINGS.has(path) && path !== CODEX_HOOKS_PATH) return content;
  let v: unknown;
  try {
    v = JSON.parse(content);
  } catch {
    return content;
  }
  if (typeof v !== 'object' || v === null) return content;
  const o = v as Record<string, unknown>;
  if (MANIFESTS.has(path) && typeof o['harness'] === 'object' && o['harness'] !== null) {
    const { compilerVersion: _c, kitVersion: _k, ...rest } = o['harness'] as Record<string, unknown>;
    return JSON.stringify({ ...o, harness: rest });
  }
  if (path === CODEX_HOOKS_PATH) return JSON.stringify(o, (k, x: unknown) => (k === 'command' && typeof x === 'string' ? codexIntent(x) : x));
  if (SETTINGS.has(path)) {
    const p = typeof o['permissions'] === 'object' && o['permissions'] !== null ? (o['permissions'] as Record<string, unknown>) : undefined;
    const deny = p && Array.isArray(p['deny']) ? p['deny'].filter((r) => !(typeof r === 'string' && DENIED.has(r))) : p?.['deny'];
    return JSON.stringify({ ...o, ...(p ? { permissions: { ...p, deny } } : {}), ...(o['hooks'] !== undefined ? { hooks: hooksIntent(o['hooks']) } : {}) });
  }
  return content;
}

/** A compiled harness as its two trees, with the intent tree's own hash (the pin, ADR-0058). */
export interface SplitBuild {
  intent: { files: FileEntry[]; hash: string };
  plumbing: { files: FileEntry[] };
  /** Paths the table does not class. Empty for every harness the compiler makes (tested). */
  unknown: string[];
}

/** The intent hash: `path\0mode\0sha256(intent view)\n` over the intent files, in path order. */
export function intentHash(files: readonly FileEntry[]): string {
  return sha256Hex(
    [...files]
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .map((f) => `${f.path}\0${f.executable ? 755 : 644}\0${sha256Hex(intentView(f.path, f.content))}\n`)
      .join(''),
  );
}

/** Split `tree` into intent and plumbing (ADR-0058 item 2). A path the table does not know is named in `unknown` and kept with intent, so it changes the pin rather than escape it. */
export function splitBuild(tree: FileTree, kitPaths: ReadonlySet<string> = new Set()): SplitBuild {
  const intent: FileEntry[] = [];
  const plumbing: FileEntry[] = [];
  const unknown: string[] = [];
  for (const f of tree.files) {
    const kind = buildKind(f.path, kitPaths);
    if (kind === undefined) unknown.push(f.path);
    (kind === 'plumbing' ? plumbing : intent).push(f);
  }
  return { intent: { files: intent, hash: intentHash(intent) }, plumbing: { files: plumbing }, unknown };
}
