/**
 * The layer every exec target (Codex, Pi) shares, emitted once whichever of them are on
 * (docs/research/harness-targets.md §3.1): neutral roles in `.flowbench/agents/` and the library
 * skills in `.agents/skills/`. No command, orchestrator or AGENTS.md block: FlowBench's engine
 * walks every run (docs/engine.md).
 */
import type { FileEntry } from '@flowbench/schema';
import { emitRole } from '../agents.js';
import type { Model } from '../model.js';
import { emitSkill } from '../skills.js';

export const AGENTS_SKILLS = 'payload/agents/skills';

export function emitExecShared(m: Model): FileEntry[] {
  const files: FileEntry[] = [];
  for (const a of m.usedAgents) files.push(emitRole(m, a));
  for (const k of m.usedSkills) files.push(...emitSkill(m, k, AGENTS_SKILLS));
  return files;
}
