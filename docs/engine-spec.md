# The run engine (`engine/1`)

The engine runs a workflow exactly as its run plan defines it. It does not retry, redo, reorder or skip anything the workflow did not ask for. The design is explained in the engine and services docs. This file is the contract the code and its tests hold to.

Code: `packages/contracts` (the API) and `packages/engine` (the engine). The engine meets `docs/engineering-standard.md`. Every choice it makes that the workflow doesn't decide is listed in `docs/assumptions.md`.

## 0. What the engine proves before it acts

| Input | Proven by | When it doesn't hold |
|---|---|---|
| The run plan | `checkRunPlan`: its shape, every reference, every bound (`PLAN_LIMITS`), no workflow that runs itself, and every placeholder in a field that may hold it (§8) | `start` is refused as `invalid` |
| What a start pins | Every required need bound once, no binding for nothing, a secret only where the plan declares a secret param and never also plain | `start` is refused as `invalid` |
| A command | Its contract schema (`StartRun`, `Answer`, `ResumeHalt`, `Message`) | Refused as `invalid` |
| Each log line read back | `checkEvent`, plus seq numbers 1, 2, 3 with no gaps, `RunStarted` first and only once, and its plan proven again | `EngineFault` on `open`, and nothing is folded |
| A worker's result | `checkResult`: the right shape, and the kind of the effect it answers | Recorded as `EffectFailed` ("broke its contract") |
| A worker's progress report | The `Progress` schema | Thrown back to the worker, and nothing is recorded |
| Each event the engine writes | `checkEvent` and the fold, **before** the store sees it (what is written is proven by the contract it is read back with) | `RunFaulted` is written instead, the run is closed and an `EngineFault` thrown |

The run keeps its own copy of the plan (E12). The engine reads no clock of its own, because time comes from `EngineOptions.now`. Every error outside a command goes to `EngineOptions.onError`, which is required.

## 1. One truth: the log

- A run is an append-only list of events. Each event carries a `seq` (1, 2, 3, … with no gaps) and a time.
- The run's state is `fold(log)` (`state.ts`). `apply` is the only code that changes state. It is pure: the same events always give the same state. An event the fold cannot place (an unknown instance, scope, effect or item; an answer given twice; a halt or an end while an effect is in flight; a seq out of order) is an `EngineFault`, never skipped. The one event it skips is an answer to an effect given up (by `Resumed`, or because its step was reset or skipped).
- `RunStarted` freezes everything the run is pinned to: the contract that wrote the log, the run plan, the project, the version hash and number, the harness's content hash, the place (repository, base commit, run branch), the harness laid over its checkout (`dress {hash, effects}`, ADR-0056), the capability bindings, inputs, plain params, and secrets by name only. Nothing is read from anywhere else later. Workers get the harness and the place with every effect (`WorkerCtx.pinned`) and prove they hold them before they act.
- **Writing:** a batch is proven and folded, then appended. A batch the store refuses closes the run (`Run.live` is false) and the error is reported; the run is opened again from its log, where that batch never is.
- Every reader (run page, terminal, MCP, Insights) reads the log or a fold of it. No reader keeps a copy of its own.

## 2. Identity (`ids.ts`, the only serializer)

| Thing | Form | Example |
|---|---|---|
| Root scope | workflow id | `main` |
| Nested block run in place | `<scope>/<step>` | `main/build` |
| Copy n of a block | `<scope>/<step>#<n>` | `main/build#2` |
| Instance (a step in a scope) | `<scope>:<step>` | `main/build#2:implement` |
| Item n of an item step | `<scope>:<step>#<n>` | `main:implement#3` |
| A copy's place in its group | `<scope>:<step>#<n>` | `main:build#2` |

A copy's own id is its numbers joined: `2`, then `2-1` for a copy inside a copy. That id fills `{copy}`.

## 3. Instance states

```
pending ──InstanceReady──▶ ready ──SlotTaken / EffectRequested──▶ working
ready ──WaitingForSlot──▶ waiting-slot ──SlotTaken──▶ working
working ──AskedPerson──▶ waiting-person ──Answered──▶ ready
working ──Halted──▶ halted ──HaltResumed (retry | continue)──▶ ready
working ──InstanceDone──▶ done
working ──Stopped──▶ stopped ──Resumed──▶ working
pending ──StepSkipped / Jumped──▶ skipped
ready / waiting-slot (join: first met, never begun) ──StepSkipped──▶ skipped
working / waiting-person / halted / stopped (join: first met, begun) ──Cancelled──▶ cancelled
any (reset by a loop) ──LoopWentBack──▶ pending
```

- Only the person moves an instance out of `waiting-person` or `halted`. A loop or a jump that resets it also counts.
- Asking the person or halting gives up the instance's place, so the next item or copy can start.
- **Places:** a place is given back implicitly when its instance is done, skipped, asks the person, halts, or is reset. Those events imply the release. `SlotGiven` is only for a copy that gives up its place while everything inside it waits on the person.
- **`join: first`:** once one item or copy is done, the others stop at once (assaf, 2026-12-02). One that never began (ready, or waiting for a place) is skipped. One that began (at work, waiting on the person, halted) is **cancelled**, its own outcome: not skipped, because it ran, and not failed, because nothing went wrong. Cancelling a copy cancels everything inside it. Its effects in flight are given up and their workers told to stop, so no new turn starts; its open questions expire; what it wrote stays on its branch. Only the done ones are merged or gathered. An item that Retry sends to be redone after a merge conflict runs even then.

## 4. The scheduler (`decide.ts`)

`decide(state)` returns the events of the next single action, or nothing. The runtime appends those events, folds them and asks again until nothing is left. Then it hands each new effect to a worker. When a worker answers, its result is appended and the loop starts over.

- **Stages:** stage 0 holds the triggers. Stages 1 and on run in order. Steps in one stage run side by side, and the next stage waits until all of them are done or skipped. A step an exhausted loop jumps to runs first, wherever its stage is.
- **Agent step:**
  1. Commit the run checkout, if the plan says so.
  2. Make a worktree, if the plan says so.
  3. Snapshot the outputs and the question file.
  4. Take a turn. The first turn starts a fresh session from the brief, then (on a try a loop sent back, unless its step keeps its session: **Loops**) the brief's `again` for that loop (engine/1.11, E24), plus any loop feedback and the note the person gave with Retry (held for that step's next fresh turn, whatever kind of halt it was, ADR-0051). The brief is the workflow's text with its placeholders filled (§8): the engine adds no words of its own. The item reaches the agent only where the brief names it (`{line}`, `{item}`, or a copy's own item file).
  5. Judge the turn. If the stop reason is not `end_turn`, or the turn ended with an error, the step halts. If the agent wrote its question file anew (E3), the person is asked, the file shown beside the agent's reply, and the answer goes into the same session. If not and outputs are missing (no file at the end of the turn; an empty file is written, E4; a file whose content did not change is delivered, ADR-0051 amendment 1, and the run page says it is unchanged), the step halts, naming them; Continue with a note goes on in the same session, Retry starts again from the brief. The engine never reads the reply for a "?". Then the checks run in order; a failed check sends its output back to the agent, and a failed check that printed nothing halts the step, naming the check.
  6. Save the work, if it ran in a worktree.
  7. Integrate the work (one instance), or mark it done (an item).
- **Items and copies:** at most `max` hold a place in their group at once. With `join: first`, once one is done, nothing new starts and whatever is already working finishes. A copy whose work all waits on the person gives up its place. It takes one again once something inside it can go on.
- **Item lists:** a list longer than `PLAN_LIMITS.items` halts its step, naming the limit (the `list` effect asks the worker for at most that many plus one). Retry reads it again.
- **Script and check steps:** pass and fail each follow their route. A route that halts on a pass says so: "<step> passed, and the workflow stops here". A script that fails halts. A check that fails follows its fail route. A loop to a step whose brief has an `again` for it names the report by path there and sends no feedback (E24). Otherwise the feedback is the report the script wrote, or else the last lines of its output.
- **Gate:** asks the person, then follows the route of the answer, with the comment as feedback. A comment is asked for only on an answer that sends the run back through a loop with a try left: out of tries, nothing goes back, so no words are asked for.
- **Loops:** a loop's counter is kept per scope. It starts again when the step it was sent from is reset by another loop, or when its scope is run again. So an inner loop gets its full tries on every pass of an outer one. A loop that goes back resets the steps the plan lists, plus the step that sent it back. A loop out of tries either halts or jumps to the step the plan names. Retry on a loop that ran out of tries gives one more try.
- **A loop's token budget (ADR-0069, FLOW-172):** a plan loop with `maxTokens` keeps what the steps it runs over spent (`loopSpent`, keyed like its counter): each ended turn's tokens (input + cache writes + output) count toward every loop whose `resets` hold the turn's step, in its own workflow and, through the block that opened its scope, in each workflow it is nested in (copies too). It starts again when an outer loop resets the loop's step, or its scope runs again; its own going back keeps it, and so does Retry (which sets the counter back to 1, not the spend). When it would send the work back, the loop goes back only with a try left and its spend under its budget; otherwise it is out, as when out of tries: it jumps, or halts (`kind: loop`) with `budget {spent, limit}` and the words "Spent 4,500 tokens against its budget of 4,000; no budget left". A gate asks for words only on an answer that would go back (`sendsBack` reads both bounds). Retry gives one more try, which the budget does not stop (the person chose to spend more); it is checked again when that try would go back. A loop with a budget may allow up to 100 tries (`PLAN_LIMITS.loopMax`). A plan with no budget, and a log written before, run as before. The halt keeps `budget` in the fold (`Halt.budget`), as a step's token halt does. (`engine/test/engine.test.ts` › "a loop with a token budget (ADR-0069)"; simulator I19, which keeps its own count of each budget and checks the engine's against it)
- **A step that keeps its session (ADR-0063, FLOW-65):** a plan agent step with `session: keep` goes on, on a try a loop sent back, in the session its last try worked in. `LoopWentBack` holds the session of each reset instance of such a step (the step, or each of its items `id#n`, each its own) before it forgets it; the instance's next `InstanceReady` takes it. Its turn is `fresh: false`, `keep: true`, with that session and `say` = the brief's filled `again` for the loop, then the loop's feedback, then the person's note if any; the prompt stays the brief. With none of them, nothing is said and the try starts fresh (F1). A turn given up before it began (Resume) is asked again in its session. A worker that cannot continue a `keep` turn's session fails it (`SessionNotContinued`), never starting a new one: the step halts once, `kind: worker`, in its words, the session is dropped, and Retry (from the brief) is its one way on. Every other turn, and Continue, keeps the notice and new session. A plan without `session`, and a log written before, fold and run as before; a nested workflow a parent loop resets starts its steps fresh. (`engine/test/engine.test.ts` › "a step that keeps its session between a loop's tries (ADR-0063)"; `engine/test/admission.test.ts` › "a loop reset of a step that keeps its session…"; `agent-acp/test/runner.test.ts` › "a step that keeps its session never starts a new one…"; `tests/e2e/kept-session.test.ts`)
- **Integrate conflict:** halts and names the files. Retry does the work again from the run branch.
- **A step's token limit (ADR-0069, FLOW-172):** a plan agent step with `maxTokens` keeps what each try spent (`spent` on its instance: input + cache writes + output of each ended turn's `EffectDone` tokens; cache reads never count). At the end of a turn that takes the try past the limit, the step halts (a step halt, `kind: step`) whose `Halted` carries `budget {spent, limit}`: "<agent> spent 1,500 tokens on this try, past its limit of 1,000." Nothing of the turn is given up; its work stays. Its ways on are Retry and, with a session, Continue; every way on from any halt starts a new try with `spent` at 0, and a new instance (a loop reset) starts at 0 too. ACP's live usage is context size, not spend, so no turn is stopped mid-way. A plan with no `maxTokens`, and a log written before, run as before. (`engine/test/engine.test.ts` › "a step past its token limit (ADR-0069)"; simulator I18)
- **A failed effect:** a step, item or copy whose effect failed (`EffectFailed`: the worker threw, broke its contract, or its place could not be made) halts once, `kind: worker`, in the worker's words, with Retry as its way on. The scheduler reads the failure before anything else of that instance, so nothing is asked for it again until the person acts: no retry, no back-off of the engine's own (ADR-0018, ADR-0051). Its sibling items and copies go on; the person has Pause (ADR-0060). A copy's own start (its `files`) is no exception (FLOW-126: it was asked again at once, 341 times in 10 s, after a restart whose run place could not be made). (`engine/test/failing-start.test.ts`; simulator I16)
- **The run checkout stays on the run branch (ADR-0049 amendment 3):** a turn, a script or a check whose result names `offBranch`, or whose `head` names another branch than the run's (or none), halts its step, `kind: worker`: "<step> ended with the run checkout on <branch>, not on the run branch <run branch>.", plus how many commits the other branch holds that the run branch does not. Nothing of the step's work is read or merged first. A log with no `head` halts nothing. The same holds for a step's own worktree (FLOW-133): a turn's or a check's result that ran in a worktree of the run carries `worktree {head, offBranch?}`, and when it is off its own branch (another branch, or detached) the step halts, `kind: worker`, `offBranch {expected: <its branch>, …}`: "<step> ended with its worktree on <branch>, not on its branch <its branch>." One rule judges both checkouts; the run checkout is read first, so with both off its halt is the one, and the step halts once. A log with no `worktree` halts nothing. Before a commit, a worktree, a save, an integration (also of a worktree's own branch) and the mirror, the workspace worker refuses a checkout of the run that is not on its branch (`holdBranch`, `CheckoutOffBranch` → `EffectFailed {offBranch}`), and that effect's step halts as any failed effect does. The way on is `rebranch` (§6); for the step's own worktree, `newWorktree` too (ADR-0049 amendment 4). The other branch is never deleted, merged or moved. (`engine/test/engine.test.ts` › "the run checkout stays on the run branch", "a step's own worktree stays on its branch too"; `engine-node/test/branch.test.ts`)
- **End:** ends its scope with its result. At the root, the engine reads what the repository holds, then ends the run with a notice built from that, never a guess.
- **The end's reading fails (ADR-0051 amendment 2, FLOW-130):** when that reading (a run-level `work` effect, no instance) ends in `EffectFailed`, the run itself halts, at no step: one `RunHalted {effect, why, kind: worker, offBranch?}`, its id `halt<seq>`, the why "Every step is through, but the engine could not read what the run left in its checkout, so the run has not ended: <the worker's words> Retry reads it again; Abandon ends the run." It is written once per failed effect (the scheduler reads `runHalt` and the effect's `retried` fold fact), and nothing moves the run until the person answers: `decide` is empty while `runHalt` is set, Stop and Resume leave it, and Resume never asks for the failed reading again. `resumeHalt` with the halt's id goes on (§6); `RunHaltResumed` marks the failed effect `retried`, and the scheduler asks for the reading again. The person's Abandon is the run's `abandon` command, and ends the run `abandoned` with their why. A run never ends "finished" with no sign that its end failed (it did before: FLOW-132's `StoreDamaged` met by the end's reading read as "The run is finished."). A log an older engine wrote (the failed reading, then `RunEnded`) folds as it did; an older reader skips both events. (`engine/test/run-halt.test.ts`; `engine-server/test/laydown.test.ts` › "a damaged clone met by the run's end reading halts the run itself"; simulator I16)

### Policy (from the plan, never the engine's)

The plan's `policy` field sets how often a failed check goes back. The default is assumption E1 in `docs/assumptions.md`.
- **`checkTries`** (default 2): how often a failed output check goes back to the agent. The failure after that halts the step.
- **`sameAsks`**: kept in the contract so older plans read, and no longer used (E2, retired by E3).

## 5. Effects

An effect is an intent recorded before it happens (`EffectRequested`), answered once (`EffectDone` or `EffectFailed`). Its id comes from its position in the log, so a replay gives the same ids.

- **Stop:** aborts the workers; a working instance is `stopped` until Resume. An answer that arrives after Stop is not recorded. An effect no worker began (asked for, or waiting for room, ADR-0061) is given up with the Stop itself, and its ask for room goes back to the machine, so a stopped run holds nothing it will never start (FLOW-128). Stop and a start never interleave: both go through the run's one queue, and nothing is handed to a worker once the run is stopped. A worker told to stop is still at work until its call settles (its process has ended): its step's next effect waits for it (see **One worker per step**). (`engine/test/admission.test.ts` › "Stop gives up the steps that asked for room…", "a log that stopped with steps waiting for room…", "Stop, then the old worker lets go…")
- **Working:** what an update waits for (`/readyz` `working`, `Run.working`) is the steps whose turn or script began and is not answered, together with every step whose worker at a turn or a script has not let go, given up or not (FLOW-129). Each step counts once, so a step whose old worker still stops while its new turn waits for it counts 1. An effect asked for or waiting for room never counts. Once the run is stopped, only workers that have not let go count, and after `close` nothing does. (`engine-server/test/host.test.ts` › "a stopped run counts its turn only until the worker lets go…"; `engine/test/admission.test.ts` › "Resume right after Stop…")
- **One worker per step (FLOW-129, E28):** an effect is not handed out while a worker of the same instance, under another effect, has not let go (its `perform` settled). Resume, a loop reset and a jump give up a started effect and ask again under a new id, so this is when it happens. The waiting effect is not sent to the machine's room: it takes no slot, no place in the queue, and counts toward no cap. A turn or a script records one `EffectWaiting` ("Waiting: its last turn is still stopping", or "script"), once however often the run pumps; any other effect stays in flight unsaid. The old worker's own answer wakes it: its slot goes back first, then the pump hands the effect out once, through the room as usual. No timer: a worker that ignores the stop holds its step until its deadline (P3, P12). Two *different* steps of one checkout may still overlap after a loop reset (the reset step's old worker exits while an earlier step starts), as parallel branches do. (`engine/test/admission.test.ts` › "a step's next turn waits for its own last worker to let go…"; simulator I17)
- **Given up with its step:** an effect whose instance a loop resets, or a jump or `join: first` skips, is given up and its worker told to stop; its late answer is not recorded.
- **Run controls at start (ADR-0060, ADR-0061 amendment 1, FLOW-64):** every turn or script asks the machine's room with the run's controls on it, only those set (`Run.controlsOf`): the run's `cap`, `paused`, `held` when it lies in a held copy (`heldAt`), `priority` (high 1, normal none, low -1, E25), the `stepCap` of its own step, and `copyCaps`, one per capped copies step above it, naming its copy and the copies the fold shows open (`openCopies`, `RunState.copiesOpen`). `StepAsk.step` is the step's key, `<workflow>.<step>`, as a step cap names it. A copies cap counts open copies, never turns (E26): an open copy goes on, a new one waits while N are open, a halt that leaves a copy with nothing at work frees its place, and every cap on the chain binds. The room counts the copies of the asks it has given a slot too, so one pass of asks cannot let a copy too many in. A running step is never stopped by a control. (`engine/test/admission.test.ts` › "a run's controls reach the machine's room…"; `engine-server/test/room.test.ts` › "a cap on a copies step counts copies…")
- **The run's own halt (ADR-0051 amendment 2):** while the run waits on it, nothing is in flight and nothing is at work (`Run.working` 0, FLOW-128), and its status is `halted` (`runStatus`, and a store's last line `RunHalted` for a run another engine holds). (`engine/test/run-halt.test.ts` › "halts the run once…", "Stop and Resume leave the halt as it is…"; `engine-server/test/host-commands.test.ts` › "a run whose last event is the run's own halt…")
- **Started:** a turn or a script is recorded as started (`EffectStarted`) before its worker gets it. From then on it may have done part of its work.
- **Restart after a crash** (`Resumed` with `crash`): gives up what was in flight. A turn or a script that had started is never redone on its own: its step halts, saying it may have done part of its work, and the person retries it from its brief or, for a turn that had a session, continues it there with a note (decision D6, E11, ADR-0051). Anything else in flight (never started, or a check, git work or a file read, which are safe to repeat) is asked for again.
- **Resume after Stop** (`Resumed`): gives up what was still in flight, and the scheduler asks again for it and for what Stop gave up. A stopped turn starts a fresh session from its brief, and what it wrote stays. A turn whose stopped worker has not let go yet waits for it (**One worker per step**), so a Resume pressed right after Stop never runs a step twice at once. (`engine/test/admission.test.ts` › "Resume right after Stop…")

While it works, a worker reports progress (`EffectProgress`): the session id, text, tool calls, usage, plan and notices. This is the run page's live story, kept in the log in order. Progress never changes what the scheduler decides, with two exceptions:
- **Session:** recorded on the instance at once, so a crash mid-turn still knows which session to continue.
- **Permission:** an item for the person inside a turn. The effect stays in flight, the person's choice goes back to the worker, and the item expires when the turn ends, fails, is stopped or is given up. On expiry the worker is answered "no".

- **Messages (ADR-0019):** after a turn, each note the step sends (`sends`) that its turn wrote anew goes to its receiver: a `deliver` effect when the receiver is working on a turn, then `MessageDelivered` or `MessageDropped`; `MessageDropped` at once when it is not working. A message never starts a step, and each version of a note is sent once.

The kinds of effect are `commit`, `worktree`, `snapshot`, `turn`, `check`, `script`, `list`, `files`, `save`, `integrate`, `gather`, `work` and `deliver`. Workers do them: the agent worker over ACP, the script worker, and the git workspace worker.

## 6. Commands

**One way on from every halt (ADR-0051).** Every halt has an id (`halt<seq>`, the seq of its `Halted`) and a kind: `step` (a step's own halt: missing outputs, a failed check, an unfinished turn, a try past its token limit), `conflict` (its merge conflicted; Retry redoes the item), `loop` (a loop out of tries; Retry gives one more), `crash` (a turn or script was at work when the engine restarted), `worker` (its effect failed, such as an agent that could not start or sign in). `resumeHalt {halt, action, note?}` is the only command that goes on from one: `retry` runs the step (or the conflicting item, or the loop's target) again from its brief; `continue` tells the agent the note in its own session; `untrack` (engine/1.10, ADR-0049 amendment 2) is the only way on from a halt that carries `tracked` (FlowBench's run files committed to a branch of the run): a worker commits their removal (`git rm --cached`) as the person (`author`, else the repository's own), `HaltResumed` records the commit, and the step goes on where it stood; `rebranch` (ADR-0049 amendment 3) is the only way on from a halt that carries `offBranch` (a checkout of the run left on another branch): a worker switches that checkout back to its branch (`git switch`, never forced, stashed or reset; refused, naming the files (and, for a worktree, its folder), while it has uncommitted changes; nothing when it is there already), then the step's work is done again as `retry` does: its turn off the branch does not stand; `newWorktree` (ADR-0049 amendment 4) is the second way on from a halt whose `offBranch` names the halted step's own worktree (`expected` is its branch): nothing is switched back; the step's work is done again as `retry` does (with an optional note where `retry` takes one), at the next attempt (the highest so far + 1, so a later loop numbers on from there) and with its branch forgotten, so its worktree is a new one made from the run branch, and only the new try's branch is integrated. The old worktree, its uncommitted files, its branch and the branch its agent switched to are left as they are and never integrated. A halt of the run checkout, the run's own halt, and a parent step's integrate halt about an item's worktree (the halted instance is the parent, not the item) do not offer it (`engine/test/engine.test.ts` › "or the step starts again in a new worktree"; `engine-node/test/branch.test.ts`). A note goes to the step that works next and reaches its next fresh turn the same way for every kind. A log started at 1.0 holds `RetryPressed`; it still folds, as the retry or continue it meant then.

| Command | Allowed when | Events |
|---|---|---|
| `start` | the run has not started; a restart (`restartOf`) or a continuation (`continues`), not both, never of itself, carrying only steps the plan has | `RunStarted`; later `InstanceCarried` for each carried step the scheduler reaches |
| `answer` | the item is open; a gate's answer is one of its answers; a comment is given where required | `Answered` |
| `resumeHalt` | `halt` names an open halt and `action` is one it allows (`haltActions`: `retry` always, but for a halt with `tracked`, whose only way is `untrack`, and one with `offBranch`, whose way is `rebranch`, plus `newWorktree` when it names the step's own worktree; `continue` for an agent step's own halt with a session); a note only where an agent works next (for `retry` and `newWorktree`), and one required for `continue`. The run's own halt (ADR-0051 amendment 2) is found by the same id: `runHaltActions` allows `retry`, or only `rebranch` when it carries `offBranch` (the checkout is put back first, through a worker the shutdown waits for); it takes no note | `HaltResumed`, naming who sent it (`by`, engine/1.6), as `Answered` does (+ `LoopWentBack` count 1 for a loop out of tries); for the run's own halt, `RunHaltResumed {halt, action, by?, key?}` |
| `retry` | deprecated alias (engine-api/1.9): `resumeHalt {action: retry}` on the instance's open halt, the same checks; a key it was sent with already answers ok | `HaltResumed` |
| `message` | the instance is working and has a worker that takes words | `Messaged`, written **before** the worker gets the words; `MessageNotTaken` when it could not take them (then refused) |
| `stop` | the run is running | `Stopped` (open permissions expire) |
| `resume` | the run is stopped | `Resumed` |
| `abandon` | the run has started and not ended | `RunEnded` result `abandoned`, with `why` and `by`; work in flight is told to stop |
| `commitWork` | the run has ended and its last `work` result has uncommitted files (ADR-0048: the person's "Commit to the run's branch"; the engine never commits for the workflow otherwise) | (1.9) a worker commits now, outside the run's effects (author: `author`, else the repository's own; committer `FlowBench <noreply@flowbench.invalid>`), mirrors the branch and reads the checkout again; then one `WorkCommitted {message, by, author?, work}` with the command's key. The run stays as it ended (`runStatus`). A failed commit writes nothing. Logs before 1.9 hold it as an `EffectRequested` kind `work` with `commit` |
| `control` | (engine/1, ADR-0060, PR #232) the run has started, not ended or faulted, and `controlOf`/`undoOf` (`controls.ts`) accept it: a cap is 1..the fan-out's `max` (a step's `items.max` or `copies.max`; for the run, the largest of them), only on a fan-out step, never on a run with none; a hold names an item of a step over items or a copy of a nested workflow (by its instance or its scope) that has not finished; the value is not what stands already. `undo` names a control that still stands (not an undo, not undone, not replaced) | `RunControlled {change, prior, by?, undoes?}`: `prior` is what stood, so an undo is the change back to it, a fact of its own. The fold keeps `controls {cap, stepCaps, paused, held, priority}`, which only the machine's scheduler reads (ADR-0061); a control changes when steps start, never what runs. A log with none folds to none, so a run started before controls existed takes them. After the fact, the run is pumped (its waiting asks are asked again with the new controls) and `Admission.changed()` is called, so other runs' waiting asks look again; an Undo takes the same path (FLOW-64) |

Each command that acts on the run's work (`answer`, `resumeHalt`, `message`) also needs a run that has started, and that hasn't ended or faulted.

**Keys.** Every command takes an optional idempotency `key`, recorded on the event it writes. The same command again with a key already in the log is answered ok and writes nothing; a key another command used is refused as a `conflict` (ADR-0017).

**Faults.** One pump takes at most `MAX_ACTIONS` actions plus `ACTIONS_PER_UNIT` per instance and scope the run holds (bound B1): the bound grows with the run, so it measures the scheduler, not the size of the input. If the scheduler hasn't come to rest by then, the engine records `RunFaulted` with the last action, closes the run and throws an `EngineFault`. Nothing moves a faulted run on; opened again, it refuses every command. A value that the proven plan or the fold guarantees, but is missing, is also an `EngineFault` (`must()`), never a guess.

A refusal is a `ContractError` with one of these codes: `conflict`, `not_found`, `invalid`, `refused`, `incompatible`, `unavailable`. Only `unavailable` is retryable: a `conflict` meets the same state when sent again.

## 7. Invariants (checked by the simulator, `test/sim.ts`)

| # | Invariant |
|---|---|
| I1 | No group ever has more instances holding a place than its `max`. |
| I2 | Only steps of the plan run. |
| I3 | A loop never goes back more often than its `max`. |
| I4 | Every effect is asked once and answered at most once, and only one that was asked is answered. |
| I5 | A step starts only when every earlier stage of its scope is done or skipped, unless a jump sent the run to it. |
| I6 | Whatever holds a place is ready, waiting for a place, working, or stopped. |
| I7 | The run's state equals the fold of its log, so a crash and a replay agree. |
| I8 | Every effect in flight has a worker, so nothing waits silently. |
| I9 | What waits on the person, or is halted, moves only when the person acts, when a loop or jump resets it, or when `join: first` skips it. |
| I11 | Nothing stays asked of the person for an instance that is done or skipped. |
| I12 | The fold's indexes (instances by scope, scopes by their opener's scope) hold exactly what they index. |
| I10 | A turn that continues a session names it (the session id comes from the log, never from memory). |
| I13 | Every line of the log is one the event contract reads back. |
| I14 | While the run is stopped no instance is working, and while it runs none is stopped. |
| I15 | A turn or a script is answered only after it was recorded as started (decision D6). |
| I16 | After an instance's effect fails, the next thing the scheduler does to it is its halt: nothing is asked for it again with no halt between (FLOW-126). After a run-level effect fails, the next thing done to the run is `RunHalted` (only a person's Stop, Resume, control or Abandon may come first) (FLOW-130). |
| I17 | Never two live workers for one instance: checked at every hand-out, while workers told to stop let go only when the simulator says so (FLOW-129). |
| I18 | A step never takes a turn on a try that has spent past its token limit (ADR-0069). |
| I19 | A loop never goes back once its token budget is spent, but for the one more try a person's Retry gives (ADR-0069). |
| Termination | With nothing in flight, nothing asked and nothing halted, the run has ended. Anything else is "stuck" and fails. |

The simulator drives real fixtures (`fixtures/pad-like`, `examples/dogfood/*`) and generated plans (`test/gen.ts`). Generated plans cover agents per item and in worktrees, checks, scripts and gates whose every branch takes every kind of route (go, loop, halt), loops that halt or jump, scripts, and nested workflows in place or as copies (with `join: first` and gather). The fake workers and the fake person answer in a random order. The simulator also presses Stop, Resume and every way on from a halt, and crashes the engine. Every choice comes from one seed, so a failure replays exactly.

## 8. Placeholders (`checkRunPlan`, one expander `expand` in `text.ts`)

| Placeholder | Stands for | Where it may stand |
|---|---|---|
| `{run}` | the run id | every filled field |
| `{item}` | the item's number | an agent step run per item (brief, outputs, question file, check arguments) |
| `{line}` | the item's line | an agent step run per item, or in a workflow that only runs as copies per item (brief) |
| `{copy}` | the copy's id (`2`, `2-1`) | any field of a workflow that only runs as copies (or in place in one); a copies block's `own` and `copyIn.to`, where it names the new copy |
| `{attempt}` | the instance's try | script and check fields; an agent step's brief, outputs, question file and check arguments |
| `{param:<name>}` | a repository value | an agent brief's text, naming a param the brief declares; a secret one stays as written for the worker to fill |
| `{n}` | a copy's number | a gather template (the gather worker fills it) |

A path field holds no other `{…}`. A brief's text is prose, so only these names are placeholders in it. A brief run per item names `{item}` or `{line}`. A copy per item names its own item file (`copies.own`). A placeholder with no value where it is filled is an `EngineFault`.
