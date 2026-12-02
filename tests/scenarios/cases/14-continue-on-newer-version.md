---
id: S14
title: Continue on a newer version carries over only what it says, and marks what it carried
area: engine, reporting
found: iteration 4 M8, iteration 5 #6 (details in stress/iter-5/issue6.md)
severity: Medium
old_engine: open
workflow: workflows/feature-lab-v5.json (run) then workflows/feature-lab-v6.json (Continue)
repo: as in S09
needs: a run that has 2 copies done and 2 halted; a newer version saved
---

## Steps a person takes

1. Run v5 until copies 2 and 4 are integrated and 1 and 3 are halted. Alternatively, abandon partway (iteration 4: 5 copies, 3 conflicted).
2. Save v6, then choose "Continue on v6". The dialog lists what is kept: Planner and copies 2 and 4.
3. Let it finish; answer the reviewer; approve.

## What went wrong

- **Iteration 4:** the continued run (3 copies) listed `copies/4/…` and `copies/5/…` of its predecessor among its files.
- **Iteration 5:**
  - The engine copied the old copies' reports byte for byte.
  - The gather step folded them into the new `diff-1.md`.
  - Those reports described diffs against the old run's base, and said "Not committed".
  - The reviewer saw the mismatch with git and asked 2 questions.
  - The only link to the old run was the commit message `Continue <old run> on v6`.

## What should happen

- Exactly the steps and copies the dialog names are carried over. No other copy folders come along.
- Each carried artifact is marked as carried, from which run and at which commit, wherever it is shown or gathered.
- Agents that read gathered files can tell carried parts from new ones.

## How to check

- The continued run's artifact list contains only its own copies plus the ones the dialog named.
- Each carried file has a carried marker, in its record or as a header in the gathered file.
