# The run view (`@flowbench/run-view`)

The web app draws a run's page from the shapes in `packages/schema/src/runs.ts`: `RunSummary`, `RunView` (with `StepRow`, `Lane`, `NeedsItem`, `CopySet`) and `TranscriptLine`. Those shapes used to come from the old orchestrator in `packages/studio/src/runs`, which read `fb.sh`'s `log.md`. The engine (`docs/engine-spec.md`) records a run as an append-only list of events instead, and a client gets those events from the Gateway (`GET /v1/runs/<id>/events`). This package turns them into the same shapes, so the run page keeps its behaviour.

Code: `packages/run-view`. It meets `docs/engineering-standard.md`. Its choices where neither the engine nor the old page decides are assumptions V1–V12 in `docs/assumptions.md`.

## What it takes and what it gives

| | |
|---|---|
| **Input** | The run's events, one at a time, in seq order from 1: `RunFold.apply(line: unknown)`. |
| **Output** | `RunFold.view(): { run: RunView; lines: TranscriptLine[] }` and `RunFold.summary(): RunSummary`, worked out afresh on each call, never kept. |
| **Options** | `viewer`: the person reading; their own answers read `by: 'you'`. `limits`: lower bounds than `VIEW_LIMITS` (tests use them). |
| **Faults** | `RunViewFault` with a `code`: `invalid`, `gap`, `repeat`, `unplaceable`, `bound`, `broken`. |
| **Helpers** | `haltItemId(seq, inst)` and `haltInstOf(id)`: a halt item's id, and the instance the engine's `retry` command needs. `HALT_RETRY`, `HALT_ABANDON`, `REPLY`: the answer ids. `statusOf`: an instance's row status. |

It is pure (rule R7): no clock, no randomness, no I/O. The same events always give the same view.

It runs the engine's own fold (`@flowbench/engine` `apply`) underneath. Where a step is, what is asked, what has expired and how often a loop went back are decided by the code that decides them for the engine. This package keeps only what the engine's state doesn't: when things happened, what the agents said, the lanes, the passes of copies, and the items after they are answered.

## Identity: engine ids to the schema's keys

| Engine | Schema key | Example |
|---|---|---|
| Instance `<scope>:<step>` in a scope outside any copy | `<workflow>.<step>`, where `<workflow>` is the scope's workflow | `main:design` → `main.design`; `main/build:spec` → `inner.spec` |
| Item or copy `<scope>:<step>#<n>` | `<workflow>.<step>.<n>` | `main:write#2` → `main.write.2` |
| Instance in a copy (scope `…/<block>#<n>`, or inside one) | `<workflow>.<copy>.<step>[.<n>]`, where `<copy>` is the copy's full id from `ScopeOpened.copy.id` (`2`, `2-1`) | `main/each#2:write` → `one.2.write` |
| A copy's own rows (`CopyRow.steps`) | `<workflow>.<step>`, "as if it ran alone" | `one.write` |
| A copy's id in `CopyRow.id` | its number within its block (`2`), as the old page had it | |
| A lane | `e-<key>#<attempt>` | `e-main.design#2` |
| A gate, question or permission item | the engine's own item id | `ask74` |
| A halt item | `halt:<seq>:<instance>` (`haltItemId`) | `halt:31:main:tests` |

The keys are the ones `apps/web/src/runs/copies.ts` (`unscope`) and the run graph read.

## Rules

| Rule | What holds | Tests | Not tested because |
|---|---|---|---|
| RV1 | Every line is proven by `checkEvent` before it is folded (R4), and RunStarted's plan by `checkRunPlan`. A line that fails is refused as `invalid`, and the view is as it was. | `packages/run-view/test/fold.test.ts` › RV1: a line that breaks the contract is refused as invalid, and the view goes on; `packages/run-view/test/fold.test.ts` › RV1: a RunStarted whose plan breaks the plan contract is refused as invalid | — |
| RV2 | Events come in seq order, 1, 2, 3 …. A skipped seq is a `gap` fault naming the missing one; a seq again or back is a `repeat` fault. Neither changes the view. | `packages/run-view/test/fold.test.ts` › RV2: a gap is refused as a gap, naming the missing seq; `packages/run-view/test/fold.test.ts` › RV2: a repeat is refused as a repeat, and the view is as it was | — |
| RV3 | An event the engine's fold cannot place (an answer to nothing asked, a step the plan lacks, a log that does not start with RunStarted) is an `unplaceable` fault. The fold is then half folded, so every later `apply`, `view` and `summary` is refused as `broken`. | `packages/run-view/test/fold.test.ts` › RV3: an answer to nothing asked is unplaceable; `packages/run-view/test/fold.test.ts` › RV3: a log that does not start with RunStarted is unplaceable; `packages/run-view/test/fold.test.ts` › RV3: a fault outside the engine fold | — |
| RV4 | Every list the view keeps is bounded (`VIEW_LIMITS`, V1–V7): events, transcript lines, lanes, items, remembered places, passes, turns per lane. Reaching one is a `bound` fault naming the list. | `packages/run-view/test/fold.test.ts` › RV4: the bounds are whole numbers no higher than VIEW_LIMITS; `packages/run-view/test/fold.test.ts` › RV4: events, transcript lines and remembered places each have a bound; `packages/run-view/test/fold.test.ts` › RV4: items, turns and passes each have a bound | — |
| RV5 | The summary names what RunStarted pinned: `rid` = `runId`; `project`; `version`; `workflowId` = the root workflow, `workflow` = its name; `harnessHash` = `harness`; `branch` = `place.branch`; `folder` and `folderName` = `place.repo`; `command` = `/` + the plan entry of the root workflow, or `''`; `request` = the first input with words, `title` = its first line; `startedAt` = RunStarted's time; `driver: 'engine'`. | `packages/run-view/test/run.test.ts` › RV5: ids, project, version, workflow, harness, place, command and title come from RunStarted; `packages/run-view/test/run.test.ts` › RV5: a plan with no entry for its workflow has no command | — |
| RV6 | The state, first match wins: a fault → `failed` with its why as the note; RunEnded → `failed` when its result says failure or cancelled (V8), else `done`; stopped → `stopped`; an open item → `needs-you`; else `running`. A finished run has `endedAt`, no `current` and `open: 0`. | `packages/run-view/test/run.test.ts` › RV6: done when the run ended well; `packages/run-view/test/run.test.ts` › RV6: failed when the root ended with a failure result; `packages/run-view/test/run.test.ts` › RV6: a fault fails the run, with the fault as its note; `packages/run-view/test/run.test.ts` › RV6: running while it works, needs-you while something waits on the person, stopped after Stop | — |
| RV7 | While a halt is open, its why is the run's note (the newest open halt). `current` is the name of the first row with status `start`. | `packages/run-view/test/run.test.ts` › RV7: a failed script halts its step: blocked, a halt item, the why as the note, its lane failed | — |
| RV8 | Tokens are summed over every turn: a finished turn counts its result's tokens, a turn under way (or given up) its last usage report. `total` counts cache reads and writes too. No reports, no tokens. | `packages/run-view/test/run.test.ts` › RV8: finished turns count their result, a turn under way its usage so far; `packages/run-view/test/run.test.ts` › RV8: a run whose harness reports no tokens has none; `packages/run-view/test/words.test.ts` › RV8: cache reads and writes are summed apart and counted in the total | — |
| RV9 | One row per step, workflow by workflow in stage order, keyed `<workflow>.<step>`; a nested workflow run in place is indented under its block (each workflow once, V9). A trigger is done when its scope opened. A step not reached has no status. | `packages/run-view/test/run.test.ts` › RV9: rows follow the stages; `packages/run-view/test/run.test.ts` › RV9: before a step is reached its row has no status | — |
| RV10 | A row's status: `start` while ready, waiting for a place, working, stopped or waiting on the person; `done`; `skip` (StepSkipped, Jumped); `blocked` when halted; `failed` when a script or check failed and its route went on; `rejected` for a gate whose answer sent the run back, with its decision, until it is reached again. `waiting` while it waits on the person or is halted. | `packages/run-view/test/run.test.ts` › RV10: start while it works, done, skip for a branch not taken, failed for a check that failed and went on; `packages/run-view/test/run.test.ts` › RV10: a gate whose answer sent the run back is rejected | — |
| RV11 | `startedAt` is when the instance was made ready (or first named), `endedAt` when it was done, skipped or halted, shown only once it is not `start`. | `packages/run-view/test/words.test.ts` › RV11: startedAt when it was made ready, endedAt when it was done | — |
| RV12 | A loop that went back puts `tries: {k: count, max, loop: <plan loop key>}` on the step it went back to, shown until that step is done again; a reset of the step clears it. | `packages/run-view/test/run.test.ts` › RV12: tries {k, max, loop} on the target until it is done again; `packages/run-view/test/run.test.ts` › RV21: a halt whose step a loop reset expires | — |
| RV13 | A gate's row carries its decision and comment from the answer. | `packages/run-view/test/run.test.ts` › RV13: decision and comment from the answer | — |
| RV14 | A row's `outputs` are its agent's brief outputs (or a script's stdout file) with `{run}`, `{item}` and `{copy}` filled; an item lists its own `{item}` files, the step the shared ones; a path still holding a placeholder is left out. | `packages/run-view/test/words.test.ts` › RV14: {run}, {item} and {copy} are filled; `packages/run-view/test/run.test.ts` › RV15: <key>.<n> rows of kind item | — |
| RV15 | Each item of a step run per item, and each copy of a copies block, is a row `<key>.<n>` of kind `item` at depth + 1, named `<step> · <item>` (the item without its list marker, at most 60 characters). | `packages/run-view/test/run.test.ts` › RV15: <key>.<n> rows of kind item, named by their item, each with its own outputs | — |
| RV16 | A copies block has a `CopySet` (`key`, nested `workflow`). Each time the block is made ready a pass starts. A live pass shows its copies as they are; a pass the block's reset left behind keeps its copies as they were at the reset. A copy's label and title come from its item line; its rows are keyed as if it ran alone; a copy with a halted step is `blocked`, and so is the block when every open copy is. | `packages/run-view/test/golden.test.ts` › RV16: the copies of a pass; `packages/run-view/test/golden.test.ts` › RV16: a loop that runs the block again starts a new pass; `packages/run-view/test/golden.test.ts` › RV16: a copy whose step halted is blocked; `packages/run-view/test/words.test.ts` › RV16: an item with an id gives label and title | — |
| RV17 | A lane per try (attempt) of an instance that runs a turn or a script: `who` = the agent or script, `title` = the item or the script's arguments, `copy` inside a copy, `tools` and `now` from tool reports, `plan` from the last plan report, `context` from usage, `result` = the turn's error or the first line of its last message, or `passed`/`failed`. State: `waiting` while its step asks the person, `running` while its try is at work, `failed` when halted or its effect or script failed, else `done`. | `packages/run-view/test/run.test.ts` › RV17: who, state, tools, now, result, plan, tokens and context of an agent lane; `packages/run-view/test/run.test.ts` › RV17: a loop back gives the step a new lane | — |
| RV18 | The transcript: consecutive text chunks of one turn are one `text` line (thoughts likewise one `thought` line); each tool report is a `tool` line; notices are `notice` lines; Messaged is a `you` line in the lane of the agent it went to; MessageNotTaken, Stop, Resume, the run's end and a fault are notices; the engine's moves are `milestone` lines (`step` start/done/failed/skip/rejected, `wait`, `gate`, `halt`, `attempt`, `retry`, `commit`, `integrate` with `ok`). | `packages/run-view/test/run.test.ts` › RV18: chunks of one message merge into one line; `packages/run-view/test/run.test.ts` › RV18: what the person sends is a you line; `packages/run-view/test/run.test.ts` › RV18: commits and merges are milestones | — |
| RV19 | A gate asked is a `gate` item: the question, `asks` = the plan's `ask`, `show` named apart by their folders, one answer per plan answer, labelled (`needs-work` → "Needs work"), `needsComment` where the plan asks a comment, and `consequence` from its route and the loop's count. The answer is recorded with its label and comment, `by: 'you'` when the viewer gave it. | `packages/run-view/test/run.test.ts` › RV19: labels, comments, consequences from the loop count; `packages/run-view/test/run.test.ts` › RV19: a loop out of tries that jumps on says where; `packages/run-view/test/words.test.ts` › RV19: an answer reads as a label | — |
| RV20 | An agent's question is a `question` item: its words, `asks` = the agent, its `lane`, one answer `reply` ("Send", needs a comment). The answer is recorded as `reply` with the person's words as the comment. | `packages/run-view/test/run.test.ts` › RV20: its words as the question, its lane, one Send answer | — |
| RV21 | A halt is a `halt` item: the why as the question, asked by "the run", answers Retry ("Runs <step> again", or "Back to <step> · n more tries" for a loop out of tries) and Abandon… (needs a reason). RetryPressed answers it (`retry`, the note as comment). A halt whose step a loop, jump or skip moved on expires. | `packages/run-view/test/run.test.ts` › RV7: a failed script halts its step; `packages/run-view/test/run.test.ts` › RV21: a loop out of tries halts; `packages/run-view/test/run.test.ts` › RV21: a halt whose step a loop reset expires; `packages/run-view/test/fold.test.ts` › RV21: haltInstOf reads back what haltItemId wrote | — |
| RV22 | A permission inside a turn is a `permission` item: "Allow <title>?", the tool, its options with their kinds, `asks` = the agent, its lane. It expires when the engine says nobody can answer it (its turn ended, failed, stopped or was given up). | `packages/run-view/test/run.test.ts` › RV22: its options, the tool, its lane; `packages/run-view/test/run.test.ts` › RV22: unanswered when its turn ends (here: Stop), it expires | — |
| RV23 | Items come open first, then newest first; `open` counts the open ones. | `packages/run-view/test/run.test.ts` › RV23: the open item comes before answered and expired ones | — |
| RV24 | `answersNow` while the run is neither finished nor stopped and a turn is under way. | `packages/run-view/test/golden.test.ts` › RV24: answersNow while a turn is under way | — |
| RV25 | The view is a pure fold: the same events give the same view, and what it hands out is a copy that changes nothing inside. | `packages/run-view/test/golden.test.ts` › RV25: the same events give the same view | — |
| RV26 | Whole runs of every golden plan (`fixtures/pad-like`, `examples/dogfood/*`) on the real engine fold at every event and end `done`, every item answered or expired, every lane finished. | `packages/run-view/test/golden.test.ts` › RV26: | — |

## Failure modes of its one input, the events

| Case | What happens | Test |
|---|---|---|
| Missing (a seq skipped) | `gap` fault naming the missing seq; the view is as it was, so the client can fetch from that seq again. | RV2 |
| Malformed | `invalid` fault; the view is as it was. | RV1 |
| Duplicated (the same seq again) | `repeat` fault; the view is as it was, so a client that reconnects can skip what it has. | RV2 |
| Out of order (an older seq) | `repeat` fault, as a duplicate. | RV2 |
| Late (an effect's answer after the effect was given up) | Folded as the engine folds it: not recorded, and no lane changes. | RV22 (Resume gives up the turn) |
| Impossible (the engine's fold cannot place it) | `unplaceable`, then `broken` for everything after it: the client must start a new fold from seq 1. | RV3 |
| Too many | `bound`, naming the list. | RV4 |

## What the schema asks that the engine's events cannot give

These stay empty or are filled by convention. The UI owner decides each (they are also the open items in the report of the change that added this package).

| Field | What the view does | Why |
|---|---|---|
| `RunState 'abandoned'`, the abandon reason | Never set. The halt item still offers Abandon… | The engine has no abandon command or event (S02 in `tests/scenarios/TRACE.md`). |
| `RunSummary.restartOf`, `restartedAs`, `continues`, `continuedAs`, `n` | Not set. | RunStarted carries none of them (S14). |
| `RunSummary.costUsd` | Not set. | Turns report tokens, not money. |
| `RunSummary.dir`, `folder` as an absolute path | `folder` and `folderName` are the repository's name (`place.repo`); `dir` is not set. | The engine names the repository as the Repos service does, not a path on a machine. |
| `RunView.files` | Always `[]`. | No event lists the run's files; a Gateway or Repos query must. |
| `StepRow.made` | Not set. | A turn's result has the outputs' hashes, but by the worker's paths; matching them to the row's paths is not specified. |
| `NeedsItem.answered.by` for a halt | Always `elsewhere`. | RetryPressed has no `by`. |
| `NeedsItem.tool.kind` | Not set. | The permission report has no tool kind (only its options have kinds). |
| `Lane.tally`, `Lane.parent` | Not set. | No progress report counts tests; copies have no runner agent in the engine. |
| `TranscriptLine.opens`, `by` | Not set. | No orchestrator: each agent step is its own lane. |
| A gate answer's consequence for a `go` route | Not set. | The plan's `go` route names no step: the run goes on to the next stage. |
| Two blocks running the same nested workflow in place | The second one's rows are not drawn (V9). | Both would have the same keys `<workflow>.<step>`. |
| The events the brief listed but `engine/1` doesn't have: `Cancelled`, `InstanceCarried`, `MessageDelivered`, `MessageDropped` | — | Not in `packages/contracts/src/engine.ts`; when they are, the fold refuses them as `invalid` until this package learns them. |
