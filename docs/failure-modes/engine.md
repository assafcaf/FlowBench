# Failure modes: the engine

Rules D3 and A6 of `docs/engineering-standard.md`. For each input the engine takes, this page says what happens when it is missing, malformed, duplicated, late or out of order. Then it gives the service's failure model: crash, restart, duplicate process, and partition.

What is written here is what the code does today (`packages/engine`, PR #81, and the engine process `packages/engine-server`), checked against `src/runtime.ts`, `docs/engine-spec.md` and `docs/engine-service-spec.md`. A row marked **Open** is not built yet; the piece that builds it is named. A row marked **No test yet** is a finding: the behaviour is in the code, but no test proves it (rule R9).

## Inputs

### The run plan (in `start`)

| Case | What happens | Proven by |
|---|---|---|
| Missing | `StartRun` requires it: refused as `invalid`. | `commands.test.ts` ("a body that breaks the contract") |
| Malformed | `checkRunPlan` proves its shape, every reference and every bound (`PLAN_LIMITS`): refused as `invalid`, naming the field. | `boundary.test.ts` (shape, references, bound B2), `runplan.test.ts` |
| Duplicated (a second `start`) | Refused as `conflict`: "Run … has already started." | `commands.test.ts` |
| Late | Not applicable: a run has no plan until `start`, and every other command before it is refused (`conflict`, "The run has not started."). | `commands.test.ts` |
| Changed by the caller after `start` | Has no effect: the run keeps its own parsed copy (E12). | `boundary.test.ts` |

### The dress (in `start`, engine-api/1.11, ADR-0056)

| Case | What happens | Proven by |
|---|---|---|
| Missing | A start without a dress runs on the base as it is (an already-dressed base plans an empty dress). | `engine-server/test/laydown.test.ts` |
| Malformed | `StartDress` proves its shape and bounds (P21): `invalid`. A hash that is not its effects' SHA-256, a path into `.git`, `..`, an absolute path or one through a link: refused, nothing left behind. | `laydown.test.ts` › "refuses a dress whose hash…"; `engine-node/test/clone.test.ts` |
| A branch outside `flowbench/`, a base the repository lacks, a continue whose base is not the old run's work | Refused before anything is made; the engine's clone and the person's repository are as they were. | `laydown.test.ts` › "refuses a dress whose hash…" |
| Duplicated (the answer was lost) | The idempotency key answers the first run; a restart of the same start finds the branch at the base, makes the checkout again and lays the same overlay. A branch that moved elsewhere is refused. | `laydown.test.ts` › "a start asked again…"; `clone.test.ts` |
| The person's repository changed meanwhile | The clone is fetched at the start; the plan was made for a commit, and the start names that commit, so a moved branch does not change what runs. | `stack/test/dress.test.ts` |
| A continued run's old harness differs from the new one | Nothing to merge: neither is in history; the new one is laid over the old run's work. | `laydown.test.ts` › "a continue starts from the old run's work…"; `clone.test.ts` |
| A workflow commits everything it sees (`git add -A`) | The harness is excluded or `skip-worktree`: only the work is committed. | `laydown.test.ts` › "a step that commits everything it sees…", "a step in its own worktree…" |
| The kept overlay is missing or not its hash (a restart) | The run's next effect fails naming it; the run halts, and nothing is laid from it. | `laydown.test.ts` › "a kept harness that was changed…" |
| The mirror push fails | The effect that committed fails with git's words; the run halts there and Retry pushes again. | **No test yet** |

### Commands: `answer`, `resumeHalt`, `message`, `stop`, `resume`

| Case | What happens | Proven by |
|---|---|---|
| Missing field | Refused as `invalid` by the command's schema, naming the field. | `commands.test.ts` |
| Malformed | The same: refused as `invalid`. A gate answer that is not one of its answers, or a missing required comment, is refused as `invalid`. | `commands.test.ts`; the missing comment in `engine.test.ts`. **No test yet** for an answer outside the gate's answers. |
| Duplicated | Refused by the state, not done twice: a second `answer` is `conflict` ("answered already"); `resumeHalt` naming a halt that is no longer open is `not_found` ("Nothing in this run waits on …"), and a way the halt does not allow, a note where no agent works next, or `continue` with no note is `invalid`, naming the ways it allows; a second `stop` does nothing. | `commands.test.ts` |
| Duplicated with an idempotency key | The engine process answers a repeated key and request with the first answer (refusals too) without doing it again; the same key for another request is `conflict`; two at once share one execution (ES7). After a crash between the append and the answer, the retried key is found in the run's log and answers ok, writing nothing. | `engine-server/test/idempotency.test.ts` › "after a crash between the log and the keys database…" |
| Late (the item expired, the run ended or faulted) | Refused as `not_found` or `conflict`, naming why. | `commands.test.ts` |
| Out of order (`resume` on a running run, `message` to a step not working) | Refused as `conflict`. | `commands.test.ts` |
| A run control while steps work (pause, a cap, a hold, priority, and their Undo) | It changes only what starts next: a step at work is never stopped. A paused run, a held copy, or a step or copies step at its cap waits with its reason ("Waiting: Slice runs at most 2 copies at once"); a copies cap waits a new copy, never stops a running one. The run's waiting asks are asked again with the new controls, and other runs on the machine look again (`Admission.changed`). | `admission.test.ts` › "a run's controls reach the machine's room…"; `engine-server/test/room.test.ts` |

### Log lines read back (`open`)

| Case | What happens | Proven by |
|---|---|---|
| Missing (an empty log) | The run is not started; only `start` is allowed. | `commands.test.ts` |
| Malformed line | `EngineFault` on `open`, naming the line; nothing is folded. | `boundary.test.ts` |
| Duplicated or skipped `seq` | `EngineFault`: seq must be 1, 2, 3 … with no gaps. | `boundary.test.ts` |
| `RunStarted` not first, or twice | `EngineFault`. Its plan is proven again; a plan that does not hold is an `EngineFault`. | `boundary.test.ts` (not first), `commands.test.ts` (twice, plan no longer holds) |
| Effects in flight when the engine went down | `Resumed` is recorded; the scheduler asks for them again (E11). | Simulator crash and replay (I7) |

### A worker's result

| Case | What happens | Proven by |
|---|---|---|
| Missing (the worker never answers) | The effect stays in flight and is visible as such (I8). Stop aborts it. In the engine process every effect has a deadline (4 h for a turn, 2 h for anything else, P3, P12): reaching it stops the work and fails the effect naming the deadline (ES17). | Simulator (I8); `engine-server/test/guard.test.ts` |
| Malformed | `checkResult` against the effect it answers: recorded as `EffectFailed` ("broke its contract"). | `boundary.test.ts` |
| Duplicated | Recorded at most once: an effect already answered ignores a second answer (I4). | Simulator (I4) |
| Late (after Stop, or after a restart gave it up) | Not recorded. A stopped run counts the step as working only until that late answer comes, so an update never waits on a stopped run forever (FLOW-128). Until it comes, the step's next effect (after Resume, a loop reset or a jump) waits for it, saying "Waiting: its last turn is still stopping", and the late answer wakes it (FLOW-129, E28). Not covered: after a loop reset, a *different* step of the same checkout may start while the reset step's old worker still exits, at most the agent's stop grace (2 s, no git after an abort), as parallel branches overlap. | `engine.test.ts` ("Stop gives up what is in flight"), `admission.test.ts` ("a step's next turn waits for its own last worker…"), `engine-server/test/host.test.ts` ("a stopped run counts its turn…"), simulator (I17) |
| Never handed out (asked for, or waiting for room, when Stop lands) | Given up with the Stop; its ask for room goes back to the machine; Resume asks for it again. A log written before this rule folds the same way, with no migration (FLOW-128). | `admission.test.ts` ("Stop gives up the steps that asked for room…", "a log that stopped with steps waiting for room…") |
| Out of order (answers in any order) | Each answer is matched to its effect by id; the fake workers in the simulator answer in a random order. | Simulator |
| The worker throws | Recorded as `EffectFailed` with its message, or "The worker failed" when it has none. Its step, item or copy halts once (`worker`), and nothing is asked for it again until the person retries (FLOW-126). When it is the end's reading of the run's checkout (a run-level `work` effect), the run itself halts once (`RunHalted`, ADR-0051 amendment 2) with Retry (or only Put back, when the checkout is on another branch) and Abandon; it never ends "finished" (FLOW-130). | `commands.test.ts`, `failing-start.test.ts`, `run-halt.test.ts`, simulator (I16) |
| Fails at once, every time (after a restart, the run's place cannot be made: its checkout is off the run branch) | Each step that asks fails once and halts; the steps the crash left at work halt as `crash`. Nothing goes round: the engine adds no retry or back-off, and the person sees one halt per step, each with Retry (FLOW-126). | `failing-start.test.ts` › "after a restart, each new copy whose start fails halts once…" |
| The engine's clone is damaged after a hard reboot (an empty object, a torn ref; ADR-0062) | The run's first effect in the process checks the clone (ES36) and fails with `StoreDamaged`, naming the base, ref or object, its short id and git's first line; each asking step halts once (`worker`) with Retry, which checks again; when the asking effect is the end's reading of the checkout, the run itself halts (`RunHalted`, FLOW-130) with Retry, and Abandon ends it `abandoned`. Nothing is repaired. Runbook: put the object back from a copy that has it (a loose object: remove the empty file from the clone, then pipe `git cat-file <type> <id>` from a copy that has it, the person's repository or a backup, into `git hash-object -t <type> -w --stdin` in the clone; a torn ref: write the commit id it should hold, from the run's last `InstanceDone.head` or its mirror), then Retry. | `engine-node/test/store.test.ts`; `engine-server/test/laydown.test.ts` › "an empty head object of the run branch…", "a damaged clone met by the run's end reading…" |
| A kept session cannot be continued (a step with `session: keep`, sent back by a loop; ADR-0063) | The runner fails the turn with `SessionNotContinued`: "<step> could not continue its earlier session: <the agent's reason>…". It never starts a new session in its place, and says nothing to the agent. The step halts once (`worker`), its session is dropped, and Retry, from the brief, is its one way on. A turn without `keep`, and Continue, keep the notice and the new session. | `agent-acp/test/runner.test.ts` › "a step that keeps its session never starts a new one…"; `engine.test.ts` › "a kept session the worker cannot continue halts the step once…" |
| A torn index in a run checkout or worktree (a hard reboot) | Not checked: the index is derived data, and `core.fsync` includes it (W31). The next git command there halts its step in git's own words ("index file corrupt"). Nothing is lost and nothing repairs it; the operator removes the index and runs `git reset` in that folder, then Retry. | Not tested (git's own words) |

### A worker's progress report

| Case | What happens | Proven by |
|---|---|---|
| Malformed | Thrown back to the worker; nothing is recorded. | `boundary.test.ts` |
| Late (its effect is answered, given up or the run is stopped) | Not recorded (`record` answers false). | **No test yet.** |
| Duplicated | Recorded again, in order: progress is a story, and two equal reports are two reports. | **No test yet.** |

## The service's failure model

| Failure | What happens | State |
|---|---|---|
| **Crash** | The log is the only truth. On `open`, the run is folded from the log and what was in flight is given up and asked again (E11). After a hard reboot the engine's clone may hold an empty object or a torn ref: it is written with `core.fsync` (W31), and each run's first effect checks what the run stands on before any step reads it (ES36, ADR-0062). The process opens every unfinished run it can lease before it listens (ES2); another process takes over a crashed one's runs once their leases run out (ES14). | Built (`host.test.ts`) |
| **Restart** | The same as a crash. | Built (core) |
| **Two engine processes on one store** | Each run has a fenced lease in the store; every append checks it in its own transaction, so a process without the lease never writes, even once (ADR-0021, ES11–ES13). A command for a run held elsewhere is `unavailable`, naming the holder. | Built (`lease.test.ts`, `host.test.ts`, `host-commands.test.ts`) |
| **Partition from a worker or the agent runner** | The effect stays in flight (I8) until its deadline (ES17). An agent process that ends fails its turn naming its exit code (ES23). `/readyz` reports `runner` not ready when the agent's program cannot be found (ES24). | Built |
| **Store full or unwritable** | An append fails, and the commit fails with it; nothing is folded that was not written. The run closes; the process reports it, opens it again from its log (at most 3 times in 10 minutes, P9), and names it on `/readyz` past that. A store that fails to list or renew is named on `/readyz` until it works again. | Built (`reopen.test.ts`, `host-commands.test.ts`) |
| **A checkout of the run moved to another branch** (an agent or a script ran `git checkout -b` in the run checkout, or in its worktree; QA grill run, 2026-12-07) | The step whose turn, script or check left it there halts naming both branches and the commits the other one holds; before that, a commit, worktree, save, integration or mirror that meets it refuses, and its step halts. Nothing lands on the other branch, and it is never deleted or merged. The one way on, `rebranch`, switches back (never forced; refused while the checkout has uncommitted changes, naming them), then does the step again (ADR-0049 amendment 3). A worktree switched by its own agent (or a check run in it) halts its step at the end of that turn or check, naming the worktree's branch: "<step> ended with its worktree on <x>, not on its branch <y>." (FLOW-133); its save and the integration of its branch still refuse it, and the same attempt's worktree asked for again after a restart fails the same way, so that halt offers Put back too. A switched worktree with uncommitted changes, which Put back refuses, can be left as it is: "Start <step> again in a new worktree" runs the step's next attempt in a new worktree from the run branch; the old folder, its files and branches stay untouched and are never merged (ADR-0049 amendment 4, FLOW-136). | Built (`engine-node/test/branch.test.ts`, `engine/test/engine.test.ts`) |
| **A switched worktree with uncommitted changes** (its agent left edits in it, which is the usual case: edits stay uncommitted until the step's save) | Put back is refused, naming the files and the worktree's folder: switching would carry them onto the step's branch unseen. The person commits or discards them in that worktree, or abandons the run; Abandon stays offered. Nothing is stashed, forced or reset (ADR-0049 amendment 3, FLOW-133). Or the person leaves it as it is: "Start <step> again in a new worktree" runs the step's next attempt in a new worktree from the run branch, and the old one is never merged (ADR-0049 amendment 4, FLOW-136). | Built (`engine-node/test/branch.test.ts` › "after a turn in its own worktree", "or the step starts again in a new worktree") |
| **Shutdown with work in flight** (SIGTERM, an update, a test's cleanup) | The engine tells every worker to stop and waits until each has let go before it gives a lease back (ES3, E27): a turn's or script's follow-up git readings and a commit's mirror are skipped once stopped, and a stopped agent turn settles only after its process has exited. Before FLOW-135 the engine returned at once, so a git or agent process could still hold the run's folder; on Windows removing it failed with EPERM. A worker that ignores the stop is bounded by its own stop bounds, and the process by P5 (`SHUTDOWN_MS`, exit 70); its leases then run out (ES14). | Built (`host.test.ts`, `admission.test.ts`, `workers.test.ts`, agent-acp `runner.test.ts`, assistant `acp.test.ts`, `stack/test/app.test.ts`) |
| **Clock jumps** | The engine reads no clock (R7); times come from `EngineOptions.now`. Order comes from `seq`, never from time. | Built |

## The engine process's inputs (`packages/engine-server`)

| Input | Missing | Malformed | Duplicated | Late or out of order | Proven by |
|---|---|---|---|---|---|
| A request | — | Wrong token 401; no or foreign contract 400 `incompatible`; body over 1 MiB 413; not JSON or not the contract 400 `invalid` | A repeated idempotency key: the first answer (ES7) | — | `http.test.ts`, `edges.test.ts` |
| A run file request (ES25) | The root of a run with no folder yet: empty; another path: `not_found` | A path with `..`, an empty or `.` part, `\`, or absolute: 400 `invalid`; a link leading out: `invalid`, and left out of a listing | — | `after` names where a page goes on; paths are in order | `files.test.ts` |
| A delete (ES26) | A run with no log: its folder, if any, goes; answers `lines: 0` | A run id that is not one: 400 `invalid`; `branches` not `true` or `false`: 400; a log line that is not an event: `refused`, nothing removed | Asked again: removes nothing more, says so | A run not ended: `conflict`; a folder or branch that cannot go: `refused`, log kept | `delete.test.ts` |
| An import part (ES27) | A first part that is not this run's `RunImported`: the whole log is refused on `last` | Not an `import/0` part: 400 `invalid`; a part past the next seq: 400 naming `next`; a whole log `checkImported` refuses: 400, every line dropped | The same part: nothing changes; a line that differs, or more after the last: `conflict` | A run that ran here: `conflict`; commands to it: `conflict`; never swept or leased | `import.test.ts` |
| A configuration variable | Required ones refused by name | Refused by name, never by value; an unknown one under the prefix too | — | — | `config.test.ts` |
| A secret file | The effect fails naming the secret, before the worker starts | A link, a folder, an empty or large file, or one others can read: refused, naming why | — | Read at use, so a changed file counts from the next turn | `secrets.test.ts`, `guard.test.ts` |
| A stored line served to a client | — | Proven before it leaves; a bad one fails the request (500, reported) or ends the stream | — | — | `edges.test.ts`, `stream.test.ts` |
| A worker message (`worker/1`) | A call never answered: the effect deadline | Fails the call it names, or is reported when it names none | A second `perform` of one call is one call | A message for a closed call is dropped | `channel.test.ts` |

