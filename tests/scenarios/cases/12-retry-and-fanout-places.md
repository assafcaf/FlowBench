---
id: S12
title: A Retry takes a free fan-out place at once, waits visibly when there is none, and the limit always holds
area: engine, app
found: iteration 5 #5, iteration 6 (fanout.md)
severity: Medium
old_engine: Retry pick-up fixed in PR #78; the visible "waits for a free place" from PR #80 is not yet checked
workflow: workflows/feature-lab-v5.json (fanOut 4) and workflows/feature-lab-v8.json (fanOut 2)
repo: as in S09
needs: mock implementers with set durations (~20-30 s); conflicts in chosen copies
---

## Case A: places free (fanOut 4)

Copies 1, 2 and 4 halt. Copy 3 is working. Press Retry on 1, 2 and 4, a few seconds apart.

- **Went wrong (iteration 5, R2):** copy 1's Retry started at once. Copies 2 and 4 started only after copy 1 finished (12:56:08 pressed → 12:56:30 started), although fanOut 4 allowed them.
- **Should happen:** each Retry's agent starts within ~3 s of the press, because places are free.

## Case B: no place free (fanOut 2, iteration 6 run R8)

Copy 2 halts, and copy 4 takes its place. Press Retry on copy 2 while copies 3 and 4 work.

**What happened** (correct by agent turns, but unclear on screen):
- The step row and the log said "start" at the press (13:36:13).
- The agent actually opened at 13:36:25, when copy 4 halted.
- The record therefore read as 3 at once.

**Should happen:**
- The retried copy shows "waits for a free place (2 of 2 copies working)" until it gets one.
- "start" is recorded when its agent session opens.
- It takes the next free place ahead of copies not yet started.

## How to check (time by agent turns, never by step rows)

- Per dispatch connection, merge each copy's `agent-turn` and `script-run` intervals into "busy" intervals.
- The maximum overlap across copies must be ≤ fanOut at every moment.
- Each queued Retry has an `instance-queued` (via = the dispatch connection) before its `instance-started`.
- The gap between a place becoming free and the queued instance starting is under 3 s.
