---
id: S40
title: A fresh browser shows every project, version, run and chat exactly as the server has them
area: deployment, storage
found: code reading of main 0eec731 (2026-12-02), iteration 4 H4
severity: High (deployment readiness)
old_engine: fails (projects, drafts and the version list live in the browser's localStorage, per store/persist.ts, projects.ts and versions.ts; the server keeps only each project's current version)
workflow: any 2 projects with 3+ saved versions each, runs on old versions, and an Assistant chat
repo: any
needs: a browser profile that has never opened the app
---

## Steps a person takes

1. In browser A, build two projects, save v1-v3 of each, run v1 and v3, and chat with the Assistant.
2. Open the app in a new browser profile B, on another device or in a private window.
3. In B, browse every project, its versions, every run (graph, steps, cards) and the chat.

## What should happen

- B shows exactly what A shows: the same projects, the same version lists, each run's graph at its own version, and the same chat history.
- Nothing in B says "no longer kept here" or falls back to a step list.
- B can answer a waiting card, and A sees the answer.

## How to check

- Compare the API's project, version, run and chat listings with what B renders. They must match item for item.
- B's localStorage holds only preferences (theme, layout, panel sizes). Nothing in it is needed to show data.
