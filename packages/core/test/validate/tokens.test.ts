/**
 * ADR-0069: what one try of an agent step may spend (`limits.maxTokens`). The plan carries the limit
 * that applies (the step's, else its agent's), and nothing when none is set; F37 keeps it in range.
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowFile } from '@flowbench/schema';
import { runPlan, validate } from '../../src/index.js';
import { mini } from './helpers.js';
import { must } from '../../src/fault.js';

const plan = (f: WorkflowFile) => must(f.workflows[0]?.steps.find((s) => s.id === 'plan'), 'plan');
const planStep = (f: WorkflowFile) => {
  const r = runPlan(f);
  if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
  return must(r.plan.workflows[f.root]?.steps['plan'], 'plan step');
};
const withLoop = (f: WorkflowFile): WorkflowFile => {
  const loop = must(f.workflows[0]?.connections.find((c) => c.kind === 'loop'), 'the loop');
  loop.maxAttempts = 3;
  return f;
};

describe('a step\'s token limit in the plan', () => {
  it('is the step\'s own, else its agent\'s, and a step that sets none adds nothing to the plan', () => {
    const none = withLoop(mini());
    expect('maxTokens' in planStep(none)).toBe(false);
    const byAgent = withLoop(mini());
    const step = plan(byAgent);
    if (step.kind !== 'agent') throw new Error('plan is not an agent step');
    must(byAgent.library.agents.find((a) => a.name === step.agent), 'agent').limits = { maxTokens: 200_000 };
    expect(planStep(byAgent)).toMatchObject({ kind: 'agent', maxTokens: 200_000 });
    step.limits = { maxTokens: 50_000 };
    expect(planStep(byAgent)).toMatchObject({ kind: 'agent', maxTokens: 50_000 });
  });

  it('F37: a limit outside 1,000 to 100,000,000 tokens is refused, on the step and on the agent', () => {
    const f = withLoop(mini());
    const step = plan(f);
    if (step.kind !== 'agent') throw new Error('plan is not an agent step');
    step.limits = { maxTokens: 500 };
    must(f.library.agents.find((a) => a.name === step.agent), 'agent').limits = { maxTokens: 200_000_000 };
    const found = validate(f).filter((d) => d.rule === 'F37').map((d) => d.message);
    expect(found).toEqual([
      expect.stringMatching(/may spend 200,000,000 tokens a try\. Set a limit between 1,000 and 100,000,000 tokens, or none\.$/),
      expect.stringMatching(/may spend 500 tokens a try\. Set a limit between 1,000 and 100,000,000 tokens, or none\.$/),
    ]);
    step.limits = { maxTokens: 1_000 };
    must(f.library.agents.find((a) => a.name === step.agent), 'agent').limits = { maxTokens: 100_000_000 };
    expect(validate(f).filter((d) => d.rule === 'F37')).toEqual([]);
  });
});
