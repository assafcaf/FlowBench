---
id: S20
title: A working agent shows its token use live, from its first turn
area: reporting (owner request)
found: iteration 4 M5, iteration 5 #7, iteration 6 Medium 1
severity: Medium
old_engine: open (live context is shown; tokens appear only when a turn ends)
workflow: any with an agent turn longer than 20 s (for example workflows/feature-lab-v8.json implementer)
repo: any
needs: a mock agent that reports usage every few seconds during a long turn
---

## What went wrong

- **Iteration 4:** while an agent worked, its tool count updated live (0→1→2→3→4), but tokens stayed null until the session ended. They then jumped to 204,755.
- **Iteration 6:** of 323 samples of running agents, 279 had live context ("… of 1M in context"). Only 84 had tokens, and all of those were totals from an earlier try. A first try showed no tokens until it ended.

## What should happen

- Within a few seconds of each model response, the lane's tokens and the run header grow.
- At the end, the live figure equals the final figure.

## How to check

- Poll every 2 s during the turn.
- The token figure must be non-decreasing, must be non-zero before the turn ends, and its last value must equal the turn's final usage.
