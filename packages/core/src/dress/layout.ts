/** Where each harness payload file lands in a dressed repo, how it is dressed and which target
 *  owns it. Shared by compile (FileEntry.target/policy) and the dressers (a harness on disk). */
import type { FilePolicy } from '@flowbench/schema';
import { must } from '../fault.js';

/** Payload folders copied as they are (policy managed): harness path prefix → target prefix. */
export const PAYLOAD_DIRS: ReadonlyArray<readonly [string, string]> = [
  ['payload/flowbench/', '.flowbench/'],
  ['payload/claude/', '.claude/'],
  ['payload/agents/', '.agents/'],
  ['payload/codex/', '.codex/'],
  ['payload/pi/', '.pi/'],
];

/** Payload files merged into a file of the target: harness path → [target, policy]. */
export const PAYLOAD_FILES: Readonly<Record<string, readonly [string, FilePolicy]>> = {
  'payload/settings.json': ['.claude/settings.json', 'json-merge'],
  'payload/mcp.json': ['.mcp.json', 'json-merge'],
  'payload/claude-md-block.md': ['CLAUDE.md', 'md-block'],
  'payload/agents-md-block.md': ['AGENTS.md', 'md-block'],
  'payload/codex-hooks.json': ['.codex/hooks.json', 'json-merge'],
  'payload/gitignore.lines': ['.gitignore', 'lines'],
  'payload/gitattributes.lines': ['.gitattributes', 'lines'],
  'payload/config.env': ['.flowbench/config.env', 'once'],
};

/**
 * json-merge files whose entries under a key are each one thing, not settings to merge: a tool
 * server in `.mcp.json` is the harness's or the repo's, never a mix of both (their command with
 * our transport would start a server neither wrote). An entry the repo already has under the
 * same name that differs from the harness's stops the dress (planJson).
 */
export const WHOLE_ENTRIES: Readonly<Record<string, { key: string; what: string }>> = {
  '.mcp.json': { key: 'mcpServers', what: 'tool server' },
};

/** Where a payload file lands in the target repository. */
export function targetOf(path: string): string | undefined {
  for (const [from, to] of PAYLOAD_DIRS) if (path.startsWith(from)) return to + path.slice(from.length);
  return PAYLOAD_FILES[path]?.[0];
}

export function policyOf(path: string): FilePolicy {
  if (PAYLOAD_DIRS.some(([from]) => path.startsWith(from))) return 'managed';
  return PAYLOAD_FILES[path]?.[1] ?? 'harness-only';
}

/** Which target a dressed file belongs to ("shared" = every target uses it), from its target
 *  path: the dress lock records it, and dropping a target removes that target's files. */
export function ownerOf(target: string): string {
  if (target.startsWith('.claude/') || target === 'CLAUDE.md' || target === '.mcp.json' || target === '.flowbench/claude-md-snippet.md') return 'claude';
  if (target.startsWith('.codex/') || /^\.agents\/skills\/[^/]+\/agents\/openai\.yaml$/.test(target)) return 'codex';
  if (target.startsWith('.pi/')) return 'pi';
  const m = /^\.flowbench\/targets\/([a-z]+)\//.exec(target);
  return m ? must(m[1], 'm[1]') : 'shared';
}

