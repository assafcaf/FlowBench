---
id: S33
title: The full ship workflow from request to merged change, with a local mock tracker
area: engine, app (end to end)
found: iterations 4, 5 and 6 (passing)
severity: n/a (keep it passing)
old_engine: passing
workflow: workflows/ship-v2.json (6 workflows, nested build-task copies, two gates, local merge, ledger steps)
repo: a small JS repo (math.js + tests) with `.flowbench/config.env`: `use_tracker=mock-tracker`, `ledger_location=MOCK`, `test_command=npm test`
needs: tools/mock-tracker.mjs (stdio MCP server; set MOCK_TRACKER_FILE, and FLOWBENCH_MOCK_TRACKER to its path for the plugin); never a real Jira or GitHub
---

## Steps a person takes

1. Start with "Add a `square(x)` function with tests". Fill in the repo settings in the Run dialog.
2. Answer the spec-writer's question, if it asks one.
3. Approve the spec, review `change.diff`, and approve the change.

## What should happen

- Spec → plan → tracker epic and task → build (tasks, suite, land, resolve) → summarize → approve change → merge into main → close in ledger.
- main gains the change, and all tests pass.
- The tracker file holds an epic and a task (the task's parent is the epic), both Done, with comments.
- Gates route as defined: approve-spec → Plan; approve-change → Merge into main.
- Each agent uses its defined model (Opus/Sonnet).
