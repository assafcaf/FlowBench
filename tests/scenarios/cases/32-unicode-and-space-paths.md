---
id: S32
title: Repos and input files with spaces and non-ASCII characters work end to end
area: engine, app, cli
found: iteration 4 (passing)
severity: n/a (keep it passing)
old_engine: passing
workflow: workflows/feature-lab-v4.json (Start has request + constraints; constraints given as a file path)
repo: a folder named `u4 späce ü`; a constraints file `Constrâints ü file.md`
needs: any executor
---

## What should happen

The following all work with these paths:
- dress, run start, worktrees and branches;
- scripts and checks (`npm test` in the worktree);
- the Files dialog and artifact links;
- continue, abandon and restart.

Nothing is mangled in logs, titles or URLs.
