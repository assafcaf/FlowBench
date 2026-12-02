---
id: S23
title: A failed integrate is never shown as merged
area: reporting, app
found: iteration 4 M3
severity: Medium
old_engine: not checked again
workflow: workflows/feature-lab-v5.json
repo: as in S09
needs: one conflicting copy
---

## What went wrong

The run log showed "✓ Merged flowbench/…-implement-task.1.implement-1", immediately followed by "⊗ Stopped at implement-task.1.implement: … conflicts with the run branch". The integrate attempt was rendered as a success.

## What should happen

Each integrate shows exactly one outcome: merged, conflict (with the files), or nothing to merge (empty branch).
