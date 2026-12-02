---
id: S08
title: Starting several runs at once does not block the server
area: perf
found: iteration 2 #3, iteration 3 #1 (profiled)
severity: Medium
old_engine: fixed by iteration 4 (runs list p95 180 ms during UI starts)
workflow: workflows/mini.json, workflows/stress.json, workflows/copies.json
repo: three fresh repos (one commit each); 15 known folders in total
needs: three start requests in the same second; a read-only poller every 1-2 s
---

## Steps a person takes

1. Start three runs on three repos at the same moment, from the app, MCP `start_run` or the API.
2. Keep listing runs while they start.

## What went wrong

- Each start took 18.8-22.6 s, against 7-8 s for one start alone. The runs list took up to 4.6 s, and one request failed outright.
- The cause was synchronous `git` calls for every known folder: about 150 spawns per `/folders` call, done twice per request. The event loop was blocked for 17.9 s.

## What should happen (budgets)

| Measure | Budget |
|---|---|
| One start returns | under 10 s |
| Three starts at once | under 1.5× one start alone |
| GET runs list while starts run | p95 under 300 ms, max under 1 s |
| GET one run | p95 under 100 ms |
| Failed requests | none |
| Click → first agent working | under 6 s (under 12 s for a repo's first dress) |
