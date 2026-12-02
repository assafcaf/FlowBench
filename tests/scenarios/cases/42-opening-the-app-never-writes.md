---
id: S42
title: Opening and browsing the app never writes server data; only a person's save does
area: deployment, storage
found: iteration 4 H4, the standing tester rule "never open 5175 in a fresh browser" (it can PUT that browser's projects over the catalog)
severity: High (data loss)
old_engine: fails (a browser with older or other projects can write them back to the server catalog)
workflow: any
repo: any
needs: a browser profile with stale app data (copy an old profile, or seed localStorage with different projects); write access to the server's data store for a snapshot
---

## Steps a person takes

1. Snapshot the server's stored projects, versions, runs and chats.
2. Open the app in the stale profile. Browse projects, runs and versions, and the Assistant panel. Do not save anything.
3. Snapshot again.

## What should happen

- The two snapshots are identical.
- The stale profile shows the server's data, not its own.
- If the browser holds an unsaved local draft from an earlier session, the app offers to keep or discard it. It never pushes it silently.

## How to check

- Watch the network: no POST, PUT or PATCH to project, version or catalog endpoints unless the person pressed Save (or an explicit draft autosave of a draft the person is editing).
