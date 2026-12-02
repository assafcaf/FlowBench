---
id: S36
title: The CLI accepts its command in every shell form
area: cli
found: iteration 1 #13
severity: Low
old_engine: fixed (iteration 2)
workflow: workflows/mini.json
repo: dressed with mini
needs: PowerShell, Git Bash (MSYS) and cmd
---

## What went wrong

In Git Bash, `flowbench run <repo> /mini` became `C:/Program Files/Git/mini` (MSYS path conversion). With `MSYS_NO_PATHCONV=1`, it failed with a wrong message about `--worktree`.

## What should happen

`flowbench run . /mini "x"` and `flowbench run . mini "x"` both start the run in PowerShell, Git Bash and cmd. Errors name the real problem.
