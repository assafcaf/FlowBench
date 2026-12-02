---
id: S11
title: Several Retries pressed at once never race on the run's git checkout
area: engine
found: iteration 4 M1
severity: Medium
old_engine: not seen since iteration 4
workflow: workflows/feature-lab-v5.json
repo: as in S09
needs: 3 conflict halts; 3 Retries sent in the same second (API or two tabs)
---

## What went wrong

Three Retries pressed at 11:56:03 started three steps together. One halted at once with "fb.sh: git add failed in …/.work/run-wt/<run>". The likely cause was `index.lock` contention in `git add -A`.

## What should happen

- Every Retry proceeds. No instance fails because of a git lock.
- Git work on the run checkout (commit, integrate) is done one operation at a time: no two `integrated` or commit operations overlap in time.
