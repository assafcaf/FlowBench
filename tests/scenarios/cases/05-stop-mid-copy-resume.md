---
id: S05
title: Stop during copies, then Resume: finished work is kept, interrupted work redone, nothing reads as still running
area: engine, app
found: iteration 1 (held), iteration 2 #5 (stale lanes), iteration 6 #8 (step stays "start")
severity: Medium
old_engine: mostly passing; the stopped step row still read "start" in iteration 6
workflow: workflows/copies.json
repo: one commit
needs: mock writer that takes ~10 s; Stop while copy 3 writes and copy 2's check runs
---

## Steps a person takes
1. Start; Reject the first gate with a comment (loop to the lister).
2. While copy 3's writer works and copy 2's check runs, press Stop.
3. Press Resume. Approve at the end.

## What went wrong
- Iteration 1: after Stop, lanes showed "Passed" results left over from the previous attempt.
- Iteration 6: after Stop, the interrupted step still read `start` while the run was `stopped`.

## What should happen
- After Stop: no agent turn or script still running (allow a short grace); every interrupted instance ends `stopped`; no lane or step reads running/start.
- After Resume: copy 1 (finished) is not run again; copy 2 re-runs only its check if its writer finished; copy 3 runs its writer again from its brief.
- Lanes show only this attempt's results (or label earlier attempts clearly).

## How to check
- No `agent-turn`/`script-run` interval extends past `run-stopped` + grace.
- Instances that ended `done` before the stop have no new attempt after `run-resumed`.
