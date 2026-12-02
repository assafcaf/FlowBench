---
id: S43
title: Restarting any service, or the whole server, mid-run loses nothing, and runs carry on
area: deployment, engine
found: deployment requirement (assaf, 2026-12-02); related S05 and S39 (crash recovery)
severity: High (deployment readiness)
old_engine: partly (a dev-server restart marks runs "Interrupted when the server stopped"; a run resumes from its files)
workflow: workflows/feature-lab-v8.json (copies, a check loop, a gate) or a mock-executor run of the same shape
repo: as in S09
needs: the ability to stop and start each service on its own, and all of them together; a run with 2 copies working, one halt open and one gate open
---

## Steps a person takes

1. Start a run. Wait until 2 copies are working, one copy is halted (decision open) and the gate is open, or as many of those as one run allows.
2. Restart each service in turn: the engine, the API or app server, the store, and the agent runner, if they are separate. Then kill all of them at once (not a clean stop) and start them again.
3. Answer the open decisions, and let the run finish.

## What should happen

- After each restart the run shows the same state, decisions and history as before. No decision is lost or duplicated, and answered decisions stay answered.
- Agent turns that were cut off are shown as interrupted, and are redone from their brief (or resumed), never counted twice in tokens or cost.
- Finished instances are not run again.
- The run ends as it would have without the restarts.
- During a restart of one service, the others answer with a clear "unavailable, retrying", not a crash. The app reconnects by itself.

## How to check

- Before and after each restart, compare the run's history and open decisions. The only difference allowed is the interruption entries.
- Tokens: the run total equals the sum of all turns, counting interrupted turns once.
