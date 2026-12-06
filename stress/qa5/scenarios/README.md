# Authoring stress test: workflows to import

These were built through the editor UI, on the services stack with the mock agent, by the thread "Stress test project and workflow building" ([PR #144](https://github.com/assafcaf/FlowBench/pull/144)). Each file is a saved version's whole `flowbench.workflow/v1` document, with its Library.

| File | What it exercises |
|---|---|
| `payments-service.workflow.json` (version 5) | **Main**: Start → Spec writer → Planner → Approve (gate) → *Build each plan item* (sub-workflow, reached by a **dispatch once per item, 2 at once**) → Reviewer → Approve → Done. **Build each plan item**: Implementer → a check script with a **loop back** to Implementer (max attempts) → Done. **Bug triage**: Triager → a gate with **three decisions** routed to three different blocks, two of them Ends ("Asked for info", "Closed"), the third to Fixer → Run tests (check loop) → Done. Library: 7 agents, 1 skill, 1 rule, 2 artifact types, 1 script. "Implement item", "Test generation" and "Docs update" are empty Trigger → End stubs, left there on purpose. |
| `spec-to-tested-change.workflow.json` | The tests' seeded "ship" project: spec → approve → plan → nested Build (write tests → implement → tests-pass check loop) → summarize script → approve → Done. |
| `web-app-shared-agent.workflow.json` | A second project that took an agent from the shared Library ("From the Library"). The workflow is an empty Start → Done. What's being tested is the Library copy. |

The test `tests/ui/authoring.test.ts` builds the fan-out shape from nothing on screen. It creates a new project and Library agents planner and builder, plus an artifact type "tasks". The wiring is Start → planner → Approve → *Build one item* (a dispatch per item from `approve`, 2 at once) → Done. The test then saves a version, runs it and approves, and expects 3 copies, each named by its item.

## What to check with real agents

- The dispatch runs once per item from the gate's output, at most 2 at once, and each copy is named by its item.
- Check loops stop at max attempts, and a failed check routes back to the right block.
- Each of the three Bug triage decisions reaches its own block.
- Ends other than Done finish the run as defined.

## Notes

- The mock runs needed the planner to write one item per line in its `tasks` output. With no items, the run halts with "list has no items", which is correct behaviour.
- Version 5 was saved before PR #144. Its script blocks may still be named "Check"; after #144, new ones take the script's name.
