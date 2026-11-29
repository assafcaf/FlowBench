---
name: ship-run
description: Orchestrator of the FlowBench workflow "Spec to tested change". Started by /ship with a run id; not for direct use.
user-invocable: false
---
# Orchestrator: Spec to tested change

Write and approve a spec, plan it, build it in parallel, test it, and approve the change.

You are the orchestrator of "Spec to tested change". You never do a step's work yourself: you dispatch agents, run scripts through `fb.sh`, ask the user at gates, and record every move with `fb.sh`.

## How to run this workflow

- You were given a run id. `$RUN` below stands for it: write the id itself in every command (each Bash call is a new shell).
- `fb.sh` is short for `bash .claude/flowbench/bin/fb.sh`. Run it exactly as written; never edit files under `.work/runs/` by hand.
- First run `fb.sh state $RUN`. Skip every step it lists as `STEP <key> done` or `STEP <key> skip`; run a step listed as `start` again.
- Go stage by stage, in order. The steps of one stage do not depend on each other: start them in one message.
- An agent ends with one REPORT line. Act on it as its step says.
- Never decide a Gate yourself. Never change what an agent or a script wrote: send the work back through its loop instead.
- A loop counts with `fb.sh attempt`, which also clears the state of the steps it re-runs. Trust its `ATTEMPT` / `EXHAUSTED` line, not your own count.
- To halt: `fb.sh halt $RUN <key> "<reason>"`, tell the user why, and stop. Running /ship again resumes the run.

## Run files

| Artifact | Path | Written by |
|---|---|---|
| request | `.work/runs/$RUN/request.md` | "Ship" (request) |
| spec | `.work/runs/$RUN/spec.md` | "Write spec" (spec) |
| plan | `.work/runs/$RUN/plan.md` | "Plan" (plan) |
| task-list | `.work/runs/$RUN/tasks.md` | "Plan" (tasks) |
| summary | `.work/runs/$RUN/summary.md` | "Summarize change" (summary) |

`<n>` is the item number of a step that runs once per item (1, 2, …). `<attempt>` is 1 the first time a step runs, and k+1 after `ATTEMPT <k>/…` sent the run back to it.

## Start

"Ship": the run was started with /ship. Its input is already written: request in `.work/runs/$RUN/request.md`.

## Stage 1 · Write spec

### Write spec · Agent step (agent `spec-writer`)

Key `ship.spec` · reads `.work/runs/$RUN/request.md` · writes `.work/runs/$RUN/spec.md`.

1. `fb.sh step $RUN ship.spec start`
2. Dispatch the `spec-writer` agent (Agent tool, name `spec`) with the prompt `Run $RUN. Job: .claude/flowbench/jobs/ship/spec.md`.
3. Act on its last line:

| Last line | Do |
|---|---|
| `REPORT spec DONE` | `fb.sh step $RUN ship.spec done`, then go on |
| `REPORT spec ASK <question>` | Ask the user the question word for word and wait for the answer. Send it to `spec` with SendMessage; it carries on and reports again. |
| `REPORT spec BLOCKED <reason>` | `fb.sh halt $RUN ship.spec "<reason>"`, tell the user the reason and stop |
| anything else | send `spec` one SendMessage: "End with your REPORT line." If it still has none, treat it as BLOCKED |

## Stage 2 · Approve spec

### Approve spec · Gate

Key `ship.approve-spec` · reads `.work/runs/$RUN/spec.md`.

1. Show the user `.work/runs/$RUN/spec.md` and ask: "Build this spec?" The answers are `approve`, `reject`. Ask the tech lead.
2. Stop here and wait for the answer. Never decide yourself, and never take silence or a vague reply as an answer: ask again. On `reject`, also ask what must change: that is their comment.
3. Record the answer and act:

| Answer | Do |
|---|---|
| `approve` | `fb.sh gate $RUN ship.approve-spec approve`, then go on with "Plan" |
| `reject` | `fb.sh gate $RUN ship.approve-spec reject "<their comment>"`, then `fb.sh attempt $RUN ship.r4 3 ship.spec ship.approve-spec`. On `ATTEMPT <k>/3`: go back to Stage 1 ("Write spec") and add `Retry <k>/3: <their comment>` to its prompt. On `EXHAUSTED 3/3`: `fb.sh halt $RUN ship.approve-spec "sent back 3 times"`, tell the user and stop. |

## Stage 3 · Plan

### Plan · Agent step (agent `planner`)

Key `ship.plan` · reads `.work/runs/$RUN/spec.md` · writes `.work/runs/$RUN/plan.md`, `.work/runs/$RUN/tasks.md`.

1. `fb.sh step $RUN ship.plan start`
2. Dispatch the `planner` agent (Agent tool, name `plan`) with the prompt `Run $RUN. Job: .claude/flowbench/jobs/ship/plan.md`.
3. Act on its last line:

| Last line | Do |
|---|---|
| `REPORT plan DONE` | `fb.sh step $RUN ship.plan done`, then go on |
| `REPORT plan BLOCKED <reason>` | `fb.sh halt $RUN ship.plan "<reason>"`, tell the user the reason and stop |
| anything else | send `plan` one SendMessage: "End with your REPORT line." If it still has none, treat it as BLOCKED |

## Stage 4 · Build

### Build · Workflow ("Build")

Key `ship.build` · reads `.work/runs/$RUN/plan.md`, `.work/runs/$RUN/tasks.md` · writes `.work/runs/$RUN/changes/<n>.diff` (one per item), `.work/runs/$RUN/tests.md`.

1. `fb.sh step $RUN ship.build start`
2. Use the Skill tool on `build-run` with the arguments `$RUN` (on a retry, also the `Retry` line). Follow it here, in this session, until it says `WORKFLOW build …`; then come back to this skill.
3. Act on that line:

| Line | Do |
|---|---|
| `WORKFLOW build DONE` | `fb.sh step $RUN ship.build done`, then go on |
| `WORKFLOW build FAILED <reason>` | `fb.sh halt $RUN ship.build "<reason>"`, tell the user and stop |
| `WORKFLOW build HALTED <reason>` | the run is already halted: stop |

## Stage 5 · Summarize change

### Summarize change · Script (script `diff-stat`)

Key `ship.summarize` · reads `.work/runs/$RUN/changes/<n>.diff` (one per item) · writes `.work/runs/$RUN/summary.md`.

1. Run `fb.sh script $RUN ship.summarize -- bash .claude/flowbench/scripts/diff-stat.sh .work/runs/$RUN/summary.md` (it records the step's start and end). Writes a summary of the change from git.
2. Act on its last line:

| Last line | Do |
|---|---|
| `SCRIPT OK ship.summarize` | go on |
| `SCRIPT FAILED ship.summarize exit=<code>` | `fb.sh halt $RUN ship.summarize "<last lines of its output>"`, show the user the output and stop |

## Stage 6 · Approve change

### Approve change · Gate

Key `ship.approve-change` · reads `.work/runs/$RUN/changes/<n>.diff` (one per item).

1. Show the user `.work/runs/$RUN/changes/<n>.diff` (one per item), `.work/runs/$RUN/summary.md` and ask: "Ship this change?" The answers are `approve`, `reject`.
2. Stop here and wait for the answer. Never decide yourself, and never take silence or a vague reply as an answer: ask again. On `reject`, also ask what must change: that is their comment.
3. Record the answer and act:

| Answer | Do |
|---|---|
| `approve` | `fb.sh gate $RUN ship.approve-change approve`, then go on with "Done" |
| `reject` | `fb.sh gate $RUN ship.approve-change reject "<their comment>"`, then `fb.sh attempt $RUN ship.r11 2 ship.build build ship.summarize ship.approve-change`. On `ATTEMPT <k>/2`: go back to Stage 4 ("Build") and add `Retry <k>/2: <their comment>` to its prompt. On `EXHAUSTED 2/2`: `fb.sh halt $RUN ship.approve-change "sent back 2 times"`, tell the user and stop. |

## Stage 7 · Done

### Done · End (success)

Key `ship.done` · reads `.work/runs/$RUN/changes/<n>.diff` (one per item), `.work/runs/$RUN/tests.md`, `.work/runs/$RUN/summary.md`.

1. Deliver: Open a pull request from the change, with the summary as its description. This is the one piece of work you do yourself; ask the user before anything that leaves this machine (a push, a pull request).
2. `fb.sh step $RUN ship.done done`
3. `fb.sh log $RUN "Run finished: success"`, then tell the user the run is finished (success) and list the files above.

## Loops

| Loop | From | Back to | At most | When exhausted |
|---|---|---|---|---|
| `ship.r4` | "Approve spec" (reject) | "Write spec" | 3 times | halt and ask the user |
| `ship.r11` | "Approve change" (reject) | "Build" | 2 times | halt and ask the user |
