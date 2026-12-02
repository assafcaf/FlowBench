---
id: S44
title: Two browsers editing the same project at once never silently overwrite each other
area: deployment, editor, storage
found: deployment requirement (assaf, 2026-12-02); related S16 (draft state across tabs)
severity: High (data loss)
old_engine: not tested (drafts live per browser, so the two edits never meet)
workflow: any project
repo: any
needs: two browsers (or two people) on the same server
---

## Steps a person takes

1. Browsers A and B open the same project and both start editing.
2. A renames a block and saves version N+1.
3. B, still on its view of N, changes another block's fan-out and saves.

## What should happen

- B is told its draft is based on N while N+1 exists. It can merge, overwrite knowingly, or save as N+2 based on N+1, with both changes shown.
- No change is lost without the person seeing it.
- Each saved version records who saved it, and when.
- A sees B's save without reloading.

## How to check

- Optimistic concurrency: a save that carries a stale base version is refused or merged, never silently applied.
- The version history ends up containing both changes, or a recorded, explicit overwrite.
