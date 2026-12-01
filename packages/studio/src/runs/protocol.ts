/**
 * How a run is orchestrated is the app's, not the repo's (docs/engine.md). A run is pinned to the
 * workflow definition it started with (`definition.json` in its run folder); at every turn the app
 * compiles that definition with its own compiler and gives the run's worktree the result's text:
 * the agent files and the workflow's skills, which carry the workflow's words and nothing of ours. So two runs of the same
 * workflow behave the same whatever day their repo was dressed, and a compiler fix reaches a run
 * at its next turn. The workflow's own files (manifest, scripts, rules) stay as dressed: fb.sh
 * checks them against the lock.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { compile, COMPILER_VERSION, DRESSED_WORKFLOW, resolveTargets, targetOf } from '@flowbench/core';
import { KIT } from '@flowbench/kit';
import { runDirOf } from './fb.js';

/** The compiler version the app compiles with (written into each harness): core's. */
export { COMPILER_VERSION };

/** The pinned definition, in the run folder. */
export const DEFINITION = 'definition.json';

/** Dressed paths that are orchestration text, rendered by the app per turn. */
const PROTOCOL = ['.claude/skills/', '.claude/agents/', '.flowbench/jobs/', '.agents/', '.codex/', '.pi/'];
export const isProtocol = (path: string): boolean => PROTOCOL.some((p) => path.startsWith(p));
/** Files the harness puts a block in (between its markers), the rest being the person's. */
const BLOCKS = new Set(['CLAUDE.md', 'AGENTS.md']);
/** A file the app renders over at run time (skip-worktree): its committed text is the dressed one. */
export const isRendered = (path: string): boolean => isProtocol(path) || BLOCKS.has(path);
const BLOCK = /<!-- flowbench:begin (\S+) -->[\s\S]*?<!-- flowbench:end \1 -->/;

/** Keep the definition a run starts with, so every turn renders from the same workflow. */
export function pinDefinition(mainCheckout: string, runId: string, definition: unknown): void {
  const dir = runDirOf(mainCheckout, runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, DEFINITION), JSON.stringify(definition, null, 2) + '\n');
}

/** The definition a run is pinned to, or undefined for a run started before pinning. */
export function pinnedDefinition(mainCheckout: string, runId: string): unknown {
  try {
    return JSON.parse(readFileSync(join(runDirOf(mainCheckout, runId), DEFINITION), 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** The workflow dressed into a checkout (`.flowbench/workflow.json`; repos dressed before it have none), or undefined. */
export function dressedDefinition(checkout: string): unknown {
  try {
    return JSON.parse(readFileSync(join(checkout, DRESSED_WORKFLOW), 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

const tracked = (checkout: string, rel: string): boolean => {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', rel], { cwd: checkout, stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
};

export interface ProtocolResult {
  /** `legacy`: no pinned definition (the run keeps its dressed text); `failed`: it does not compile with this app. */
  state: 'rendered' | 'legacy' | 'failed';
  /** Files whose text changed. */
  written: string[];
}

const skip = (checkout: string, rel: string): void => {
  try {
    execFileSync('git', ['update-index', '--skip-worktree', '--', rel], { cwd: checkout, stdio: 'ignore', windowsHide: true });
  } catch {
    /* tracked a moment ago; nothing more to do */
  }
};

/** The harness files a checkout's lock names (`.flowbench/lock.json`), or none. */
function lockedFiles(checkout: string): string[] {
  try {
    const lock = JSON.parse(readFileSync(join(checkout, '.flowbench', 'lock.json'), 'utf8')) as { files?: Array<{ path?: unknown }> };
    return (lock.files ?? []).map((f) => f.path).filter((p): p is string => typeof p === 'string');
  } catch {
    return [];
  }
}

/** `text` without its harness block (and the blank line it leaves), or unchanged when it has none. */
export function withoutBlock(text: string): string {
  return BLOCK.test(text) ? text.replace(BLOCK, '').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '\n') : text;
}

/**
 * Give `checkout` (the run's own worktree, never the person's checkout) what this app's compiler
 * makes from the run's pinned definition: the agent files and the workflow's own skills, with the
 * workflow's words only. A repo dressed by an older FlowBench also holds protocol text the platform
 * no longer has (orchestrator skills, job files, a block in CLAUDE.md or AGENTS.md): it is taken out
 * of the run's worktree, so no agent of the run reads it. Only files the dressed harness has are
 * touched (a new file would be committed by the run); git is told to leave them alone
 * (skip-worktree), so the run never commits the app's text.
 */
export function renderProtocol(mainCheckout: string, checkout: string, runId: string, compilerVersion = COMPILER_VERSION): ProtocolResult {
  const def = pinnedDefinition(mainCheckout, runId);
  if (def === undefined) return { state: 'legacy', written: [] };
  let res;
  try {
    const targets = resolveTargets(def as Parameters<typeof resolveTargets>[0]).map((t) => t.id);
    res = compile(def, { kit: KIT, compilerVersion, targets });
  } catch {
    return { state: 'failed', written: [] };
  }
  if (!res.ok || !res.tree) return { state: 'failed', written: [] };
  const written: string[] = [];
  const made = new Set<string>();
  for (const f of res.tree.files) {
    const rel = targetOf(f.path);
    if (!rel || !isProtocol(rel)) continue;
    made.add(rel);
    const abs = join(checkout, rel);
    if (!existsSync(abs) || !tracked(checkout, rel)) continue;
    if (readFileSync(abs, 'utf8') === f.content) continue;
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.content);
    skip(checkout, rel);
    written.push(rel);
  }
  // what an older dress left: protocol files this compile does not make, and the harness block
  for (const rel of lockedFiles(checkout)) {
    if (!isProtocol(rel) || made.has(rel)) continue;
    const abs = join(checkout, rel);
    if (!existsSync(abs) || !tracked(checkout, rel)) continue;
    skip(checkout, rel);
    rmSync(abs);
    // and the folders it leaves empty (a skill's folder), up to the checkout
    for (let d = dirname(abs); d.startsWith(checkout + sep) && readdirSync(d).length === 0; d = dirname(d)) rmdirSync(d);
    written.push(rel);
  }
  for (const rel of BLOCKS) {
    const abs = join(checkout, rel);
    if (!existsSync(abs) || !tracked(checkout, rel)) continue;
    const now = readFileSync(abs, 'utf8');
    const text = withoutBlock(now);
    if (text === now) continue;
    writeFileSync(abs, text);
    skip(checkout, rel);
    written.push(rel);
  }
  return { state: 'rendered', written };
}
