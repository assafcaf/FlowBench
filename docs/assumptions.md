# Assumptions register

This page lists every choice the code makes that neither the workflow nor a contract decides. Each one has a reason and an owner who approves it, as rule R10 of the engineering standard requires. It starts with the engine (`packages/engine`).

**Status:**
- **Proposed** is waiting for assaf.
- **Approved** and **Rejected** are assaf's decisions.
- **Changed** means the old behaviour was a shortcut and the code now does what the row says.

## Policy defaults (a workflow can set these in its plan)

| # | What the engine does | Why | Status |
|---|---|---|---|
| E1 | When a workflow sets no `checkTries`, a failed output check goes back to the agent **2** times. The third failure halts the step. | Two tries let an agent fix a real mistake. More tries tend to repeat the same failure. | Proposed |
| E2 | When a workflow sets no `sameAsks`, the step halts once the agent has ended the same way **3** times in a row. "The same way" means the same question, or the same missing outputs. So the person is asked twice, and the third time halts. | This stops a loop the person can't end by answering. | Proposed |

## Reading what an agent did

| # | What the engine does | Why | Status |
|---|---|---|---|
| E3 | **A turn "asks the person" when its text asks.** That means its last paragraph ends with "?", or it ends with a list of choices under a question, or one of its last three paragraphs holds a "?". | ACP has no signal that says "this turn is a question", so the engine reads the agent's own words and adds nothing to its prompt. The risk is that a rhetorical "?" is read as a question. **The alternative:** a workflow declares a question output, such as a file the agent writes, and the engine reads only that. | Proposed. This is the most important one to decide. |
| E4 | **An output is missing** when the file is absent after the turn, or unchanged since before the turn. | A step's output is new work. A file left as it was isn't this try's work. | Proposed |
| E5 | A try that a loop sent back, and that doesn't ask anything, may keep its earlier output unchanged. | A reviewer's loop can find nothing to change. Calling that "missing" would make the agent change something for no reason. | Proposed |
| E6 | Repetition is counted per instance and per cause. The cause is the set of missing outputs when outputs are missing, even when the agent words its question differently each time. It is the question's text only when every output is there. | Before this was fixed, rewording made the count start again, so a step could ask forever. The test suite found it (S07). | Changed |
| E7 | A turn whose stop reason is not `end_turn` (refusal, `max_tokens`, `max_turn_requests`, or any other) halts the step and names the reason. | These are the ACP stop reasons where the agent didn't finish. Going on would act on unfinished work. | Proposed |

## Runs and scopes

| # | What the engine does | Why | Status |
|---|---|---|---|
| E8 | A nested workflow succeeded when it ended `done` or `success`, ignoring case. Any other result halts its block. | These are the plan's result words for success. The others (`failure`, `cancelled`, `halted`) mean the block did not do its job. | Proposed |
| E9 | A workflow whose stages all finished without reaching an End ends `done`. | That workflow did everything it defines. | Proposed |
| E10 | Merging work that conflicts halts the step and names the files. Retry does the work again from the run branch as it is now. | The workflow decides how to avoid conflicts. The engine never redoes work by itself. | Approved (principle of 2026-12-02) |
| E11 | After a crash or a Resume, an interrupted turn starts a **fresh** session from its brief. What it wrote stays. | Half a turn can't be continued reliably. A fresh session from the brief is the step as defined. | Proposed |
| E12 | The run keeps **its own copy** of the plan it started with. | A caller that changes its own plan object must never change a run in flight. The test suite found the aliasing. | Changed |

## Text the engine fills in

| # | What the engine does | Why | Status |
|---|---|---|---|
| E13 | In a step that isn't per item, `{item}` reads `1`. Outside a copy, `{copy}` reads `1`. | A step that isn't per item is one item. Paths stay the same shape either way. | Proposed |
| E14 | A copy's own item list goes in `.work/runs/<run>/copies/<copy>/`. | This is the platform's run folder, inside the run's checkout. | Proposed |
| E15 | The commit made before a step is named `<workflow>: before <step>`. | It tells a reader of the history where each step began. | Proposed |
| E16 | A required repository value that is missing or empty halts the step before any work starts. | Working without it would act on a brief with a hole in it. | Proposed |
| E17 | A `{param:x}` placeholder whose value nobody set, and which the brief marks optional, is removed. A required one is E16. | The brief marks the value optional, so leaving it out is what the workflow said. | Proposed |

## Bounds (rule R5)

| # | Bound | What happens at it | Status |
|---|---|---|---|
| B1 | One pump takes at most 10,000 actions before handing work to the workers. | Reaching it is a fault. The run is marked faulted with the last action taken. It never stops silently. | Changed (it stopped silently before) |
| B2 | A group of copies or items with `max` below 1 | It is refused when the plan is built, not treated as 1. | Changed (it was treated as 1 silently before) |

## Test kit and service tests (`packages/testkit`, `tests/services`)

These are choices the tests make where no contract decides yet. A service that answers differently fails its suite, so each one needs a decision before that service is built.

| # | What the tests assume | Why | Status |
|---|---|---|---|
| T1 | The workflow generator writes its own small types (`gen/types.ts`), not the schema package's. | The schema package is not under the standard yet. The compiler proves every generated file, so a type drift shows as a compile failure, not a silent pass. | Proposed |
| T2 | The test kit reaches the compiler (`@flowbench/core`) at run time and proves its run plan with `checkRunPlan` before any test reads it. | Core is not under the standard yet. The contract is the boundary, so a plan the contract refuses fails loudly. | Proposed |
| T3 | The oracle reads four fields of a workflow file (workflow ids, step ids and kinds, connections with their ports), proven by its own schema. Other fields are kept and ignored. | The oracle needs only these to check order and fidelity, and must not trust a type asserted after `JSON.parse`. | Proposed |
| T4 | A service writes structured log lines with `time` (ISO 8601) and `level` (`debug`, `info`, `warn` or `error`). | The services doc asks for structured logs but names no fields. Tests need names to check them. | Proposed |
| T5 | A gateway client can read a run's events after `since` with `wait`, which answers only when there is at least one new event (a long poll). | Tests wait on the service's own signal, never on a timer (R8). A live stream offers the same, so the gateway can offer either. | Proposed |
| T6 | A script step's `timeout` is in seconds. | The contract says only "a positive whole number". The tests use 1. If it is milliseconds, the time-limit test can kill the script before it starts, and it fails by timeout. | Proposed |
| T7 | A worker's answer is proven with `checkResult` before a test reads it. A result outside the contract fails the test, even when the field the test reads is right. | The engine refuses such a result too (it is the worker's fault), so a worker that passes here cannot be refused there. | Proposed |
| T8 | A process is known to be gone when the write end of a named pipe it held reaches its end. The kernel closes a process's files when it exits. | It replaces "wait 4.5 seconds and check a file" with a signal (R8). A process that outlives its kill makes the test fail by its own timeout. | Changed (the tests waited on time before) |
