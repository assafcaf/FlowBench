---
id: S22
title: Each step lists the files it really wrote, with every path template expanded
area: reporting, app
found: iteration 1 #8 and #11, iteration 2 #11, iteration 4 M2
severity: Medium
old_engine: duplicates fixed; the passed check's phantom report fixed in PR #74; the copy-level points of iteration 4 M2 were not checked again
workflow: workflows/feature-lab-v5.json (copies, check with test-report-{item}-{attempt}.md), workflows/stress.json (check whose report is written only on failure)
repo: as in S09
needs: a check that fails once and then passes; copies
---

## What went wrong

- Gates listed their file twice ("writes note.md, note.md").
- A passed check listed `reports/check-notes-1.md`, which is written only on failure. The MCP summary repeated it.
- Inside copies:
  - The step rows had `outputs` but no `made`, so the panel said "diff-1.md missing" while the file existed.
  - The copy's Start listed the run-level `tasks.md` instead of `copies/N/tasks.md`.
  - The check's outputs kept `{attempt}` unexpanded.
  - The parent's joined `diff-1.md` showed `made: []` while it ran.

## What should happen

- Each step lists each output once, with all of `{run}`, `{step}`, `{item}` and `{attempt}` expanded.
- "Made" means the file exists and was written by this instance.
- Files that are written only on failure are not listed for a pass.
- Copy rows point at their own copy's files.

## How to check

- Every artifact path reported for an instance has no `{`.
- Every path reported as made exists on disk at the end (`RunFacts.existing`).
