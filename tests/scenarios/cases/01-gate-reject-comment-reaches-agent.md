---
id: S01
title: A gate reject comment reaches the looped-back agent word for word
area: engine
found: iteration 1 (corrected), iterations 2-6 (held)
severity: High when found, then withdrawn
old_engine: passing
workflow: workflows/mini.json
repo: one commit, no tracker
needs: mock agent that records its first prompt; one person decision
---

## Workflow
`mini`: Start → writer (agent) → gate "ok" (approve → Done; reject → loop c4 back to writer, maxAttempts 2).

## Steps a person takes
1. Start with input "Write a one-line note about red".
2. At the gate, Reject with the comment `One more time: use "black", white and grey.` (quotes included).
3. At the gate again, Approve.

## What went wrong
Nothing in the end. In iteration 1 the comment seemed to be dropped, but it had reached the new session as the last line of its first prompt; the model chose to ignore it.

## What should happen
- The loop is taken once (`c4`, attempt 2 of the writer).
- Writer attempt 2's first prompt contains the comment byte for byte, quotes included.
- The gate's second request offers exactly `approve`, `reject`, and states it is try 2 of 2.
- The run ends `success` at `done`.

## How to check
- Observations: one `loop-taken` (c4, attempt 2, carries = the comment); `decision-answered` twice; writer instances #1 and #2.
- Mock agent: assert that the brief it received for attempt 2 contains the exact comment.
