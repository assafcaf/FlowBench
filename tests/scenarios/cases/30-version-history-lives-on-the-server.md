---
id: S30
title: Every saved version lives on the server; a fresh browser neither loses old graphs nor overwrites the catalog
area: app, storage
found: iteration 4 H4 (plus the standing rule "never open 5175 in a fresh browser")
severity: High
old_engine: not checked again
workflow: any project with 3+ saved versions and runs on old versions
repo: any
needs: two browser profiles (or one with storage cleared)
---

## What went wrong

- The server catalog (`.flowbench/catalog.json`) kept only each project's current version. Older versions lived only in the browser's localStorage.
- Opening a v2 run in another browser showed "v2 is no longer kept here, so its steps show as a list".
- Opening a server in a fresh browser can PUT that browser's projects back over the catalog. Testers had to avoid this by hand.

## What should happen

- All versions are stored server-side.
- Any browser shows any run's graph at its own version.
- A browser never writes the catalog unless the person saves something.
- A fresh profile only reads.

## How to check

- Snapshot the catalog, then open the app in a fresh profile and browse runs and projects.
- The catalog must be byte-identical afterwards, and every run must show its graph.
