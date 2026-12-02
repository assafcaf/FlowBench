---
id: S02
title: Retry on an exhausted gate loop goes where its card says, with the comment and the budget it states
area: engine, app
found: iteration 1 #1, iteration 2 #5, iteration 3 (Retry card)
severity: High (iteration 1), then Low
old_engine: partly fixed (label and comment fixed in PR #73; budget wording still off)
workflow: workflows/copies.json
repo: one commit, no tracker
needs: mock lister and writer; a check that passes
---

## Workflow
`copies`: Start → lister → dispatch (forEach topics, fanOut 2) of nested `one` (writer → check, fail loops to writer max 3) → gate "ok" (approve → Done; reject → loop c5 to lister, maxAttempts 2).

## Steps a person takes
1. Start ("Three colours").
2. Reject the gate with a comment, twice. The second reject exhausts c5 and the run halts.
3. Read the halt card, then press Retry.
4. Approve the next gate.

## What went wrong
- Iteration 1: the halt card said "Runs Approve notes again", but Retry re-ran from List topics.
- Iterations 2-3: the card said "for one more try" / "2 more tries", but the next gate said "try 2 of 2"; the re-run counted as one of the tries.

## What should happen
- The halt card names the step Retry goes back to (the loop target, List topics) and how many tries the loop will have; that number matches the following gate cards exactly.
- The last reject comment reaches the new lister session.
- The halt is a `decision-requested` of type `halt` with options `retry` and `abandon`, and a reason naming c5 and its limit.

## How to check
- `loop-taken` count on c5 never exceeds maxAttempts - 1 between budget resets; after Retry the budget resets once.
- The card's stated count equals the number of further rejects that are possible before the next halt.
