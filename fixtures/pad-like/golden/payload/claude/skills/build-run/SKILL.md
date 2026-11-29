---
name: build-run
description: Orchestrator of the FlowBench workflow "Build". Called by a parent orchestrator with a run id; not for direct use.
user-invocable: false
---
# Orchestrator: Build

Write the tests, build each task with its own owner, and loop until the tests pass.

You are the orchestrator of "Build". You never do a step's work yourself: you dispatch agents, run scripts through `fb.sh`, ask the user at gates, and record every move with `fb.sh`.

## How to run this workflow

- You were given a run id. `$RUN` below stands for it: write the id itself in every command (each Bash call is a new shell).
- `fb.sh` is short for `bash .claude/flowbench/bin/fb.sh`. Run it exactly as written; never edit files under `.work/runs/` by hand.
- First run `fb.sh state $RUN`. Skip every step it lists as `STEP <key> done` or `STEP <key> skip`; run a step listed as `start` again.
- Go stage by stage, in order. The steps of one stage do not depend on each other: start them in one message.
- An agent ends with one REPORT line. Act on it as its step says.
- Never decide a Gate yourself. Never change what an agent or a script wrote: send the work back through its loop instead.
- A loop counts with `fb.sh attempt`, which also clears the state of the steps it re-runs. Trust its `ATTEMPT` / `EXHAUSTED` line, not your own count.
- To halt: `fb.sh halt $RUN <key> "<reason>"`, tell the user why, and stop. Then say `WORKFLOW build HALTED <reason>`.

## Run files

| Artifact | Path | Written by |
|---|---|---|
| test-suite | `.work/runs/$RUN/tests.md` | "Write tests" (tests) |
| diff | `.work/runs/$RUN/changes/<n>.diff` | "Implement" (change) |
| note | `.work/runs/$RUN/notes/implement-<n>.md` | "Implement" (question) |
| report | `.work/runs/$RUN/reports/run-tests-<attempt>.md` | "Tests pass?" (fail) |

`<n>` is the item number of a step that runs once per item (1, 2, …). `<attempt>` is 1 the first time a step runs, and k+1 after `ATTEMPT <k>/…` sent the run back to it.

## Start

"Start build": this workflow is run by "Build" in "Spec to tested change". Its inputs are already written: plan in `.work/runs/$RUN/plan.md`; tasks in `.work/runs/$RUN/tasks.md`.
If you were given a `Retry <k>/<max>: <feedback>` line, add it to the prompt of every agent you dispatch in this pass.

## Stage 1 · Write tests + Implement

Start these 2 steps in one message: "Write tests", "Implement". Go on to the next stage when all of them are done.

### Write tests · Agent step (agent `test-designer`)

Key `build.write-tests` · reads `.work/runs/$RUN/plan.md`, `.work/runs/$RUN/notes/implement-<n>.md` (one per item) · writes `.work/runs/$RUN/tests.md`.

1. `fb.sh step $RUN build.write-tests start`
2. Dispatch the `test-designer` agent (Agent tool, name `write-tests`) with the prompt `Run $RUN. Job: .claude/flowbench/jobs/build/write-tests.md`.
3. Act on its last line:

| Last line | Do |
|---|---|
| `REPORT write-tests DONE` | `fb.sh step $RUN build.write-tests done`, then go on |
| `REPORT write-tests BLOCKED <reason>` | `fb.sh halt $RUN build.write-tests "<reason>"`, tell the user the reason and stop |
| anything else | send `write-tests` one SendMessage: "End with your REPORT line." If it still has none, treat it as BLOCKED |

### Implement · Agent step (agent `owner`, one per item)

Key `build.implement` · reads `.work/runs/$RUN/tasks.md` · writes `.work/runs/$RUN/changes/<n>.diff` (one per item), `.work/runs/$RUN/notes/implement-<n>.md` (one per item).

1. `fb.sh step $RUN build.implement start`
2. Read the items in `.work/runs/$RUN/tasks.md`: one item per list line (`- ` or `1. `), or per element of a JSON array. Number them 1, 2, … in order. Skip each `<n>` that `fb.sh state` lists as `STEP build.implement.<n> done`.
3. For each item `<n>`, dispatch the `owner` agent (Agent tool, name `implement-<n>`) with the prompt `Run $RUN. Job: .claude/flowbench/jobs/build/implement.md. Item <n>: <the item's text>`.
   At most 3 at once: dispatch a batch of up to 3 in one message, wait for all of its reports, then the next batch.
4. Act on each instance's last line:

| Last line | Do |
|---|---|
| `REPORT implement-<n> DONE` | `fb.sh step $RUN build.implement.<n> done` |
| `REPORT implement-<n> BLOCKED <reason>` | `fb.sh halt $RUN build.implement "<reason>"`, tell the user the reason and stop |
| anything else | send `implement-<n>` one SendMessage: "End with your REPORT line." If it still has none, treat it as BLOCKED |

5. When every item has reported DONE, run `fb.sh step $RUN build.implement done` and go on.

While it runs, `implement-<n>` may message "Write tests" (SendMessage plus the run channel). You need not relay these notes.

## Stage 2 · Tests pass?

### Tests pass? · Script · pass/fail (script `run-tests`)

Key `build.run-tests` · reads `.work/runs/$RUN/changes/<n>.diff` (one per item).

1. Run `fb.sh check $RUN build.run-tests --timeout 900 -- bash .claude/flowbench/scripts/run-tests.sh .work/runs/$RUN/reports/run-tests-<attempt>.md` (it records the step). Runs the repository's test command; exit 0 when the tests pass.
2. Its last line is the verdict; never judge the output yourself:

| Verdict | Do |
|---|---|
| `VERDICT PASS build.run-tests` | go on with "Build done" |
| `VERDICT FAIL build.run-tests exit=<code>` | `fb.sh attempt $RUN build.n7 3 build.implement build.run-tests`. On `ATTEMPT <k>/3`: go back to Stage 1 ("Implement") and add `Retry <k>/3: .work/runs/$RUN/reports/run-tests-<attempt>.md` to its prompt. On `EXHAUSTED 3/3`: `fb.sh halt $RUN build.run-tests "sent back 3 times"`, tell the user and stop. |

## Stage 3 · Build done

### Build done · End (success)

Key `build.finish` · reads `.work/runs/$RUN/changes/<n>.diff` (one per item), `.work/runs/$RUN/tests.md`.

1. `fb.sh step $RUN build.finish done`
2. Say `WORKFLOW build DONE` and go back to the skill that called you; carry on there.

## Loops

| Loop | From | Back to | At most | When exhausted |
|---|---|---|---|---|
| `build.n7` | "Tests pass?" (fail) | "Implement" | 3 times | halt and ask the user |
