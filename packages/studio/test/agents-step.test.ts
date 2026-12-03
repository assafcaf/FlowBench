import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentOf, agentOverride, launcher, tomlString } from '../src/agents.js';
import { stepStart } from '../src/runs/agent-turn.js';
import { pinDefinition } from '../src/runs/protocol.js';
import type { RunRecord } from '../src/runs/types.js';

const win = process.platform === 'win32';

function run(role?: string): { x: RunRecord; cwd: string } {
  const folder = mkdtempSync(join(tmpdir(), 'fb-step-'));
  const cwd = join(folder, 'co');
  mkdirSync(join(cwd, '.flowbench', 'agents'), { recursive: true });
  if (role !== undefined) writeFileSync(join(cwd, '.flowbench', 'agents', 'planner.md'), role);
  const x = { folder, runId: 'r1' } as unknown as RunRecord;
  pinDefinition(folder, 'r1', { harness: { name: 'h', namespace: '' }, library: { agents: [{ name: 'planner', description: '', system: '', tools: ['Read', 'Grep'], workspace: 'readonly' }] } });
  return { x, cwd };
}

describe("an agent step on each harness: its definition is the harness's own system prompt", () => {
  it('Claude Code runs it as its own agent file, nothing read from the exec layer', () => {
    const { x, cwd } = run();
    expect(stepStart(agentOf('claude')!, x, 'planner', cwd, false)).toEqual({ meta: { claudeCode: { options: { settingSources: ['project'], agent: 'planner' } } } });
  });

  it('Codex and Pi need the exec layer the workflow targets them with, and say so plainly when it is missing', () => {
    const { x, cwd } = run();
    for (const id of ['codex', 'pi']) expect(stepStart(agentOf(id)!, x, 'planner', cwd, false)).toMatch(/This repo has no (Codex|Pi) harness for agent planner\. Add (Codex|Pi) to the workflow's harnesses/);
  });

  it('a step that needs an outside tool cannot run on Pi, which takes no MCP servers', () => {
    const { x, cwd } = run('You plan.');
    expect(stepStart(agentOf('pi')!, x, 'planner', cwd, true)).toMatch(/Pi takes no MCP servers/);
  });

  it('an agent that cannot run steps says so', () => {
    const { x, cwd } = run('You plan.');
    expect(stepStart(agentOf('gemini')!, x, 'planner', cwd, false)).toBe('Gemini CLI cannot run workflow steps yet.');
  });

  it('a role reaches Codex as one TOML string, whatever it holds', () => {
    const role = 'Say "hi"\\ there\nand go.\n';
    expect(tomlString(role)).toBe('"Say \\"hi\\"\\\\ there\\nand go.\\n"');
  });

  it("Pi's launcher puts the agent's flags before pi-acp's own and quotes each one", () => {
    const f = launcher('/opt/pi', ['-a', '--append-system-prompt', "/r/it's.md", '--tools', 'read,grep']);
    const body = readFileSync(f, 'utf8');
    if (win) expect(body).toBe('@echo off\r\n"/opt/pi" "-a" "--append-system-prompt" "/r/it\'s.md" "--tools" "read,grep" %*\r\n');
    else expect(body).toBe(`#!/bin/sh\nexec '/opt/pi' '-a' '--append-system-prompt' '/r/it'\\''s.md' '--tools' 'read,grep' "$@"\n`);
    // the same launcher for the same agent: one file
    expect(launcher('/opt/pi', ['-a', '--append-system-prompt', "/r/it's.md", '--tools', 'read,grep'])).toBe(f);
  });
});

describe('FLOWBENCH_AGENT_ACP', () => {
  it('names another ACP agent for Claude\'s slot, as {command, args}', () => {
    expect(agentOverride(undefined)).toBeNull();
    expect(agentOverride('')).toBeNull();
    expect(agentOverride('{"command":"/usr/bin/node","args":["mock.mjs"]}')).toEqual({ command: '/usr/bin/node', args: ['mock.mjs'] });
    expect(agentOverride('{"command":"agent"}')).toEqual({ command: 'agent', args: [] });
  });

  it('refuses anything else loudly, never ignoring it', () => {
    expect(() => agentOverride('node mock.mjs')).toThrow(/not JSON/);
    expect(() => agentOverride('{"args":[]}')).toThrow(/must be/);
    expect(() => agentOverride('{"command":"x","args":[1]}')).toThrow(/must be/);
    expect(() => agentOverride('[]')).toThrow(/must be/);
  });
});
