---
id: S06
title: A check fails because of one fan-out item; the item that already succeeded is not forced to ask a person
area: engine
found: iteration 2 #1
severity: Medium
old_engine: partly fixed (PR #74 accepts an unchanged output on a re-run; the fan-out case was not checked again)
workflow: workflows/stress.json
repo: one commit
needs: a mock writer 1 that writes its file in the wrong folder, so its branch has no commit; a mock writer 2 that succeeds
---

## Workflow

`stress`: Start → asker → planner → dispatch (forEach tasks, fanOut 2) to writer → check-notes (fail loops back to writer over c7, max 2) → reviewer → gate.

## Steps a person takes

1. Start the run, and answer the asker's question ("Banana").
2. Let the run go. Approve at the end.

## What went wrong

- Writer 1 wrote outside its worktree, so its branch was empty. The engine still logged it done and "integrated" it: a merge that changed nothing.
- The check failed, and the loop re-ran both items. Writer 2's work was already integrated, and it rightly changed nothing. But the engine turned "ended without writing 2.diff" into a question for a person.
- The run asked that question 61 times, with no cap, which took 7 minutes.

## What should happen

- An item that ends with an empty branch shows as such. It is not "integrated" silently.
- On the loop, the engine does exactly what the definition says: both items re-run, since c7 targets the dispatched step.
- An item whose output is unchanged and already integrated finishes without asking a person.
- Repeated questions are capped (see S07).

## How to check

- There is no `decision-requested` of type question for writer 2 on attempt 2.
- `integrated` is emitted only for branches that have commits. An empty branch gets a distinct outcome.
