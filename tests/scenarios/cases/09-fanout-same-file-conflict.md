---
id: S09
title: Parallel copies that edit the same file - conflicts halt clearly, and Retry redoes the copy on the current run branch
area: engine
found: iteration 4 H1 and H2, iteration 5 (R2), iteration 6 (R8)
severity: High when found; the owner ruled that the conflicts themselves come from the workflow's design
old_engine: passing since PR #77 (clear halt, no automatic redo, Retry from the current run branch)
workflow: workflows/feature-lab-v5.json (fanOut 4) and workflows/feature-lab-v8.json (fanOut 2)
repo: math.js with add(); test/math.test.js; npm test
needs: a mock planner that writes 4-5 tasks that all append a function to math.js; mock implementers that do so
---

## Steps a person takes

1. Start with "Add subtract, multiply, divide and power to math.js, each with a test".
2. When copies halt with a conflict, press Retry on each. Do it one at a time; in another run, press them all at once.
3. Approve "Ship it?".

## What went wrong (before the fixes)

- **H1:** 3 of 4 copies halted on a merge conflict. The engine did what the workflow defined, so this part is by design.
- **H2:** Retry re-ran the implementer in its old worktree and branch. The agent saw its work already done, and the same merge failed again.

## What should happen

- The first copy to finish integrates.
- Each later copy that conflicts halts with a message that names the files and both choices: Retry on the run branch as it is now, or merge the branch yourself.
- The integrate attempt is never reported as a success (see S23).
- Nothing redoes the work automatically: nothing runs until a person answers.
- Retry starts a new attempt from the current run branch, in a new worktree and branch (`-2`, `-3`). It integrates once it no longer conflicts.
- The run ends with every task's change on the run branch and all tests passing.

## How to check

- For each `conflict`: an `instance-ended` with outcome halted, plus a `decision-requested` of type halt (options retry and abandon) that names the files.
- After `retry`: a new attempt whose base is the run branch head at the time Retry was pressed (check with git).
