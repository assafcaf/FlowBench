---
id: S19
title: Per-agent tokens add up to the run's total, across loops, Retries and stops
area: reporting
found: iteration 3 #3, iteration 4 (Low), iteration 5 #7
severity: Medium
old_engine: fixed in PR #78 (iteration 6: lanes equal run totals exactly in 4 runs with Retries and loops)
workflow: workflows/copies.json (gate loop + Stop), workflows/feature-lab-v5.json (Retries)
repo: any
needs: a mock executor that reports usage per turn
---

## What went wrong

After any redo, the lanes showed only the last attempt. Lanes covered 22-67% of the run total (iteration 5). Iteration 4 run #6 showed a run total of 2.33M against lanes of 0.78M.

## What should happen

- Run total = the sum of every agent turn's usage, across every attempt, copy and session (including a stopped one).
- The UI either shows each attempt or labels the lane figure "all tries".
- Lane tokens match the agent's own session transcript exactly. This held in iteration 3.

## How to check

- The sum of usage over all agent turns equals the run's own reported total, for input, output, cache read and cache write separately.
