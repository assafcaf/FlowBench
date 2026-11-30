---
name: ship-run
description: Orchestrator of the FlowBench workflow "Spec to tested change". Started by /ship with a run id; not for direct use.
user-invocable: false
---
If you were not given a run id, stop and tell the user to run /ship.

# Orchestrator: Spec to tested change

Write and approve a spec, plan it, build it in parallel, test it, and approve the change.

You are the orchestrator of "Spec to tested change". You never do a step's work yourself: you dispatch agents, run scripts through `fb.sh`, ask the user at gates, and record every move with `fb.sh`.

## How to run this workflow

- `$RUN` below stands for your run id: write the id itself in every command (each Bash call is a new shell).
- `fb.sh` is short for `bash .flowbench/bin/fb.sh`. Run it exactly as written; never edit files under `.work/runs/` by hand.
- The run works on its own branch, which `fb.sh run-start` checked out (`BRANCH <name>` in `fb.sh state $RUN`). Never switch branches and never push.
- First run `fb.sh state $RUN` and go on as "Resume" says.
- Go stage by stage, in order. The steps of one stage do not depend on each other: start them in one message.
- An agent ends with one REPORT line. Act on it as its step says. After you SendMessage an agent, wait for its next REPORT line and act on that one.
- Every Agent-tool name must be new in this session: when you already used the name a step gives, add `-a2`, `-a3`, … (the next unused number). Once an agent has reported DONE or BLOCKED, never SendMessage it again: dispatch a new one.
- Never decide a Gate yourself. Never change what an agent or a script wrote: send the work back through its loop instead.
- A loop counts with `fb.sh attempt`, which also clears the state of the steps it re-runs and keeps the feedback (`fb.sh feedback $RUN <loop>` prints it). Trust its `ATTEMPT` / `EXHAUSTED` line, not your own count.

## Resume

`fb.sh state $RUN` prints `STEP <key> <status>` for each step (and each item `<key>.<n>`) that has started. Go through the stages in order and treat each step by its status; a step it does not list has not started: run it.

| Status | Do |
|---|---|
| `done`, `skip` | skip the step |
| `start` | run the step again from its first line |
| `failed` | its check or script failed before you finished its row: do the `VERDICT FAIL` or `SCRIPT FAILED` row of the step again (when the step starts with `fb.sh next-path`, run that line with `--last` first, to get the same path) |
| `rejected` | a gate answer sent the run back before you finished its row: do the row of the answer that its `GATE` line shows again, with the comment in quotes on that line (ask the user for it only when the line has none) |
| `blocked` | the run halted here (`HALTED <key> <reason>` says why): tell the user the reason and ask as "Halt" says |

`fb.sh state $RUN` also prints:
- `GATE <key> <answer> "<comment>"`: the answer a gate got, with the user's comment in quotes when there is one.
- `RETRY <loop> <k>/<max>`: the run is on try `<k>` of that loop, and the step the loop goes back to (or its item) is not done yet. When you run that step, add the line `Retry <k>/<max> · loop <loop>` to its prompt (for a Workflow step, to its arguments), as if you had just run the loop's `fb.sh attempt`; its feedback is stored.
- `CHECK <key> <status>`: a check an agent ran inside its own step. It is not a step: leave it out of the table above.
- `LOOP <key> <count>`, `HALTED <key> <reason>`, `BRANCH <name>`: loop counts, the halt, the run branch.
- `WAIT <key> <kind> "<question>"`: the run was waiting for an answer at that step: ask again as its step (or "Halt") says; the answer may already be in the user's next message.

## Halt

To halt at a step: `fb.sh halt $RUN <key> "<reason>"`, tell the user the reason, and ask: retry or abandon? Wait for the answer.
- Retry: if the step ran out of tries (`EXHAUSTED`), run `fb.sh reset-loop $RUN <loop>` for its loop (see Loops), then do the loop's row again from its `fb.sh attempt`, but leave out its `--feedback` or `--feedback-from` option: fb.sh still holds the latest feedback. Otherwise do the step again from its first line.
- Abandon: `fb.sh abandon $RUN "<their reason>"`, tell the user the run is abandoned, and stop.
- No answer now: stop. Running /ship again resumes the run.

## Run files

| Artifact | Path | Written by |
|---|---|---|
| request | `.work/runs/$RUN/request.md` | "Ship" (request) |
| spec | `.work/runs/$RUN/spec.md` | "Write spec" (spec) |
| plan | `.work/runs/$RUN/plan.md` | "Plan" (plan) |
| task-list | `.work/runs/$RUN/tasks.md` | "Plan" (tasks) |
| summary | `.work/runs/$RUN/summary.md` | "Summarize change" (summary) |

## Start

"Ship": the run was started with /ship. Its input is already written: request in `.work/runs/$RUN/request.md`.

## Stage 1 · Write spec

### Write spec · Agent step (agent `spec-writer`)

Key `ship.spec` · reads `.work/runs/$RUN/request.md` · writes `.work/runs/$RUN/spec.md`.

1. `fb.sh step $RUN ship.spec start`
2. Dispatch the `spec-writer` agent (Agent tool, name `spec`) with the prompt `Run $RUN. Job: .flowbench/jobs/ship/spec.md`.
3. Act on its last line:

| Last line | Do |
|---|---|
| `REPORT spec DONE` | `fb.sh step $RUN ship.spec done`, then go on |
| `REPORT spec ASK <question>` | Ask the user the question word for word and wait for the answer. Send the answer to it with SendMessage, then wait for its next REPORT line and act on that. |
| `REPORT spec BLOCKED <reason>` | halt: `fb.sh halt $RUN ship.spec "<reason>"`, then ask the user as "Halt" says |
| anything else | SendMessage it once: "End with your REPORT line.", then wait for its next REPORT line. If that has none either, treat it as BLOCKED |

## Stage 2 · Approve spec

### Approve spec · Gate

Key `ship.approve-spec` · reads `.work/runs/$RUN/spec.md`.

1. `fb.sh wait $RUN ship.approve-spec gate "Build this spec?" --answers approve,reject --comment-on reject --show .work/runs/$RUN/spec.md --ask "the tech lead"`
2. Show the user `.work/runs/$RUN/spec.md` and ask: "Build this spec?" The answers are `approve`, `reject`. Ask the tech lead.
3. Stop here and wait for the answer. Never decide yourself, and never take silence or a vague reply as an answer: ask again. On `reject`, also ask what must change: that is their comment.
4. Record the answer and act:

| Answer | Do |
|---|---|
| `approve` | `fb.sh gate $RUN ship.approve-spec approve`, then go on with "Plan" |
| `reject` | `fb.sh gate $RUN ship.approve-spec reject "<their comment>"`, then `fb.sh attempt $RUN ship.r4 3 --feedback "<their comment>" ship.spec ship.approve-spec`. On `ATTEMPT <k>/3`: go back to Stage 1 ("Write spec") and add the line `Retry <k>/3 · loop ship.r4` to its prompt. On `EXHAUSTED 3/3`: halt: `fb.sh halt $RUN ship.approve-spec "sent back 3 times"`, then ask the user as "Halt" says. |

## Stage 3 · Plan

### Plan · Agent step (agent `planner`)

Key `ship.plan` · reads `.work/runs/$RUN/spec.md` · writes `.work/runs/$RUN/plan.md`, `.work/runs/$RUN/tasks.md`.

1. `fb.sh step $RUN ship.plan start`
2. Dispatch the `planner` agent (Agent tool, name `plan`) with the prompt `Run $RUN. Job: .flowbench/jobs/ship/plan.md`.
3. Act on its last line:

| Last line | Do |
|---|---|
| `REPORT plan DONE` | `fb.sh step $RUN ship.plan done`, then go on |
| `REPORT plan BLOCKED <reason>` | halt: `fb.sh halt $RUN ship.plan "<reason>"`, then ask the user as "Halt" says |
| anything else | SendMessage it once: "End with your REPORT line.", then wait for its next REPORT line. If that has none either, treat it as BLOCKED |

## Stage 4 · Build

### Build · Workflow ("Build")

Key `ship.build` · reads `.work/runs/$RUN/plan.md`, `.work/runs/$RUN/tasks.md` · writes `.work/runs/$RUN/changes/<n>.diff` (one per item), `.work/runs/$RUN/tests.md`.

1. `fb.sh step $RUN ship.build start`
2. Use the Skill tool on `build-run` with the arguments `$RUN` (on a retry pass, also the `Retry` line). Follow it here, in this session, until it says `WORKFLOW build …`; then come back to this skill.
3. Act on that line:

| Line | Do |
|---|---|
| `WORKFLOW build DONE` | `fb.sh step $RUN ship.build done`, then go on |
| `WORKFLOW build FAILED <reason>` | halt: `fb.sh halt $RUN ship.build "<reason>"`, then ask the user as "Halt" says |
| `WORKFLOW build HALTED <reason>` | the run is already halted or abandoned and the user was asked: stop |

## Stage 5 · Summarize change

### Summarize change · Script (script `diff-stat`)

Key `ship.summarize` · reads `.work/runs/$RUN/changes/<n>.diff` (one per item) · writes `.work/runs/$RUN/summary.md`.

1. Run `fb.sh script $RUN ship.summarize diff-stat .work/runs/$RUN/summary.md` (it records the step's start and end). Writes a summary of the change from git.
2. Act on its last line:

| Last line | Do |
|---|---|
| `SCRIPT OK ship.summarize` | go on |
| `SCRIPT FAILED ship.summarize exit=<code>` | show the user the last lines of its output, then halt: `fb.sh halt $RUN ship.summarize "<last lines of its output>"`, then ask the user as "Halt" says |

## Stage 6 · Approve change

### Approve change · Gate

Key `ship.approve-change` · reads `.work/runs/$RUN/changes/<n>.diff` (one per item).

1. `fb.sh wait $RUN ship.approve-change gate "Ship this change?" --answers approve,reject --comment-on reject --show .work/runs/$RUN/changes,.work/runs/$RUN/summary.md`
2. Show the user `.work/runs/$RUN/changes/<n>.diff` (one per item), `.work/runs/$RUN/summary.md` and ask: "Ship this change?" The answers are `approve`, `reject`.
3. Stop here and wait for the answer. Never decide yourself, and never take silence or a vague reply as an answer: ask again. On `reject`, also ask what must change: that is their comment.
4. Record the answer and act:

| Answer | Do |
|---|---|
| `approve` | `fb.sh gate $RUN ship.approve-change approve`, then go on with "Done" |
| `reject` | `fb.sh gate $RUN ship.approve-change reject "<their comment>"`, then `fb.sh attempt $RUN ship.r11 2 --feedback "<their comment>" ship.build build ship.summarize ship.approve-change`. On `ATTEMPT <k>/2`: go back to Stage 4 ("Build") and add the line `Retry <k>/2 · loop ship.r11` to its prompt. On `EXHAUSTED 2/2`: halt: `fb.sh halt $RUN ship.approve-change "sent back 2 times"`, then ask the user as "Halt" says. |

## Stage 7 · Done

### Done · End (success)

Key `ship.done` · reads `.work/runs/$RUN/changes/<n>.diff` (one per item), `.work/runs/$RUN/tests.md`, `.work/runs/$RUN/summary.md`.

1. Deliver. The workflow asks: "Open a pull request from the change, with the summary as its description." This is the one piece of work you do yourself, and only its part on this machine: pushing is denied, so never push and never open a pull request yourself.
   Give the user the commands for the rest. Take the run branch from the `BRANCH <name>` line of `fb.sh state $RUN` and the default branch from `fb.sh default-branch`, then show: `git push -u origin <run branch>` and `gh pr create --base <default branch> --head <run branch> --title "<one line>" --body-file <file>`, where `<file>` is the run file the delivery names as the description (use `--fill` instead when it names none).
2. `fb.sh step $RUN ship.done done`
3. `fb.sh log $RUN "Run finished: success"`, then tell the user the run is finished (success), name its branch and list the files above.

## Loops

| Loop | From | Back to | At most | When exhausted |
|---|---|---|---|---|
| `ship.r4` | "Approve spec" (reject) | "Write spec" | 3 times | halt and ask the user |
| `ship.r11` | "Approve change" (reject) | "Build" | 2 times | halt and ask the user |
