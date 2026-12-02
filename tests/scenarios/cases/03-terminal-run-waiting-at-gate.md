---
id: S03
title: A run started from the terminal that waits at a gate shows needs-you, with cost and lanes
area: cli, app
found: iteration 1 #2
severity: High
old_engine: fixed (PR #73, checked in iterations 2-3)
workflow: workflows/mini.json
repo: dressed with mini
needs: CLI with no stdin (PowerShell), and a second client (app or API)
---

## Steps a person takes
1. In PowerShell, with no stdin: `flowbench run <repo> /mini "x"`. The CLI reaches the gate and exits (code 2, "Answer it in the app").
2. Look at the run in the app; Approve it there.

## What went wrong
The app showed `running`, `open: 1`, no cost, and (sometimes) no lanes, while app-started runs at the same point showed `needs-you`.

## What should happen
- While the gate is open: state `needs-you`, one open decision, the writer lane with its tokens and the run cost.
- `state == needs-you` exactly when an open decision exists, for every client (app, API, MCP).
- After Approve from the app the run ends `success`.
