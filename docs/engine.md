# The run engine belongs to the platform

How a run behaves depends only on the FlowBench app that runs it. A workflow or a dressed repo
never changes it (design and plan: the "Platform owns the run engine" doc, 2026-11-30).

## What lives where

| | Lives in | Versioned with |
| --- | --- | --- |
| The compiled workflow: manifest, agents, step tasks, scripts, rules, `config.env` | The dressed repo | The harness (its hash in the lock) |
| The entry point `.flowbench/bin/fb.sh`: finds the engine and hands each call on | The dressed repo | Never changes |
| The engine (`packages/kit/engine/fb.sh`, exported as `ENGINE`) | The app and the CLI; written to `<main checkout>/.work/engine/fb.sh` | The app (`ENGINE.version`) |

The harness never carries the engine (kit 0.7.0 on). `KIT` holds only the entry point.

## How a call reaches the engine

1. **The app** (`studio/runs/engine.ts`, `installEngine` from `@flowbench/kit/node`) writes its
   engine to `<main checkout>/.work/engine/fb.sh` before every call (only when the bytes differ)
   and runs it with `FLOWBENCH_HARNESS=<checkout>/.flowbench`. `.work/` is git-ignored.
2. **The entry point** in a repo hands every call to that file, so the orchestrator and every
   agent (which call `bash .flowbench/bin/fb.sh`) get the app's engine. With no engine in place it
   stops and says how to start a run: from the app, or `flowbench run <repo> <command>`.
3. **A terminal run**: `flowbench run <repo> [<command> [<input>…]]` puts the CLI's engine in
   place, then starts the command in Claude Code there. `flowbench doctor` puts it in place too.
4. **Repos dressed before** carry an older copy of fb.sh. When the app resumes a run whose own
   worktree has one, it writes the entry point over it, marked `skip-worktree` so git never commits
   it (`adoptLegacyCopy`). The person's own checkout is never touched; the next dress replaces it.

`FLOWBENCH_HARNESS` is for one call: the engine unsets it after reading it, so the agents and
scripts it starts find their own harness.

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

- A deterministic engine in TypeScript replaces fb.sh and the LLM orchestrator (PR 4).
