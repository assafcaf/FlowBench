---
id: S04
title: Two clients answer the same decision; one wins and the other is told at once
area: cli, app, engine
found: iteration 2 #4, iteration 3 #4
severity: Low
old_engine: partly fixed (PR #74: the late answer is refused politely; the terminal still notices only when you type)
workflow: workflows/mini.json
repo: dressed with mini
needs: terminal run left at its prompt; app or API as second client
---

## Steps a person takes
1. `flowbench run . /mini "x"` in Git Bash; leave it at "Pick 1-2:".
2. Approve the same gate in the app.
3. Then type "2" (reject) in the terminal.

## What went wrong
- Iteration 2: the terminal stayed at the old prompt after the run was done; typing asked "Say what must change:" and then said "The run could not start".
- Iteration 3: wording fixed ("That was answered elsewhere already; the run goes on."), but the terminal only noticed after typing.

## What should happen
- Exactly one `decision-answered` for the decision; the later one is refused.
- The terminal prints "Answered in the app: Approve" within a couple of seconds, without waiting for input, and carries on or exits 0.
- No second answer, no second loop, no extra writer attempt.
