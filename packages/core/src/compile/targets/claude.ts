/** Claude Code: the agents (`.claude/agents`), the library skills (`.claude/skills`) and settings.json.
 *  No command, orchestrator or CLAUDE.md block: FlowBench's engine walks every run (docs/engine.md). */
import { emitAgent } from '../agents.js';
import { emitHookRunner, emitMcp, emitSettings } from '../perms.js';
import { emitSkill } from '../skills.js';
import type { TargetAdapter } from './types.js';

export const claude: TargetAdapter = {
  id: 'claude',
  orchestration: 'native',
  emit(m, ctx) {
    const files = [];
    for (const a of m.usedAgents) files.push(...emitAgent(m, a));
    for (const k of m.usedSkills) files.push(...emitSkill(m, k));
    files.push(emitSettings(m, ctx.perms, ctx.servers));
    const runner = emitHookRunner(m);
    if (runner) files.push(runner);
    // ADR-0047: in an engine run every server reaches the session through ACP, so none is in .mcp.json
    const mcp = ctx.servers === 'harness' ? emitMcp(m) : undefined;
    if (mcp) files.push(mcp);
    return files;
  },
  check: () => [],
  readme: 'Claude Code: each agent step is a Claude Code session as its agent (`.claude/agents/`, `.claude/skills/`, `.claude/settings.json`).',
  builtins: { agents: ['general-purpose', 'Explore', 'Plan'], commands: [] },
};
