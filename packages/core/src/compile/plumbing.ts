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
 * hook runner (`claude-hook.mjs`) with the calls of it there (hooks an older release wired in an
 * agent's frontmatter, which Claude Code never ran headless, are wired there too); the Pi guard's code around its
 * `export const` lines. Codex's hooks file of older releases is left as the build has it: this
 * release emits none (Codex hooks are refused) and has no wrapper of its own to put around them.
 */
import type { FileEntry, FileTree, KitFiles } from '@flowbench/schema';
import { parse as parseYaml } from 'yaml';
import { LineWriter } from '../text/index.js';
import { byPath, entryOf, treeHash } from './files.js';
import { HARNESS_DENY } from './fbsh.js';
import { emitGitattributes, emitGitignore } from './meta.js';
import { intentHash } from './build.js';
import { sha256Hex } from '../text/hash.js';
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

/** Where Claude agents' definitions sit in a harness; releases before QA P15-5 part 3 wired their hooks in this frontmatter. */
const CLAUDE_AGENTS = 'payload/claude/agents/';
/** The tail of a frontmatter hook command those releases wrote: the runtime and the script it runs. */
const FRONTMATTER_RUN = /; (\S+) "\$CLAUDE_PROJECT_DIR\/([^"]+)" >&2 \|\| exit 2$/;

/** One agent hook as the workflow declares it: whose, on which event and matcher, which script with which runtime. */
interface Declared {
  agent: string;
  event: string;
  matcher?: string;
  runtime: string;
  script: string;
}

/**
 * The hooks an agent file's frontmatter wires (releases before QA P15-5 part 3), and the file
 * without that wiring: which hooks an agent has is intent, how they reach Claude Code is plumbing
 * (tech lead, by author). Undefined for a file with none, or one this release cannot read.
 */
function frontmatterHooks(f: FileEntry): { hooks: Declared[]; file: FileEntry } | undefined {
  if (!f.path.startsWith(CLAUDE_AGENTS) || !f.content.startsWith('---\n')) return undefined;
  const end = f.content.indexOf('\n---\n', 3);
  if (end < 0) return undefined;
  const lines = f.content.slice(4, end).split('\n');
  const at = lines.findIndex((l) => l === 'hooks:');
  if (at < 0) return undefined;
  let fm: unknown;
  try {
    fm = parseYaml(lines.join('\n'));
  } catch {
    return undefined;
  }
  const agent = record(fm)?.['name'];
  const events = record(record(fm)?.['hooks']);
  if (typeof agent !== 'string' || events === undefined) return undefined;
  const hooks: Declared[] = [];
  for (const [event, entries] of Object.entries(events))
    for (const e of Array.isArray(entries) ? entries : []) {
      const matcher = record(e)?.['matcher'];
      const calls = record(e)?.['hooks'];
      for (const h of Array.isArray(calls) ? calls : []) {
        const command = record(h)?.['command'];
        const m = typeof command === 'string' ? FRONTMATTER_RUN.exec(command) : null;
        if (m?.[1] === undefined || m[2] === undefined) return undefined;
        hooks.push({ agent, event, ...(typeof matcher === 'string' ? { matcher } : {}), runtime: m[1], script: m[2] });
      }
    }
  let stop = at + 1;
  while (stop < lines.length && /^[\s-]/.test(lines[stop] ?? '')) stop++;
  const kept = [...lines.slice(0, at), ...lines.slice(stop)];
  const content = `---\n${kept.join('\n')}${f.content.slice(end)}`;
  return { hooks, file: { ...text(f.path, content, f.executable), policy: f.policy, ...(f.target === undefined ? {} : { target: f.target }) } };
}

/** Claude's settings with `hooks` wired as today wires them: runner calls, and the session recorder first. */
function wire(f: FileEntry, hooks: readonly Declared[]): FileEntry {
  const o = parsed(f.content);
  if (o === undefined || !hooks.length) return f;
  const out: Record<string, unknown[]> = {};
  for (const [event, entries] of Object.entries(record(o['hooks']) ?? {})) out[event] = Array.isArray(entries) ? [...(entries as unknown[])] : [];
  const has = (c: string) => JSON.stringify(out).includes(JSON.stringify(c));
  for (const h of hooks) {
    const command = hookCommand(h.agent, h.runtime, h.script);
    if (!has(command)) (out[h.event] ??= []).push({ ...(h.matcher !== undefined ? { matcher: h.matcher } : {}), hooks: [{ type: 'command', command }] });
  }
  if (!has(SESSION_RECORDER)) (out['SessionStart'] ??= []).unshift({ hooks: [{ type: 'command', command: SESSION_RECORDER }] });
  return text(f.path, json({ ...o, hooks: out }));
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
  // hooks an older release wired in agents' frontmatter (which Claude Code never runs headless) are wired as today wires them
  const declared: Declared[] = [];
  for (const f of [...byName.values()]) {
    const fm = frontmatterHooks(f);
    if (fm === undefined) continue;
    declared.push(...fm.hooks);
    byName.set(f.path, fm.file);
  }
  const s = byName.get(SETTINGS);
  if (s) byName.set(SETTINGS, wire(settings(s), declared));
  if (declared.length && s) byName.set(RUNNER, entryOf(RUNNER, new LineWriter().add(HOOK_RUNNER, O.compiler('hooks'))));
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
 * (runner calls), Claude agents' frontmatter and Codex's hooks file of older releases, Pi's guard
 * (`HOOKS`). Whether the machine's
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
    for (const h of frontmatterHooks(f)?.hooks ?? []) agents.add(h.agent);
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

/** Every Claude agent hook a build declares, by its meaning (agent, event, matcher, runtime, script), whatever wires it: runner calls in settings or an older release's frontmatter. */
function claudeHooks(files: readonly FileEntry[]): Declared[] {
  const out: Declared[] = [];
  for (const f of files) {
    out.push(...(frontmatterHooks(f)?.hooks ?? []));
    if (f.path !== SETTINGS) continue;
    for (const [event, entries] of Object.entries(record(parsed(f.content)?.['hooks']) ?? {}))
      for (const e of Array.isArray(entries) ? (entries as unknown[]) : []) {
        const matcher = record(e)?.['matcher'];
        const calls = record(e)?.['hooks'];
        for (const h of Array.isArray(calls) ? (calls as unknown[]) : []) {
          const command = record(h)?.['command'];
          const own = typeof command === 'string' ? hookOf(command) : undefined;
          if (own) out.push({ ...own, event, ...(typeof matcher === 'string' ? { matcher } : {}) });
        }
      }
  }
  return out;
}

/**
 * What a build means, hashed so that its wiring does not count: the intent hash's view of every
 * file, with Claude's agent hooks taken out of settings and frontmatter and hashed once by their
 * meaning. A dress checks that laying today's plumbing kept it (`freshPlumbing` never changes what
 * the workflow says); the pin itself stays the intent hash of the build as stored.
 */
export function meaningHash(intent: readonly FileEntry[]): string {
  const hooks = claudeHooks(intent)
    .map((h) => JSON.stringify([h.agent, h.event, h.matcher ?? null, h.runtime, h.script]))
    .sort();
  const unwired = intent.map((f) => {
    const fm = frontmatterHooks(f);
    if (fm) return { ...f, content: fm.file.content };
    if (f.path !== SETTINGS) return f;
    const o = parsed(f.content);
    if (o === undefined) return f;
    const { hooks: _wired, ...rest } = o;
    return { ...f, content: JSON.stringify(rest) };
  });
  return sha256Hex(`${intentHash(unwired)}\n${hooks.join('\n')}`);
}
