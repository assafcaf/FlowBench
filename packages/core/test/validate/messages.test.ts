import { describe, expect, it } from 'vitest';
import { validate } from '../../src/index.js';
import { load } from './helpers.js';
import { must } from '../../src/fault.js';

const only = (rel: string) => {
  const d = validate(load(rel));
  expect(d).toHaveLength(1);
  return must(d[0], 'd[0]');
};

// Templates from docs/04-architecture.md §3, filled with the fixture's names.
describe('message templates', () => {
  it.each([
    ['f1-unknown-agent', 'Step "Plan" uses agent "planer", which is not in the Library. Pick one of: "planner", or add the agent to the Library.'],
    ['c16-duplicate-connection-id', 'Two connections in "Ship a ticket" have the id "c3". Give one a new id.'],
    ['f3-skill-clashes-with-command', 'Skill "ship" and the command of Trigger "Ship" both become .claude/skills/ship/. Rename one, or set a name prefix.'],
    ['c26-two-triggers', '"Ship a ticket" has 2 Triggers; a workflow starts at one. Move each extra Trigger, with the steps only it reaches, into its own workflow.'],
    ['c25-trigger-with-input', 'Trigger "Ship" has an input. Triggers only start a flow; remove the input.'],
    ['c12-input-not-connected', 'Input "notes" of "Plan" is not connected. Connect it, or mark it optional.'],
    ['c13-artifact-type-mismatch', '"Ship" sends a ticket into "ticket" of "Plan", which takes a plan. Connect matching types.'],
    ['c27-step-never-starts', '"Tidy" can never start: nothing hands off to it. Connect it from an earlier step.'],
    ['f6-cycle-without-loop', 'Plan → Approve plan → Plan form a cycle that is not a loop. Make the connection back a loop with a number of tries.'],
    ['c2-loop-without-max-attempts', 'The loop from "Approve plan" back to "Plan" has no limit on tries. Set how many tries are allowed.'],
    ['c1-loop-from-agent-step', 'The loop from "Plan" starts at a step that cannot decide pass or fail. Start it at a Script · pass/fail "fail" or a Gate decision.'],
    ['f8-check-fail-unconnected', '"Lint plan" has no connection on "fail". Connect it to a retry loop, a Gate or an End.'],
    ['c22-gate-decision-unwired', 'Decision "reject" of "Approve plan" is not connected. Connect it (usually a loop back).'],
    ['f21-gate-bypassed', '"Plan" reaches "Build" without going through Gate "Approve plan". Route it through the gate, or remove the connection.'],
    ['c21-fanout-on-handoff', 'Connection c1 is a handoff but sets fanOut. Only dispatch connections fan out.'],
    ['f9-foreach-unknown-output', 'Dispatch to "Plan" loops over "items", which "Ship" does not output.'],
    ['f10-dispatch-too-deep', '"Split 4" would run 4 levels below the main session; Claude Code allows 3. Dispatch it from a higher step.'],
    ['c19-peers-also-connected', '"Plan" and "Review" are peers and also connected. Keep one.'],
    ['c29-workflow-contains-itself', 'Workflow "Draft" contains itself through "Again". Remove that block.'],
    ['f11-workflow-block-ports', '"Draft plan" block has input "spec", but workflow "Draft" starts with "ticket".'],
    ['c24-script-writes-unknown-port', '"Stamp" writes "log", which is not one of its outputs.'],
    ['c4-unknown-param', 'Task of "Plan" uses {{tracker}}, which is not a param. Add it under Params: scope "compile" with a value (baked into the harness), or scope "target" (set per repository; the engine gives an agent its value, and a script reads it with fb.sh config tracker).'],
    ['f13-absolute-artifact-path', 'Artifact "plan" has path "/tmp/plan.md". Use a repo-relative path such as .work/runs/{run}/plan.md.'],
    ['f14-unknown-model', 'Agent "planner" uses model "gpt-5". Pick sonnet, opus, haiku, inherit or a claude- model id.'],
    ['warnings/f4-agent-named-like-builtin', 'Agent "explore" has the name of a built-in agent; set a name prefix or rename it.'],
    ['warnings/c14-output-goes-nowhere', 'Output "notes" of "Plan" goes nowhere. Connect it or remove it.'],
    ['warnings/f5-step-reaches-no-end', 'Nothing after "Notify" leads to an End; the run would stop there.'],
    ['f27-command-without-bash', 'Its system prompt tells agent "planner" to run `npm test`, but it has no Bash tool, so it cannot. Give agent "planner" the Bash tool, or say it without a command (the engine runs the workflow\'s scripts and checks itself).'],
    ['f26-plumbing-in-agent-text', 'The system prompt of agent "planner" names the platform\'s own run kit (fb.sh), which is not the workflow\'s to call. Say what the agent must do or never do, and leave how it is proven to the platform: put a check script in the rule\'s check field (the engine runs it after the turn), name a repository setting as {{name}}, and a run file by its path.'],
    ['warnings/f15-unknown-tool', 'Agent "planner" lists tool "Grepp", which Claude Code does not have.'],
    ['warnings/f16-schedule-trigger', 'Trigger "Nightly" runs on a schedule; this version makes it started by people instead, as the slash command /start.'],
    ['warnings/f18-dispatched-output-without-item', '"Plan" runs once per item of "ticket" (dispatch c1), but every instance writes its output "plan" to .work/runs/{run}/plan.md, so they overwrite each other. Give artifact "plan" a path with {item}, such as .work/runs/{run}/plan-{item}.md.'],
    ['warnings/f17-message-to-finished-step', '"Plan" may not be running when "Notes" messages it; the note waits in the channel.'],
  ])('%s', (name, message) => {
    expect(only(`invalid/${name}.json`).message).toBe(message);
  });

  it('S0 names the path', () => {
    expect(only('invalid/s0-wrong-format.json').message).toMatch(/^The file is not a FlowBench workflow: format .*\.$/);
  });

  it('targets point at the block, port or connection', () => {
    expect(only('invalid/c22-gate-decision-unwired.json').at).toMatchObject({ workflow: 'ship', step: 'approve', port: 'reject' });
    expect(only('invalid/c2-loop-without-max-attempts.json').at).toMatchObject({ workflow: 'ship', connection: 'c4', pointer: '/workflows/0/connections/3' });
    expect(only('invalid/f21-gate-bypassed.json')).toMatchObject({ at: { workflow: 'ship', connection: 'c5', pointer: '/workflows/0/connections/4' }, fix: { action: 'remove' } });
    expect(only('invalid/f1-unknown-agent.json')).toMatchObject({ at: { step: 'plan', pointer: '/workflows/0/steps/1/agent' }, fix: { action: 'pick-agent' } });
  });
});
