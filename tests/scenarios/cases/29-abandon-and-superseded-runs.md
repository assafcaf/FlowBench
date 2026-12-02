---
id: S29
title: Abandon is recorded truthfully, and a run superseded by Continue stops asking for attention
area: app, reporting
found: iteration 4 (Low), iteration 5 #9
severity: Low
old_engine: open
workflow: workflows/feature-lab-v3.json → workflows/feature-lab-v4.json (Continue), then Abandon the old run
repo: `u4 späce ü` style path
needs: a run with halts; a newer version
---

## What went wrong

- Abandoning from the app recorded `answered.by: "elsewhere"`.
- The abandoned run's graph header still said "Implement task blocked".
- After "Continue on v4", the old run's halts stayed in the Inbox until it was abandoned. The toast said "Main #2 stays as it was", but nothing hinted that its cards still waited.

## What should happen

- An abandon from the app is recorded as by "you", with the reason given.
- The run's header says "Abandoned: <reason>".
- When a run has been continued, its open cards say so ("continued as #N"), and can be dismissed together.
