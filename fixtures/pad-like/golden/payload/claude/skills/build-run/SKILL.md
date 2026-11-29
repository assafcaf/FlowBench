---
name: build-run
description: Orchestrator of the FlowBench workflow "Build". Called by a parent orchestrator with a run id; not for direct use.
user-invocable: false
---
If you were not given a run id, stop and tell the user to run /ship.

# Orchestrator: Build

Write the tests, build each task with its own owner, and loop until the tests pass.

You are the orchestrator of "Build". You never do a step's work yourself: you dispatch agents, run scripts through `fb.sh`, ask the user at gates, and record every move with `fb.sh`.

## How to run this workflow

- `$RUN` below stands for your run id: write the id itself in every command (each Bash call is a new shell).
- `fb.sh` is short for `bash .claude/flowbench/bin/fb.sh`. Run it exactly as written; never edit files under `.work/runs/` by hand.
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
| `failed` | its check or script failed before you finished its row: do the `VERDICT FAIL` or `SCRIPT FAILED` row of the step again (for a check, work out `<attempt>` first) |
| `rejected` | a gate answer sent the run back before you finished its row: do the row of the answer that `GATE <key> <answer>` shows again; if you no longer have their comment, ask the user for it |
| `blocked` | the run halted here (`HALTED <key> <reason>` says why): tell the user the reason and ask as "Halt" says |

## Halt

To halt at a step: `fb.sh halt $RUN <key> "<reason>"`, tell the user the reason, and ask: retry or abandon? Wait for the answer.
- Retry: if the step ran out of tries (`EXHAUSTED`), first run `fb.sh reset-loop $RUN <loop>` for its loop (see Loops). Then do the step again; for a loop's row, do the row again from its `fb.sh attempt`, with the same feedback.
- Abandon: `fb.sh abandon $RUN "<their reason>"`, then say `WORKFLOW build HALTED abandoned` and go back to the skill that called you.
- No answer now: stop (say `WORKFLOW build HALTED <reason>` first). Running /ship again resumes the run.

## Run files

| Artifact | Path | Written by |
|---|---|---|
| test-suite | `.work/runs/$RUN/tests.md` | "Write tests" (tests) |
| note | `.work/runs/$RUN/notes/write-tests-1.md` | "Write tests" (note) |
| diff | `.work/runs/$RUN/changes/<n>.diff` | "Implement" (change) |
| report | `.work/runs/$RUN/reports/run-tests-<attempt>.md` | "Tests pass?" (fail) |

`<n>` is the item number of a step that runs once per item (1, 2, …). `<attempt>` is worked out by the step that writes the file.

## Start

"Start build": this workflow is run by "Build" in "Spec to tested change". Its inputs are already written: plan in `.work/runs/$RUN/plan.md`; tasks in `.work/runs/$RUN/tasks.md`.
If you were given a `Retry <k>/<max> · loop <loop>` line, add it to the prompt of every agent you dispatch in this pass.

## Stage 1 · Write tests

### Write tests · Agent step (agent `test-designer`)

Key `build.write-tests` · reads `.work/runs/$RUN/plan.md` · writes `.work/runs/$RUN/tests.md`, `.work/runs/$RUN/notes/write-tests-1.md`.

1. `fb.sh step $RUN build.write-tests start`
2. Dispatch the `test-designer` agent (Agent tool, name `write-tests`) with the prompt `Run $RUN. Job: .claude/flowbench/jobs/build/write-tests.md`.
3. Act on its last line:

| Last line | Do |
|---|---|
| `REPORT write-tests DONE` | `fb.sh step $RUN build.write-tests done`, then go on |
| `REPORT write-tests BLOCKED <reason>` | halt: `fb.sh halt $RUN build.write-tests "<reason>"`, then ask the user as "Halt" says |
| anything else | SendMessage it once: "End with your REPORT line.", then wait for its next REPORT line. If that has none either, treat it as BLOCKED |

It may leave notes for "Implement" in the run channel; "Implement" reads them when it starts. You need not relay them.

## Stage 2 · Implement

### Implement · Agent step (agent `owner`, one per item, each in its own git worktree)

Key `build.implement` · reads `.work/runs/$RUN/tasks.md`, `.work/runs/$RUN/notes/write-tests-1.md` · writes `.work/runs/$RUN/changes/<n>.diff` (one per item).

1. `fb.sh step $RUN build.implement start`
2. `fb.sh commit $RUN "build: before Implement"`. Worktrees start from the last commit, so this lets the agents see every file written so far. Go on after `COMMITTED <sha>` or `NOTHING TO COMMIT`.
3. Read the items in `.work/runs/$RUN/tasks.md`: each line that matches the regular expression `^- T[0-9]+:` is one item; no other line is an item. Number them 1, 2, … in file order. Skip each `<n>` that `fb.sh state $RUN` lists as `STEP build.implement.<n> done`.
4. For each item `<n>`, dispatch the `owner` agent (Agent tool, name `implement-<n>`) with the prompt `Run $RUN. Job: .claude/flowbench/jobs/build/implement.md. Item <n>: <the item's line>`.
   At most 3 at once: dispatch a batch of up to 3 in one message, wait for all of its reports, then the next batch.
5. Act on each instance's last line:

| Last line | Do |
|---|---|
| `REPORT implement-<n> DONE branch=<branch>` | `fb.sh step $RUN build.implement.<n> done "branch=<branch>"` |
| `REPORT implement-<n> DONE` without `branch=` | SendMessage it once: "Commit your change on your branch and report again with branch=<your branch>.", then wait for its next REPORT line |
| `REPORT implement-<n> BLOCKED <reason>` | halt: `fb.sh halt $RUN build.implement "<reason>"`, then ask the user as "Halt" says |
| anything else | SendMessage it once: "End with your REPORT line.", then wait for its next REPORT line. If that has none either, treat it as BLOCKED |

6. When every item has reported DONE, bring the work onto the run branch: `fb.sh integrate $RUN <branch> …` with the branch of every item, in item order. An item done in an earlier session has its branch in `.work/runs/$RUN/log.md`: the last `branch=` recorded for `build.implement.<n>`. Its last line decides:

| Last line | Do |
|---|---|
| `INTEGRATE OK <count>` | `fb.sh step $RUN build.implement done`, then go on |
| `INTEGRATE FAILED <branch>` | halt: `fb.sh halt $RUN build.implement "<branch> conflicts with the run branch"`, then ask the user as "Halt" says. On retry (the user may resolve the conflict first), run the integrate line again |

## Stage 3 · Tests pass?

### Tests pass? · Script · pass/fail (script `run-tests`)

Key `build.run-tests` · reads `.work/runs/$RUN/changes/<n>.diff` (one per item).

1. Work out `<attempt>`: 1 + the count on the line `LOOP build.n7 <count>` that `fb.sh state $RUN` prints (1 when there is no such line).
2. Run `fb.sh check $RUN build.run-tests --timeout 900 run-tests .work/runs/$RUN/reports/run-tests-<attempt>.md` (it records the step). Runs the repository's test command; exit 0 when the tests pass.
3. Its last line is the verdict; never judge the output yourself:

| Verdict | Do |
|---|---|
| `VERDICT PASS build.run-tests` | go on with "Build done" |
| `VERDICT FAIL build.run-tests exit=<code>` | `fb.sh attempt $RUN build.n7 3 --feedback-from reports/run-tests-<attempt>.md build.implement build.run-tests`. On `ATTEMPT <k>/3`: go back to Stage 2 ("Implement") and add the line `Retry <k>/3 · loop build.n7` to its prompt. On `EXHAUSTED 3/3`: halt: `fb.sh halt $RUN build.run-tests "sent back 3 times"`, then ask the user as "Halt" says. |

## Stage 4 · Build done

### Build done · End (success)

Key `build.finish` · reads `.work/runs/$RUN/changes/<n>.diff` (one per item), `.work/runs/$RUN/tests.md`.

1. `fb.sh step $RUN build.finish done`
2. Say `WORKFLOW build DONE` and go back to the skill that called you; carry on there.

## Loops

| Loop | From | Back to | At most | When exhausted |
|---|---|---|---|---|
| `build.n7` | "Tests pass?" (fail) | "Implement" | 3 times | halt and ask the user |
