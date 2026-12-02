---
id: S13
title: Restart from scratch re-runs the version of the run it restarts, says so, and records it
area: engine, app
found: iteration 4 M7, iteration 5 #2, iteration 6 (a) and Low 4-5
severity: High (fidelity)
old_engine: the run itself is fixed in PR #78; the dialog naming the version (PR #80) is not yet checked; a restarted run has no harnessHash (iteration 6)
workflow: workflows/feature-lab-v5.json then workflows/feature-lab-v6.json (same, but fanOut 1); or v7 (fanOut 4) then v8 (fanOut 2)
repo: one repo used for both versions
needs: two saved versions of one workflow; any mock behaviour
---

## Steps a person takes

1. Run version N (fanOut 4) and let it finish, or leave it halted.
2. Save version N+1 (fanOut changed to 1 or 2), and run or Continue something on N+1 in the same repo, so that N+1 is what is now installed there.
3. Open the version-N run and press Restart from scratch.

## What went wrong

- **Iteration 5:** the restart ran whatever was installed at that moment, N+1 with fanOut 1, not N. Its record had no version.
- **Iteration 6:** it correctly ran N, but the dialog said only "A new run of Main in <repo>, with the same input…", and the new run had no harnessHash.

## What should happen

- The dialog names the version it will run (for example "on v7, the version it ran").
- The new run's definition hash, version number and harnessHash equal the original's. Its fan-out limit is N's.
- The repo's installed version is not changed by the restart, or, if the engine must reinstall, it says so.

## How to check

- `run-started.definitionHash` (restart) equals `run-started.definitionHash` (original), and `restartOf` is set.
- The maximum concurrency of the restart's copies (by agent turns) is ≤ N's fanOut, and reaches it when there are enough items.
