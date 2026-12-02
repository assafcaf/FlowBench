---
id: S28
title: A new card appears on a run page that is open on an earlier item
area: app
found: iteration 6 Low 6
severity: Low
old_engine: open
workflow: workflows/feature-lab-v8.json
repo: as in S09
needs: a halt in a copy, then a later gate
---

## Steps a person takes

1. Open a run page on copy 4's halt card, and press Retry there.
2. Stay on the page while the run goes on to "Ship it?".

## What went wrong

"Ship it?" only appeared after the person clicked its "needs you" row. The page stayed on copy 4's old, answered item.

## What should happen

When the item the page shows is answered, and a new decision opens in the same run, the page shows the new card. At the least, it shows a clear prompt to open it within 3 s.
