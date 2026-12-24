/**
 * ADR-0069: what one try of an agent step may spend (`limits.maxTokens`). The plan carries the limit
 * that applies (the step's, else its agent's), and nothing when none is set; F37 keeps it in range.
 * A loop's budget (`maxTokens` on the loop) rides on the plan's loop and lets it allow up to 100 tries.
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

describe('a loop\'s token budget', () => {
  const loopOf = (f: WorkflowFile) => must(f.workflows[0]?.connections.find((c) => c.kind === 'loop'), 'the loop');
  const planLoop = (f: WorkflowFile) => {
    const r = runPlan(f);
    if (!r.ok) throw new Error(JSON.stringify(r.diagnostics));
    const routes = Object.values(r.plan.workflows[f.root]?.steps ?? {}).flatMap((s) => (s.kind === 'gate' ? Object.values(s.routes) : s.kind === 'check' || s.kind === 'script' ? [s.pass, s.fail] : []));
    return must(routes.flatMap((x) => ('loop' in x ? [x.loop] : []))[0], 'the plan loop');
  };

  it('is carried on the plan\'s loop, and a loop with none adds nothing', () => {
    const f = withLoop(mini());
    expect('maxTokens' in planLoop(f)).toBe(false);
    loopOf(f).maxTokens = 2_000_000;
    expect(planLoop(f)).toMatchObject({ max: 3, maxTokens: 2_000_000 });
  });

  it('C2: a loop may allow up to 100 tries with a budget, and 20 without', () => {
    const f = withLoop(mini());
    const loop = loopOf(f);
    loop.maxAttempts = 60;
    expect(validate(f).filter((d) => d.rule === 'C2').map((d) => d.message)).toEqual([expect.stringMatching(/allows 60 tries\. Set a whole number from 1 to 20, or up to 100 with a token budget\.$/)]);
    loop.maxTokens = 2_000_000;
    expect(validate(f).filter((d) => d.rule === 'C2')).toEqual([]);
    loop.maxAttempts = 101;
    expect(validate(f).filter((d) => d.rule === 'C2').map((d) => d.message)).toEqual([expect.stringMatching(/Set a whole number from 1 to 100 \(it has a token budget\)\.$/)]);
  });

  it('F37: a budget outside 1,000 to 100,000,000 tokens is refused, and C21: only a loop takes one', () => {
    const f = withLoop(mini());
    loopOf(f).maxTokens = 999;
    expect(validate(f).filter((d) => d.rule === 'F37').map((d) => d.message)).toEqual([expect.stringMatching(/may spend 999 tokens\. Set a budget between 1,000 and 100,000,000 tokens, or none\.$/)]);
    const other = must(f.workflows[0]?.connections.find((c) => c.kind === 'handoff'), 'a handoff');
    other.maxTokens = 5_000;
    expect(validate(f).filter((d) => d.rule === 'C21').map((d) => d.message)).toEqual([expect.stringMatching(/sets maxTokens\. Only loop connections count tries\.$/)]);
  });
});
