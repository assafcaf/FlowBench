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
2. **The entry point** in a repo hands every call to that file, so every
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
`.work/runs/<id>/definition.json` (a restart of the same harness keeps it). A run started without
the app's dialog (MCP `start_run` on a dressed repo, `POST /runs`, a restart with nothing pinned)
takes the workflow dressed into the repo, `.flowbench/workflow.json` (the canonical source the
compiler emits as `payload/flowbench/workflow.json`), so the app walks it as well. A repo dressed
before that file existed has nothing to walk: the start is refused with a plain message, "dress it
again, then start the run" (`NEEDS_DRESS`), before anything is written. At every drive the app
compiles that definition with its own compiler (`packages/studio/src/runs/protocol.ts`) and gives
the run's own worktree the result's orchestration text: `.claude/skills/`, `.claude/agents/`,
`.flowbench/jobs/` and the other targets' folders. Only files the dressed harness has are written,
each marked `skip-worktree`, so the run never commits them. Job paths are
absolute into the run worktree (`CompileOptions.jobRoot`), so an agent in its own worktree reads
the current text too. The workflow's own files (manifest, scripts, rules) stay as dressed, since
fb.sh checks them against the lock.

So the protocol (REPORT lines, halts, loops, instance names the app reads) is the app's at every
drive, whatever day the repo was dressed. The root workflow's orchestration skill is no longer read
at run time; the skills of nested workflows still are (a dispatched copy runs a runner session
with `Skill: <skill>`). A run started before pinning keeps its
dressed text; a definition this app cannot compile does too, with a notice in the transcript.

The End step no longer assumes a hosting tool: it names the run branch, the branch it is meant for
and the description file, and leaves publishing to the person.

## The app walks the run (no orchestrator)

Every run is walked by the app itself (`packages/studio/src/runs/drive.ts`); the orchestrator agent
is retired. The record says so with `driver: 'engine'`.

1. **The run plan.** `runPlan(definition, {jobRoot})` (`packages/core/src/compile/plan.ts`,
   format `flowbench.runplan/v1`) is the orchestration text as data: per workflow its stages in
   order; per step its kind, job file, instance name, items, worktree, script/check command and
   verdicts, gate answers and their routes (go, loop with its budget and resets, halt), nested
   workflows and their copies, and the End's result. The app builds it from the pinned definition
   at every drive, so the protocol is the app's, never the repo's.
2. **The walk.** Stage by stage, steps of a stage at once. Every move is a run-state command
   (`step`, `wait`, `gate`, `attempt`, `reset-loop`, `next-path`, `gather`, `halt`, `put`,
   `abandon`, `state`…) answered in-process by `state.ts`, or an fb.sh call for what needs git or
   the harness lock (`run-start`, `preflight`, `check`, `script`, `commit`, `integrate`). The
   run folder keeps fb.sh's files and format, so every reader (Activity, derive, copies, continue on
   a new version, a terminal `fb.sh state`) works unchanged. Each move is a milestone line in the
   run's own voice ("Run").
3. **One session per agent step.** Each agent step (each item of a fanned-out step, each copy of a
   dispatched nested workflow) is its own ACP session, started as that agent
   (`_meta.claudeCode.options.agent`, with `settingSources: ['project']`), so its role, tools and
   model come from `.claude/agents/<name>.md`. It reads its job file and ends with its REPORT line.
   It works in the run's worktree (or its step's own), while the run folder lives in the main
   checkout: its prompt names that folder (`RUN_FILES`), and the main checkout is one of its
   readable folders.
4. **Talking to an agent goes straight to it.**
   - `REPORT <me> ASK <question>` puts the question on its own card (named for the agent, `lane`
     = its transcript). The answer goes into the same session, word for word; nothing relays it.
   - A message to an agent that is working reaches it mid-turn (ACP `_session/steering`); it
     answers and carries on. If the steer call fails after it may have been delivered, the app
     says "delivery not confirmed" and never sends it twice.
   - A message to an idle agent (the run waits on a gate, or it finished) is a turn on its own
     session; it does not answer a gate or move the run.
   - A message to "the run" goes to the one agent at work; with several, the person picks one.
5. **Waiting on the person.** Gates and questions pause only their branch. When every branch
   waits, the drive ends; an answer starts it again from fb.sh state.
6. **Halts.** `BLOCKED`, a missing REPORT after one reminder, an exhausted loop or a failed
   integrate halt the run on the step. Retry gives an exhausted loop a fresh budget, or runs the
   step again in its own session with the person's note.

## Run state in TypeScript (`state.ts`)

`stateCall(whereOf(checkout), args, stdin)` answers fb.sh's state verbs (`STATE_VERBS`) with the
same files, the same output lines and the same exit codes (`fb.sh: <message>` on stderr, code 2).
Writes are atomic (a temp file, then rename) and every command of one run holds a per-run mutex
(`withRunLock`), so two agents' moves on one run never interleave. The run folder is the main
checkout's (`<repo>/.work/runs/<id>/`); a run's record names its repo, so no git call is needed.
`packages/studio/test/state.test.ts` runs every verb through both fb.sh and `state.ts` on twin
folders and compares output, exit code and files.

## Old runs

- Records and transcripts of runs the orchestrator walked read as before: the voice is named
  "Orchestrator", its `DISPATCH` and Agent lanes still read from log.md.
- An unfinished run of the orchestrator is adopted when the person answers, messages or resumes
  it: if it has its pinned definition the app walks it from its state (no step done again), with a
  notice line; without one it is refused (`OLD_RUN`): restart it once the repo is dressed again, or
  abandon it.

## Next

- Retire the root orchestration skill from the compiler (it is no longer read at run time).
