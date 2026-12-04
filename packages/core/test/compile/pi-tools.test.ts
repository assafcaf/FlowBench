/** piTools: an agent's Claude Code tools as Pi's `--tools` list. */
import { describe, expect, it } from 'vitest';
import type { AgentDef } from '@flowbench/schema';
import { piToolList, piTools } from '../../src/index.js';

const agent = (extra: Partial<AgentDef>): AgentDef => ({ name: 'a', description: 'An agent.', system: 'You work.', ...extra });

describe('piTools', () => {
  const cases: Array<[string, Partial<AgentDef>, string]> = [
    ['no tools: Pi\'s default set', {}, ''],
    ['no tools, read-only: the read-only set', { workspace: 'readonly' }, 'read,bash,grep,find,ls'],
    ['tools mapped once each, nothing added for the platform (ADR-0042)', { tools: ['Read', 'Edit', 'Read', 'Glob'] }, 'read,edit,find'],
    ['a tool Pi has no name for is left out', { tools: ['WebFetch', 'Grep'] }, 'grep'],
    ['read-only drops edit and write', { tools: ['Read', 'Edit', 'Write', 'LS'], workspace: 'readonly' }, 'read,ls'],
    ['bash named by the agent is kept once', { tools: ['Bash', 'Write'], workspace: 'worktree' }, 'bash,write'],
    ['disallowed tools are left out', { tools: ['Read', 'Bash', 'Write'], disallowedTools: ['Bash'] }, 'read,write'],
    ['no tools, some disallowed: every mapped tool but those', { disallowedTools: ['Write', 'Edit'] }, 'read,bash,grep,find,ls'],
  ];
  for (const [name, extra, want] of cases)
    it(name, () => {
      expect(piTools(agent(extra))).toBe(want);
    });
  it('a list that maps to nothing is empty, not Pi\'s default set', () => {
    expect(piToolList(agent({ tools: ['WebFetch'] }))).toEqual([]);
    expect(piToolList(agent({}))).toBeUndefined();
  });
});
