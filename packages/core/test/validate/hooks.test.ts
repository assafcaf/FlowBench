/** T10 (QA P15-5): an agent with hooks runs only on a harness proven to run them in an engine run. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import { compile, validate } from '../../src/index.js';
import { COMPILER_VERSION, KIT_STUB } from '../kit-stub.js';
import { must } from '../../src/fault.js';

const SRC = fileURLToPath(new URL('../../../../fixtures/pad-like/workflow.targets.json', import.meta.url));
/** The PAD-like harness: its agent "owner" has a PreToolUse hook (no-main-branch). */
const file = (): WorkflowFile => JSON.parse(readFileSync(SRC, 'utf8')) as WorkflowFile;
const at = '2026-12-07T10:00:00.000Z';
const ready = (harness: string, hooks?: 'enforced' | 'none') => ({ harness, command: 'x', found: true, started: true, ...(hooks ? { hooks } : {}), authMethods: [], signIn: 'signed-in' as const, signInBy: 'agent' as const, from: 'environment' as const, checkedAt: at });
const on = (hs: Array<ReturnType<typeof ready>>) => ({ machine: { readiness: { harnesses: hs, secrets: [], programs: [], servers: [], checkedAt: at } } });

describe('T10: hooks run where the harness runs them', () => {
  it('refuses an agent with hooks on Codex, naming the hook and what to do', () => {
    const t10 = validate(file(), { targets: ['codex'] }).filter((d) => d.rule === 'T10');
    expect(t10.length).toBeGreaterThan(0);
    for (const d of t10) {
      expect(d.level).toBe('error');
      expect(d.message).toMatch(/runs agent "owner" on Codex, which does not run hooks in an engine run, so its PreToolUse hook "no-main-branch" would never run/);
      expect(d.message).toMatch(/Move this rule to a permission, or run "owner" on a harness that enforces hooks\.$/);
    }
    expect(compile(file(), { kit: KIT_STUB, compilerVersion: COMPILER_VERSION, targets: ['codex'] }).ok).toBe(false);
  });

  it('accepts it on Claude Code and Pi, and Codex agents without hooks', () => {
    expect(validate(file(), { targets: ['claude'] }).filter((d) => d.rule === 'T10')).toEqual([]);
    expect(validate(file(), { targets: ['pi'] }).filter((d) => d.rule === 'T10')).toEqual([]);
    const f = file();
    for (const a of f.library.agents) delete a.hooks;
    expect(validate(f, { targets: ['codex'] }).filter((d) => d.rule === 'T10')).toEqual([]);
  });

  it('is about hooks only: a Codex agent keeps its permissions (.codex/rules)', () => {
    const f = file();
    const owner = must(f.library.agents.find((a) => a.name === 'owner'), 'owner');
    delete owner.hooks;
    owner.permissions = { deny: ['Bash(git push *)'] };
    expect(validate(f, { targets: ['codex'] }).filter((d) => d.level === 'error')).toEqual([]);
  });

  it('is a capability, not a name: the machine checked against says what its harness does', () => {
    expect(validate(file(), { targets: ['codex'], ...on([ready('codex', 'enforced')]) }).filter((d) => d.rule === 'T10')).toEqual([]);
    expect(validate(file(), { targets: ['pi'], ...on([ready('pi', 'none')]) }).filter((d) => d.rule === 'T10').length).toBeGreaterThan(0);
    // a machine that does not say keeps what FlowBench proved
    expect(validate(file(), { targets: ['codex'], ...on([ready('codex')]) }).filter((d) => d.rule === 'T10').length).toBeGreaterThan(0);
  });
});
