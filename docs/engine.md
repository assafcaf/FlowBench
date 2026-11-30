# The run engine belongs to the platform

How a run behaves depends only on the FlowBench app that runs it. A workflow or a dressed repo
never changes it (design and plan: the "Platform owns the run engine" doc, 2026-11-30).

## What lives where

| | Lives in | Versioned with |
| --- | --- | --- |
| The compiled workflow: manifest, agents, step tasks, scripts, rules, `config.env` | The dressed repo | The harness (its hash in the lock) |
| The engine: `fb.sh` | The app (`@flowbench/kit`), written to `<main checkout>/.work/engine/fb.sh` | The app (`KIT.version`) |

## How a call reaches the app's engine

1. **The app** (`packages/studio/src/runs/engine.ts`) writes its engine to
   `<main checkout>/.work/engine/fb.sh` before every call (`installEngine`, only when the bytes
   differ) and runs that file with `FLOWBENCH_HARNESS=<checkout>/.flowbench`. It never runs the
   copy dressed into the repo. `.work/` is git-ignored, so the engine is never committed.
2. **A dressed copy from kit 0.6 on** hands every call to that file when it is there and differs
   from itself, so the orchestrator and every agent (which call `bash .flowbench/bin/fb.sh`) get
   the app's engine too. With no app engine in place (a terminal run), the copy runs itself.
3. **A dressed copy from kit 0.5 or before** cannot hand calls on. When the app resumes a run whose
   own worktree carries such a copy, it writes its engine over that copy and marks the file
   `skip-worktree`, so git never commits it (`adoptLegacyCopy`). The person's own checkout is never
   touched; its copy is replaced by the next dress.

`FLOWBENCH_HARNESS` is for one call: fb.sh unsets it after reading it, so the agents and scripts it
starts find their own harness.

## Next

- The orchestrator and job prompts still spell out the engine's protocol in compiled prose. The
  engine renders them per turn instead (PR 2).
- The dress stops writing engine files into repos, and terminal runs go through `flowbench run`
  (PR 3, decided by assaf 2026-11-30).
- A deterministic engine in TypeScript replaces fb.sh and the LLM orchestrator (PR 4).
