/** piTools: an agent's Claude Code tools as Pi's `--tools` list. */
import { describe, expect, it } from 'vitest';
import type { AgentDef } from '@flowbench/schema';
import { piTools } from '../../src/index.js';

const agent = (extra: Partial<AgentDef>): AgentDef => ({ name: 'a', description: 'An agent.', system: 'You work.', ...extra });

describe('piTools', () => {
  const cases: Array<[string, Partial<AgentDef>, string]> = [
    ['no tools: Pi\'s default set', {}, ''],
    ['no tools, read-only: the read-only set', { workspace: 'readonly' }, 'read,bash,grep,find,ls'],
    ['tools mapped once each, bash always', { tools: ['Read', 'Edit', 'Read', 'Glob'] }, 'read,edit,find,bash'],
    ['a tool Pi has no name for is left out', { tools: ['WebFetch', 'Grep'] }, 'grep,bash'],
    ['read-only drops edit and write', { tools: ['Read', 'Edit', 'Write', 'LS'], workspace: 'readonly' }, 'read,ls,bash'],
    ['bash named by the agent is not doubled', { tools: ['Bash', 'Write'], workspace: 'worktree' }, 'bash,write'],
  ];
  for (const [name, extra, want] of cases)
    it(name, () => {
      expect(piTools(agent(extra))).toBe(want);
    });
});
