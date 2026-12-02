---
id: S07
title: An agent that keeps asking the same thing in new words is halted after a fixed number of tries
area: engine
found: iteration 2 #1, iteration 3 #2
severity: Medium
old_engine: open (the cap matched whole texts, so reworded questions never triggered it)
workflow: workflows/stress.json
repo: one commit
needs: a mock asker that ends every turn without writing choice.md, each time with a different closing sentence
---

## Steps a person takes

1. Start the run.
2. Do not answer usefully: reply "?" each time. Alternatively, answer properly and let the mock still not write its output.

## What went wrong

In iteration 3, the asker asked 9 questions. 6 of them began "asker ended without writing choice.md.", each with a differently worded ending. The rule "3 identical questions halt a step" never fired.

## What should happen

- The engine keys repetition on the cause (the same step instance and the same missing output), not on the agent's words.
- After the defined number of same-cause questions (3 today), the step halts with a clear reason and offers Retry and Abandon.

## How to check

- Per instance and missing output, count the `decision-requested` events of type question. The count never goes above the cap, and is followed by one `decision-requested` of type halt.
