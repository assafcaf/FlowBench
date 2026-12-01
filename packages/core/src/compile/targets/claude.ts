/** Claude Code (native subagents): `.claude/agents`, `.claude/skills`, settings.json, CLAUDE.md. */
import { emitAgent, emitRunner } from '../agents.js';
import { nativeDispatcher } from '../dispatch.js';
import { emitMcp, emitSettings } from '../perms.js';
import { emitClaudeMd } from '../readme.js';
import { rootTriggers } from '../entry.js';
import { emitOrchestrator } from '../orchestrator.js';
import { emitEntry, emitSkill } from '../skills.js';
import type { TargetAdapter } from './types.js';

export const claude: TargetAdapter = {
  id: 'claude',
  orchestration: 'native',
  emit(m, ctx) {
    const files = [];
    for (const a of m.usedAgents) files.push(...emitAgent(m, a));
    if (m.runner) files.push(emitRunner(m));
    for (const t of rootTriggers(m)) files.push(emitEntry(m, t, nativeDispatcher));
    for (const info of m.wfs) files.push(emitOrchestrator(m, info, nativeDispatcher));
    for (const k of m.usedSkills) files.push(...emitSkill(m, k));
    files.push(emitSettings(m, ctx.perms), ...emitClaudeMd(m));
    const mcp = emitMcp(m);
    if (mcp) files.push(mcp);
    return files;
  },
  check: () => [],
  readme: 'Claude Code: `/<command>`; agents run as native subagents (`.claude/agents/`, `.claude/skills/`, `.claude/settings.json`, `CLAUDE.md`).',
  builtins: { agents: ['general-purpose', 'Explore', 'Plan'], commands: [] },
};
