---
name: way-of-working
description: "A suggested way of working through ship 0.1.0: its steps in order, who does each, and where the work goes next."
disable-model-invocation: true
---
# A suggested way of working: ship 0.1.0

This is a suggestion, written from the workflow this harness was compiled from. Follow it yourself, or ask an agent to. When FlowBench runs the workflow, its engine walks these same steps one at a time, each agent step in its own session.

## How it starts

- `/ship <request or path to a ticket file>` starts "Spec to tested change".

## Spec to tested change

1. **Write spec**: agent `spec-writer`. Write the spec for the request. Confirm each behaviour's example with the requester before you finish.
   - Done when every behaviour has an example the requester confirmed. Approve spec judges it.
   - Next: Approve spec.
2. **Approve spec**: a person decides. Build this spec?
   - On "approve": Plan.
   - On "reject": back to Write spec, at most 3 tries.
3. **Plan**: agent `planner`. Write the plan for the approved spec, then the task list. Use the write-plan skill.
   - Done when every behaviour of the spec maps to at least one task. Approve change judges it.
   - Next: Build.
4. **Build**: the workflow "Build".
   - Next: Summarize change, Approve change, Done.
5. **Summarize change**: script `diff-stat`.
   - Next: Approve change, Done.
6. **Approve change**: a person decides. Ship this change?
   - On "approve": Done.
   - On "reject": back to Build, at most 2 tries.
7. **Done**: the end.

## Build

1. **Write tests**: agent `test-designer`. Write failing tests for every behaviour in the plan and list them in the test suite. If the owners need to know something the tests do not say (how to run them, a fixture they share), leave them a note.
   - Done when each task has at least one test that fails before the change. Tests pass? judges it.
   - Next: Implement, Build done.
2. **Implement**: agent `owner`. Implement the one task you were given. Run the tests (`test_command`) before you report.
   - Done when the task's tests pass. Tests pass? judges it.
   - It works toward that in its own order, within 60 turns.
   - Next: Tests pass?
3. **Tests pass?**: check `run-tests` (pass or fail).
   - On pass: Build done.
   - On fail: back to Implement, at most 3 tries.
4. **Build done**: the end.
