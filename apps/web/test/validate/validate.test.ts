/** Problems: one row per cause, screen words instead of file words, and "to do" for a project that
 *  does nothing yet (not "ready"). */
import { validate } from '@flowbench/core';
import type { WorkflowFile } from '@flowbench/schema';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { blockersOf, checkedLine, errorsOf, groupByCause, todosOf, withoutTodos } from '../../src/validate/diagnostics';
import { ruleWords, screenWords } from '../../src/validate/words';

const root = join(__dirname, '..', '..', '..', '..');
const fixture = () => JSON.parse(readFileSync(join(root, 'fixtures', 'pad-like', 'workflow.json'), 'utf8')) as WorkflowFile;

describe('problems', () => {
  it('deleting one block gives one "can never start" row, the later blocks folded under it', () => {
    const doc = fixture();
    const w = doc.workflows.find((x) => x.id === doc.root)!;
    w.steps = w.steps.filter((s) => s.id !== 'spec');
    w.connections = w.connections.filter((c) => c.from.step !== 'spec' && c.to.step !== 'spec');
    const ds = validate(doc);
    const c27 = ds.filter((d) => d.rule === 'C27');
    expect(c27.length).toBeGreaterThan(2);
    const groups = groupByCause(ds);
    const g = groups.filter((x) => x.d.rule === 'C27');
    expect(g).toHaveLength(1);
    expect(g[0]!.d).toBe(c27[0]);
    expect(g[0]!.follows).toHaveLength(c27.length - 1);
    expect(groups.length).toBe(ds.length - c27.length + 1);
  });

  it('speaks the screen words, never the file format', () => {
    expect(screenWords('Add it under Params: scope "compile" with a value, or scope "target".')).toBe('Add it under Params: "Baked in" with a value, or "Per repo".');
    expect(screenWords('Rename one, or set a namespace.')).toBe('Rename one, or set a name prefix.');
    expect(screenWords('Connection c1 is a handoff but sets fanOut.')).toBe('This connection is a handoff but sets fanOut.');
    const t2 = 'Agent "planner" has no model on Codex: "sonnet" is not in the codex target\'s model map, so Codex\'s default model runs it. Add "sonnet" to that target\'s models, or set the agent\'s models.codex.';
    expect(screenWords(t2)).toContain("Codex's model map on the Project page");
    expect(screenWords(t2)).not.toMatch(/models\.codex|codex target/);
    expect(ruleWords('doneWhen.judgedBy is a check or gate downstream of the step')).not.toContain('doneWhen');
  });

  it('a workflow with only a Trigger and an End is an error (F31); an unused agent with no role prompt is a "to do"', () => {
    const doc = fixture();
    expect(todosOf(doc)).toEqual([]);
    for (const w of doc.workflows) w.steps = w.steps.filter((s) => s.kind === 'trigger' || s.kind === 'end');
    doc.library.agents[0]!.system = '';
    expect(validate(doc).filter((x) => x.rule === 'F31')).toHaveLength(doc.workflows.length);
    const t = todosOf(doc);
    expect(t.some((x) => /No step yet/.test(x.text))).toBe(false);
    expect(t.some((x) => x.agent === doc.library.agents[0]!.name)).toBe(true);
  });

  it('a fresh draft greets with to-dos, not errors: F31 and F32 count for Compile only (tech lead on (p))', () => {
    const doc = fixture();
    const root = doc.workflows.find((x) => x.id === doc.root);
    const nested = doc.workflows.find((x) => x.id !== doc.root);
    if (!root || !nested) throw new Error('the fixture has a root and a nested workflow');
    nested.steps = nested.steps.filter((s) => s.kind === 'trigger' || s.kind === 'end');
    nested.connections = [];
    const agentStep = root.steps.find((s) => s.kind === 'agent');
    if (agentStep?.kind !== 'agent') throw new Error('the fixture has an agent step');
    agentStep.task = '';
    const ds = validate(doc);
    const todoRules = ds.filter((d) => d.rule === 'F31' || d.rule === 'F32').map((d) => d.rule).sort();
    expect(todoRules).toEqual(['F31', 'F32']);
    // The editor's count and list leave them out; Compile, export and Run still refuse.
    expect(errorsOf(ds).some((d) => d.rule === 'F31' || d.rule === 'F32')).toBe(false);
    expect(withoutTodos(ds).some((d) => d.rule === 'F31' || d.rule === 'F32')).toBe(false);
    expect(blockersOf(ds).filter((d) => d.rule === 'F31' || d.rule === 'F32')).toHaveLength(2);
    // The to-do list says what to do and where.
    const t = todosOf(doc);
    expect(t).toContainEqual({ text: `Add a first step to "${nested.name}".`, workflow: nested.id });
    expect(t).toContainEqual({ text: `Write what "${agentStep.name}" does.`, workflow: root.id, step: agentStep.id });
  });

  it('withoutTodos hands back the same list when it holds no to-do', () => {
    const ds = validate(fixture());
    expect(withoutTodos(ds)).toBe(ds);
  });

  it('says what it checked', () => {
    expect(checkedLine(fixture())).toMatch(/^\d+ blocks and \d+ connections in 2 workflows$/);
  });
});
