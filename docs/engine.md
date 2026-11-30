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

## The orchestration text is the app's too

A run is pinned to the workflow definition it started with: the launch writes it to
`.work/runs/<id>/definition.json` (a restart of the same harness keeps it). At every turn the app
compiles that definition with its own compiler (`packages/studio/src/runs/protocol.ts`) and gives
the run's own worktree the result's orchestration text: `.claude/skills/`, `.claude/agents/`,
`.flowbench/jobs/` and the other targets' folders. Only files the dressed harness has are written,
each marked `skip-worktree`, so the run never commits them. The orchestrator's job paths are
absolute into the run worktree (`CompileOptions.jobRoot`), so an agent in its own worktree reads
the current text too. The workflow's own files (manifest, scripts, rules) stay as dressed, since
fb.sh checks them against the lock.

So the protocol (resume table, REPORT lines, halts, loops, instance names the app reads) is the
app's at every turn, whatever day the repo was dressed. A run started before pinning keeps its
dressed text; a definition this app cannot compile does too, with a notice in the transcript.

The End step no longer assumes a hosting tool: it names the run branch, the branch it is meant for
and the description file, and leaves publishing to the person.

## Next

- The dress stops writing engine files into repos, and terminal runs go through `flowbench run`
  (PR 3, decided by assaf 2026-11-30).
- A deterministic engine in TypeScript replaces fb.sh and the LLM orchestrator (PR 4).
