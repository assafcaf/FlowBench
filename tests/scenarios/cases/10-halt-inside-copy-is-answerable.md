---
id: S10
title: A halt inside a copy can be opened and answered from every place that shows it
area: app
found: iteration 4 H3
severity: High
old_engine: fixed (checked on 88cbce0 and 79028ab)
workflow: workflows/feature-lab-v5.json
repo: as in S09
needs: one copy that halts on a conflict
---

## Steps a person takes

1. Produce a conflict halt in copy 2 (as in S09).
2. Try to answer it from each place that shows it:
   - (a) the banner "Implement (copy 2) needs you · Open →" on the run page;
   - (b) the Inbox card;
   - (c) the Implement step inside the copy.

## What went wrong

- "Open →" did nothing.
- The Inbox deep link rendered no card.
- Inside the copy there was no Retry or Abandon at all.

Only the API could answer the halt.

## What should happen

- All three places open the same card, with Retry ("Runs Implement (copy 2) again") and Abandon….
- Answering from any of them clears the card everywhere within 3 s.
