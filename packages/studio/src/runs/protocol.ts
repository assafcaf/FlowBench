/**
 * How a run is orchestrated is the app's, not the repo's (docs/engine.md). A run is pinned to the
 * workflow definition it started with (`definition.json` in its run folder); at every turn the app
 * compiles that definition with its own compiler and gives the run's worktree the result's
 * orchestration text: the skills, the job prompts and the agent files. So two runs of the same
 * workflow behave the same whatever day their repo was dressed, and a compiler fix reaches a run
 * at its next turn. The workflow's own files (manifest, scripts, rules) stay as dressed: fb.sh
 * checks them against the lock.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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

/** `text` with its harness block replaced by `block` (whose markers name the same harness); unchanged when it has none. */
export function withBlock(text: string, block: string): string {
  const name = BLOCK.exec(block)?.[1];
  if (!name) return text;
  const re = new RegExp(`<!-- flowbench:begin ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} -->[\\s\\S]*?<!-- flowbench:end ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} -->`);
  return re.test(text) ? text.replace(re, () => block.trim()) : text;
}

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

/**
 * Give `checkout` (the run's own worktree, never the person's checkout) the orchestration text
 * this app's compiler makes from the run's pinned definition. Only files the dressed harness has
 * are written (a new file would be committed by the run); git is told to leave them alone
 * (skip-worktree), so the run never commits the app's text. Job paths are absolute into this
 * checkout, so an agent in another worktree reads the current text too.
 */
export function renderProtocol(mainCheckout: string, checkout: string, runId: string, compilerVersion = COMPILER_VERSION): ProtocolResult {
  const def = pinnedDefinition(mainCheckout, runId);
  if (def === undefined) return { state: 'legacy', written: [] };
  let res;
  try {
    const targets = resolveTargets(def as Parameters<typeof resolveTargets>[0]).map((t) => t.id);
    // the engine's text: agent files with the workflow's own words only (no report protocol)
    res = compile(def, { kit: KIT, compilerVersion, targets, jobRoot: checkout, engine: true });
  } catch {
    return { state: 'failed', written: [] };
  }
  if (!res.ok || !res.tree) return { state: 'failed', written: [] };
  const written: string[] = [];
  for (const f of res.tree.files) {
    const rel = targetOf(f.path);
    if (!rel || !isRendered(rel)) continue;
    const abs = join(checkout, rel);
    if (!existsSync(abs) || !tracked(checkout, rel)) continue;
    const now = readFileSync(abs, 'utf8');
    // CLAUDE.md, AGENTS.md: only the harness's block changes; the rest is the person's
    const text = BLOCKS.has(rel) ? withBlock(now, f.content) : f.content;
    if (now === text) continue;
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
    try {
      execFileSync('git', ['update-index', '--skip-worktree', '--', rel], { cwd: checkout, stdio: 'ignore', windowsHide: true });
    } catch {
      /* tracked a moment ago; nothing more to do */
    }
    written.push(rel);
  }
  return { state: 'rendered', written };
}
