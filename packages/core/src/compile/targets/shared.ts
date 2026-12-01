/**
 * The layer every exec target (Codex, Pi) shares, emitted once whichever of them are on
 * (docs/research/harness-targets.md §3.1): neutral roles in `.flowbench/agents/`, the entry
 * commands, orchestrators and library skills in `.agents/skills/` (exec prose), and the
 * `AGENTS.md` block.
 */
import type { FileEntry } from '@flowbench/schema';
import { emitRole } from '../agents.js';
import { execDispatcher } from '../dispatch.js';
import { emitAgentsMd } from '../readme.js';
import type { Model } from '../model.js';
import { rootTriggers } from '../entry.js';
import { emitOrchestrator } from '../orchestrator.js';
import { emitEntry, emitSkill } from '../skills.js';

export const AGENTS_SKILLS = 'payload/agents/skills';

export function emitExecShared(m: Model): FileEntry[] {
  const files: FileEntry[] = [];
  for (const a of m.usedAgents) files.push(emitRole(m, a));
  for (const t of rootTriggers(m)) files.push(emitEntry(m, t, execDispatcher, AGENTS_SKILLS));
  for (const info of m.wfs) files.push(emitOrchestrator(m, info, execDispatcher, AGENTS_SKILLS));
  for (const k of m.usedSkills) files.push(...emitSkill(m, k, AGENTS_SKILLS));
  files.push(emitAgentsMd(m));
  return files;
}
