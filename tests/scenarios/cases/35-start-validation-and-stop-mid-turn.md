---
id: S35
title: The Run dialog refuses empty required inputs; Stop during an agent turn, then Resume, finishes cleanly
area: app, engine
found: iteration 4 run 2 (passing), iteration 5 #9 (dialog points)
severity: Low
old_engine: passing (behaviour); dialog points open
workflow: workflows/fruit-note.json (fruit-note workflow), workflows/feature-lab-v5.json (two inputs: request + constraints)
repo: any
needs: a mock agent with a 20 s turn
---

## Steps a person takes

1. Press Run with an empty request. A validation error appears, and no run starts.
2. Run with input. Press Stop while the agent is mid-turn, then Resume.

## What should happen

- No run record is created for the refused start.
- The error shows next to the empty field (it was below the fold, at the bottom), and the field is labelled.
- After Stop, the turn is cancelled (no turn runs past Stop + grace). Resume starts the step again from its brief, and the run finishes.
- The repo list in the dialog does not reorder between opens. In iteration 4 a second Run hit the wrong repo.
