---
id: S26
title: A fan-out item's relative file path is resolved against its own worktree
area: engine
found: iteration 2 #2
severity: Medium
old_engine: not checked again
workflow: workflows/stress.json (items like "T1: Banana nutrition (file: fruits/banana-nutrition.md)")
repo: one commit
needs: a real model, or a mock that resolves paths the way the brief tells it
---

## What went wrong

The brief said "Write the one note your task names … in the file it names". Every Reads/Writes path in it was under `.work/runs/<run>/`, so Haiku resolved `fruits/` against the run folder. The item's branch stayed empty (see S06).

## What should happen

The step's brief states its working folder, so relative paths in an item land in the item's worktree and are committed to its branch. The platform must add no words to a brief (docs/engine.md, "No words of our own"), so this must come from how paths are passed, not from extra prose.

## How to check

- Each item's branch has a commit containing the file named in the item.
- Nothing is written under `.work/runs/<run>/fruits/`.
