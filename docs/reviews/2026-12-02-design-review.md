# Independent design review: the new engine, its contracts and the standard

- **Date:** 2026-12-02
- **Reviewer:** piece P8 of `handoff-2026-12-02.md`. I wrote none of the code or documents reviewed here.
- **Bar:** assaf, 2026-12-02: every implementation and every assumption must be one an engineer at NASA would approve, and that bar covers design, architecture and tech stack, not only code.

## Verdict

The core design is right. These parts hold up under review, and they remove most of the 45 stress findings by construction:

- a run is an append-only log, and its state is the fold of that log;
- one pure scheduler decides every next action;
- effects are recorded as intents before they happen;
- a seeded simulator checks invariants;
- the run plan is proven at the boundary.

It is **not yet at the bar**. Three findings break a principle assaf set, or leave a run that can never be opened again. These must be fixed before the engine runs real work:

1. **F1. The engine adds its own words to agent prompts** ("Item 1: …"), rewrites the brief, and puts absolute machine paths into it.
2. **F2. Events are proven when read but not when written.** One valid plan shape writes an event that the engine then refuses to read back, so after any restart the run is dead.
3. **F3. A run is pinned to its plan, but not to what actually executes.** Agent definitions (model, tools, permissions), scripts, capability bindings and the run's place are read from the repository or the process at the time they are used. This is the failure mode of S13, iteration 5.

Beyond those three:

- 6 findings are High (F4–F8, F22), 9 are Medium (F9–F17) and 4 are Low (F18–F21). They are listed below with owners.
- Of the 45 scenarios:
  - 9 pass by a design decision that is already built;
  - 14 pass only in part;
  - 11 need something the contracts do not have yet;
  - 11 are outside the engine and belong to the app, CLI, Registry or editor.

## What I reviewed

| Item | Where | State |
|---|---|---|
| Engine core, contracts, spec, assumptions | `main` at 3967c88 (PR #81, merged) | `packages/engine`, `packages/contracts`, `docs/engine-spec.md`, `docs/assumptions.md` |
| Standard, ADRs 0001–0010, stack register, failure modes, architecture policy | PR #84, branch `claude/project-thread-lujpmw` at c9e9eb7 | `docs/engineering-standard.md`, `docs/decisions/`, `docs/stack.md`, `docs/failure-modes/engine.md`, `architecture.json` |
| Engine workers | PR #83, branch `claude/project-thread-1jeuwr` | `packages/engine-node` |
| Scenarios S01–S45 and the stress lessons A–E | `test-suite` at ba40707; handoff §8 | `tests/scenarios/` |

**Method.**

- I read every line of `state.ts`, `decide.ts`, `runtime.ts`, `text.ts`, the contracts, `workspace.ts`, `git.ts` and `agent.ts`.
- I read the simulator's invariant checks and its plan generator.
- For each suspected defect, I wrote a throwaway probe test against the real engine and ran it. Probes are marked **(probe)**, with what they printed. They are not committed; each repro is a few lines, given with its finding.

Severity:

- **Blocker:** breaks an agreed principle, or loses a run.
- **High:** a scenario fails, or a property A–E does not hold.
- **Medium:** a gap that will surface under load, after a restart, or in a hosted deployment.
- **Low:** correctness at the edges, or wording.

## Findings

### Blockers

**F1. The engine writes into agent prompts.** Principle (2026-12-01): "inject no tokens of our own". S26 states it again: "The platform must add no words to a brief."

- `decide.ts:218` appends `\n\nItem <n>: <line>` to the brief of every item. `decide.ts:220` does the same for a copy.
  - **(probe):** an item step over a list with `- Red` sent the prompt `"Do a.\n\nItem 1: - Red"`.
- `decide.ts:220` rewrites the workflow's brief text: every occurrence of the list path becomes the copy's own list path.
- `state.ts:373` sends `The check failed.` to the agent when a check prints nothing.
- `workspace.ts:118` (`atRunFiles`, W16) replaces `.work/runs/<run>/` in the prompt with the absolute path on this machine. That also breaks S45 ("no absolute paths").
- None of these is in `docs/assumptions.md`.

**Recommendation:**

- The item and the copy reach the agent only in a way the workflow defines: a placeholder the author wrote (`{item}`, `{line}`), or a file the brief names.
- A brief that runs per item but names neither is a compile error, not something the engine patches at run time.
- A check that prints nothing sends nothing, or the run halts, naming the check.
- Paths stay relative: the agent runs where the run files are (see F15).

**Owners:** engine core, the compiler (placeholders), P3 (W16).

**F2. An event the engine writes can make the log unreadable.**

- `runtime.ts:234` (`commit`) appends events without proving them. `open()` proves every line with `checkEvent` and refuses the whole log on the first failure.
- A check or script whose **pass** route is `{ halt: true }` writes `Halted { why: "" }` (`decide.ts:403` passes `''`). The contract requires `why` to be non-empty.
- **(probe):** after the run, `checkEvent` rejected seq 5. Reopening the run threw `EngineFault … line 5 of the log is not a valid event: why: Too small`.
- This route shape is valid under `checkRunPlan`. The simulator never makes it, because `gen.ts` always gives a pass route of `go`.

**Recommendation:**

- `commit` proves every body against `EngineEventBody` before it appends. A body that fails is an `EngineFault` before the write, never after.
- Fix the pass-route halt reason.
- `gen.ts` makes every `Route` variant on every branch: pass, fail and each gate answer.
- Add a standard rule: "what a service writes is proven by the same contract it is read with".

**Owner:** engine core (with P3).

**F3. Runs are pinned to the plan, not to the harness that runs it.** Property C; S13, S15, S27.

`RunStarted` freezes the plan, `versionHash`, inputs and params. Everything else is read later, from outside the log:

- **The agent.** The `turn` effect names only `agent`. The runner reads `.claude/agents/<agent>.md` from the repository's dressed harness at turn time (`agent.ts:16`), and with it the model, tools, permissions, skills and rules.
- **Scripts.** Check and script steps name a script path, which is also read from the dressed repository at the time it runs.
- **Capabilities.** `needs` are resolved "from the servers its repository picked" at turn time.
- **The place.** `RunPlace` (`folder`, `checkout`, `base`) is the worker's configuration, not part of the log. A restarted engine must get it from somewhere else.
- **The project.** `RunStarted` has no project or workflow identity as the Registry names them (S15).

If a second run re-dresses the repository with version N+1, a running version-N run executes N+1's agents. That is iteration 5's S13 failure, now with a log that says it ran N.

**Recommendation:** `RunStarted` also freezes:

- a content hash of the harness the plan was compiled with (agents, skills, scripts, settings), or those definitions themselves;
- the place: repository identity, base commit and run branch;
- the resolved capability bindings;
- the project and workflow ids.

Each worker verifies the harness hash before it acts, and halts with a named reason on a mismatch. Each turn result records the model and tools it actually ran with (S27).

**Owners:** contracts, compiler, P3, P4.

### High

**F4. Effects run at least once across a crash or Resume, and no contract says so.** S39.7, S43.

- `Resumed` gives up the effects that were in flight, and `decide` asks for them again under new ids. Every effect kind can therefore run twice.
- `commit` and `save` converge, because nothing staged means no commit.
- `worktree` does not converge: `workspace.ts:185` picks the next free number, which leaves an orphan worktree and branch behind.
- `integrate` interrupted mid-merge leaves `MERGE_HEAD` in place. The next `integrate` then reports a conflict that is only a leftover.
- The simulator cannot see any of this:
  - its fake workers have no world state, so a side effect done twice is invisible;
  - I7, as checked, compares a fold of the log with the same fold, so it is close to a tautology.

**Recommendation:**

- Add a per-kind table to spec §5: idempotent, reconciling or unsafe, and how each kind recovers.
- Pass each worker the id of the effect it replaces.
- Key a worktree by its instance and attempt.
- `integrate` first clears a merge of its own that it left unfinished.
- Give the simulator a world model (fake git with branches, merges and worktrees), and crash it between any two git commands. I7 then compares the state reached after a crash with the state of the run without one.

**Owners:** spec (P2 standard), P3, test suite.

**F5. Git runs synchronously in the engine process.** S08; ADR-0004.

- `git.ts:41` uses `spawnSync`, with a bound of 120 s.
- The engine is one process that holds every run, with `/livez` and the command endpoints. One slow git command blocks all of them for up to two minutes.
- Synchronous git calls blocking the event loop were the measured root cause of S08 (17.9 s blocked).

**Recommendation:**

- Use an async `spawn` with the same bound and the same pure result reader.
- Add a standard rule (A7 below) that bans synchronous process and file I/O on a service's serving path, enforced by lint (`no-restricted-imports` on `spawnSync`, `execSync` and `*Sync` in service source).

**Owner:** P3.

**F6. Commands and outcomes the scenarios need are missing.**

| Missing | Scenarios | Today |
|---|---|---|
| **Abandon**, ending a run with who did it and why | S02, S09, S29, S31 | No command. `RunEnded` only comes from an End. A halt offers Retry alone. |
| **Restart and Continue lineage**: `restartOf`, `continues`, carried instances marked as carried | S13, S14, S39.6 | `StartRun` has no field for either, and no event marks carried work. |
| **Integrate: nothing to merge** | S06, S23 | `save` returns the branch even when nothing was committed. Merging an empty branch answers `ok: true`, so an empty item reads as "integrated". |
| **A stopped instance** | S05 | After Stop, instances stay `working`. Only `run.stopped` says otherwise. That is a state implied by a mix of flags, against D2. |
| **`join: first`: the losers stop** | S39.4 | The spec lets copies that are already working run their whole nested workflow; S39.4 wants no new turn after the first is done, shown as cancelled. **This needs assaf's decision.** |
| **Required inputs** | S35 | The plan declares no inputs, so the engine cannot refuse an empty required one. |

**Owners:** contracts and engine core; assaf (`join: first`).

**F7. Usage is too thin to price.** S19, S21, S43.

- `tokens` is `{ input, output }`, both on the turn result and in `Progress.usage`.
- S19 and S21 need cache read and cache write as separate counts.
- Pricing needs the model each turn ran on, and nothing records it.

**Recommendation:**

- Usage becomes `{ input, output, cacheRead, cacheWrite }`.
- The turn result records `model`.
- Cost is computed from the log by Insights, so the app, API, MCP and CLI can't disagree.
- An interrupted turn's last usage report is counted once (S43).

**Owners:** contracts, P3.

**F8. Inputs from outside are not all bounded.** R5, R4.

- An item list has no length limit.
  - **(probe):** a 6,000-item list made the run `RunFaulted`: "the scheduler took 10000 actions without coming to rest".
  - A legitimate input is reported as an engine bug, and nothing can move a faulted run on.
- `checkRunPlan` does not refuse a nested workflow that runs itself.
  - **(probe):** `main` with a step that runs the workflow `main` passed `checkRunPlan`. It would open scopes until bound B1 is reached.

**Recommendation:**

- Add `PLAN_LIMITS.items` and a nesting depth limit.
- A list over the limit halts its step, naming the limit, so Retry works after a fix.
- `checkRunPlan` refuses cycles among nested workflows.
- B1 applies per decision, not per pump, so it measures the scheduler rather than the size of the input.

**Owners:** contracts, engine core.

**F22. Secrets can enter the log and prompts.** SE2.

- `params` ("repository values a brief names") are copied into `RunStarted`, which is kept forever.
- They are also filled into prompts. Nothing marks a value as secret.

**Recommendation:**

- Params are typed: plain, or secret.
- A secret is stored in the log by name only. A worker resolves it when it uses it, and it reaches a prompt only where the workflow says so explicitly.

**Owners:** contracts, P4 (secret store), P2 (rule).

### Medium

**F9. Messages between agents are outside the engine.** S18, S39.5.

- The plan's `talksTo` and `startedBy` are never read by the engine.
- A message connection works only through the harness's own tool (SendMessage, Agent). That is Claude-specific, so the design is not harness-agnostic.
- The log can never say whether a message was delivered or never read.

**Recommendation:** an ADR, either way.

- Either a message is an engine effect (`deliver`), with `MessageDelivered` or `MessageDropped` events;
- or it is stated as out of scope, with that reason recorded.

**F10. The fold silently ignores events it can't place.**

- `state.ts:303`, `:313` and `:405` (and others) skip an event that names an unknown instance or item.
- Only the engine writes the log, so such an event is corruption or a bug, and R6 says an impossible state is a fault.

**Recommendation:**

- Keep the silent skip only for the expected case: an answer to an effect that was given up.
- Everything else is an `EngineFault` on `open`.

**F11. A failed append leaves the run hanging, and a second engine doesn't stop.**

- In `runtime.ts`, `answered()`: when the append fails, `onError` is called. The effect then stays in flight with no worker, which breaks I8 at run time, until the process restarts.
- The SQLite primary key `(run, seq)` does fence out a second writer, which is good. But the engine that loses the race only reports an error; it keeps running.

**Recommendation:**

- On any failed append, the `Run` closes itself and reports not-ready.
- The process reopens the run from the log.
- Add a lease per run before a second process is allowed. This belongs in the A6 table (P4).

**F12. Steering words reach the agent before they are recorded.**

- `runtime.ts:187` hands the text to the worker, and only then commits `Messaged`.
- If the append fails, the agent has acted on words the log doesn't have.

**Recommendation:** record first, then deliver. A failed delivery is recorded as such.

**F13. Placeholders are not part of the contract.** S22.

- `{attempt}` is filled only in script arguments and paths, not in agent outputs or briefs.
- `fill` doesn't know `{step}`.
- An unknown `{x}` reaches a worker as it is, with no error.

**Recommendation:**

- The contract lists the placeholders allowed in each field.
- `checkRunPlan` refuses any other.
- There is one expander.

**F14. E3 turns free text into control flow.**

- Whether a turn "asks the person" is decided by finding a `?` in its last paragraphs.
- When every output is there and `canAsk` is false, a real question is dropped without a word.
- I agree with the register: this is the most important assumption to decide. I recommend its listed alternative, a declared question output that the agent writes. It is deterministic, harness-agnostic, and adds no words to the prompt.
- **Owner:** assaf.

**F15. Run files live in the person's own checkout.**

- E14 and `RunPlace.folder` put item lists, copies, reports and gathered outputs under `.work/runs/<run>/` in the repository's main working folder.
- The engine therefore writes into the person's working copy.
- Those files are run data that no service store owns. That goes against ADR-0008 and R11, and S45 ("data lives in the server's own stores, not in the repo's working folders").

**Recommendation:** an ADR on where run files live. For example, a per-run workspace the Repos service owns, with the artifacts a run made kept in a store.

**F16. The worker contract isn't a contract.**

- `Workers`, `WorkerCtx` and `LogStore` are TypeScript interfaces in `@flowbench/engine`, not versioned schemas in `@flowbench/contracts`.
- The planned node agent (`arch/01-services.md`: Go, with an ACP adapter) can't implement them.

**Recommendation:** a `worker/1` contract covering perform, progress, permission, steering and abort, with its own hello check.

**Owner:** P4.

**F17. How stored events evolve is undefined.**

- Logs are kept forever, and every event is a `strictObject`.
- Neither `RunStarted` nor the store records which `engine/1.x` wrote the run.
- Renaming or tightening any field makes every old log unreadable (`EngineFault` on open).

**Recommendation:**

- An ADR: events change only additively within a major version.
- `RunStarted` records the contract version.
- Upcasters handle older versions.
- Golden old logs are kept as test fixtures.

**Owner:** P2.

### Low

- **F18.** `welcome` (`envelope.ts`) accepts any minor of the same major. A client that needs 1.3 is welcomed by a 1.1 service. It should accept only when the service's minor is at least the client's.
- **F19.** `fail()` and `ContractError` mark `conflict` as retryable (`envelope.ts:101`). "Answered already" and "has already started" never succeed on a retry, so a client that honours `retryable` loops forever.
- **F20.** The order of the queue for places isn't specified. `decide` picks by item number, while S12 expects a retried copy to go ahead of copies not yet started. Write the rule in the spec, either way.
- **F21.** Choices with no entry in the register (R10):
  - a check's output cut to its last 4,000 characters;
  - `lastLines` keeping 3 lines and 400 characters;
  - the first 3 conflict files named;
  - list markers stripped from item lines in gather headings;
  - `/^success$/i` read as success.

## The standard (PR #84)

The standard is strong:

- the rules are traceable to their sources;
- most are enforced by a tool;
- the A2 and A3 dependency checks and the TS1 to TS3 checks are real;
- ADR-0009 and ADR-0010 are well argued.

These gaps keep it from carrying the bar on its own:

| # | Gap | Proposal |
|---|---|---|
| G1 | **R9 and D1 promise a trace table that doesn't exist.** `engine-spec.md` lists invariants, but no rule names its test, and no scenario is mapped to a test: only S07 is cited by any engine test. | A table in the spec, rule → test and scenario → test. `check:standard` checks that every named test exists. The scenario map below is a start. |
| G2 | No rule on effects across a crash (F4). | **D6.** Every effect kind states whether it is idempotent or how it reconciles, and the simulator proves it against a world model with crash points between side effects. |
| G3 | No rule on performance or a blocked event loop (F5, S08). | **A7.** Service budgets (S08's table) are service-level objectives with a load test in CI. No synchronous I/O on a serving path, enforced by lint. |
| G4 | R4 proves only what comes in (F2). | **R4b.** Whatever a service writes to its store or sends is proven by the contract it will be read with. |
| G5 | No rule on how stored data evolves (F17). | Covered by an ADR, plus a test that reads golden old logs. |
| G6 | Decisions are in force before they are approved. ADR-0001 and ADR-0007 are Proposed, and so are E1–E17 (except E10) and C1–C5, yet the code runs on all of them. | Either assaf approves them, or the code that relies on them is marked as relying on them, as R10 says. A gate check can list the Proposed items the code still relies on. |
| G7 | **Missing ADRs** for decisions that have already been made in code or are needed next. | E3 question detection (F14); where run files live (F15); how the item reaches the agent (F1); Abandon, Restart and Continue (F6); messages (F9); the worker contract (F16); identity and sign-in (S45); concurrent saves in the Registry (S44); `join: first` semantics (F6). |
| G8 | D2 joined the standard while the engine breaks it (F6, "stopped"). | Add a review checklist line: list every boolean on the state that changes what a status means. |
| G9 | The A6 failure model covers the engine core only. | One for each worker kind (git, scripts, agent runner), and a row for "a worker is half done when the engine crashes". |

## Stress properties A–E

| Property | State | Why |
|---|---|---|
| **A.** One source of truth for a run's state | Holds for the engine | Every view folds one log. Two caveats: a halt is an instance status while a question is an item, so "needs you" has two sources (S03, S10); and run files in the checkout are a second truth (F15). |
| **B.** An identity for each unit of work | Holds | `ids.ts` is the only serializer. Attempts are counted in the log. |
| **C.** Runs pinned to an immutable version on the server | **Does not hold** | F3. Only the plan is frozen, and the Registry that stores versions (P6) is not built. |
| **D.** One scheduler with a single git writer | Partly | One scheduler: yes. One git writer per run, inside one process (`Workspace.one`). Runs on the same repository, and two processes, are not serialized (S11, S39.9). |
| **E.** One engine API | Designed, not built | The envelope exists. Idempotency keys are optional, and there is no Gateway yet (P4). |

## Principles

| Principle | Verdict |
|---|---|
| The engine runs exactly what the workflow defines | Mostly. The engine never redoes or reorders work by itself (E10), and its policy comes from the plan. Open: the `join: first` semantics (F6) and E3's text heuristic (F14). |
| No platform tokens in prompts | **Broken**: F1. |
| Generic and harness-agnostic | Partly. The ACP stop reasons are generic (E7). But agents are resolved as `.claude/agents` files (F3), and messages depend on Claude tools (F9). |
| Services own their data | Partly. The log store is the engine's own. But run files sit in the user's checkout (F15), the run's place is not in the log (F3), and secrets can enter the log (F22). |
| Nothing in the browser | Not the engine's to break. It is P6's Registry. S40–S42 hold only once it is built. |

## Scenario map: the design decision that makes each one pass

Status:

- **Covered:** a decision that is built makes it pass.
- **Partly:** the decision is right, but a part is missing.
- **Gap:** the contracts lack what it needs.
- **Elsewhere:** not an engine matter; the owner is named.

| Id | Decision that makes it pass | Status | What is missing |
|---|---|---|---|
| S01 | A gate answer's route carries the comment as loop feedback, added to the next fresh turn (`decide.gate` → `LoopWentBack.feedback` → prompt). Spec §4 Gate and Loops. | Covered | The gate's "try n of m" is derived by clients from `LoopWentBack`. |
| S02 | `RetryPressed` + `LoopWentBack` count 1 on a loop that ran out of tries (spec §6). | Partly | Abandon (F6). `Halted` names the loop but not its target or remaining tries, so the card must work them out. |
| S03 | One truth: needs-you = an open item (ADR-0002). | Partly | Halts are not items (A caveat). The event stream to clients is P4. |
| S04 | `Run.serial`, and a second `Answered` is refused as `conflict`. | Covered | Pushing "answered elsewhere" to the terminal is P4's stream. |
| S05 | `Stopped` / `Resumed`; E11 (an interrupted turn starts afresh); finished instances are untouched. | Partly | No stopped status (F6, D2). No abort grace is stated for agent turns. |
| S06 | E5 (a loop try may keep its output), E6. | Gap | Integrate has no "nothing to merge" outcome (F6). |
| S07 | E6: repetition counted per cause, the missing outputs. | Covered | Tested in the engine tests. |
| S08 | Not a design decision yet. | Gap | `spawnSync` git (F5); no budgets in the standard (G3). |
| S09 | E10: a conflict halts, naming the files; `Halted.redo` makes a new worktree from the run branch's head. | Covered | Abandon (F6). |
| S10 | Each halt has one instance id. | Elsewhere (P5) | The app opens the same card everywhere. |
| S11 | `Workspace.one`: one git move at a time per run. | Partly | Not across runs on one repository, or across processes (D). |
| S12 | Places per group (I1), `WaitingForSlot`, `SlotTaken`. | Covered | Queue order (F20). |
| S13 | `RunStarted` freezes the plan. | Gap | The harness hash and `restartOf` (F3, F6). |
| S14 | — | Gap | Continue and carried instances (F6). |
| S15 | — | Partly (P5, P6) | Project and workflow ids in `RunStarted` (F3). |
| S16 | Answers go to the engine, drafts to the Registry (ADR-0003). | Elsewhere (P5, P6) | — |
| S17 | The `work` effect: the end notice is built from what the repository holds. | Covered | — |
| S18 | — | Gap | Messages (F9). |
| S19 | Every turn's usage is in the log, across tries. | Partly | Cache tokens (F7). |
| S20 | `Progress.usage` tokens, recorded live. | Partly | Cache tokens (F7). |
| S21 | — | Gap | The model and cache tokens per turn (F7). |
| S22 | Output paths filled per item. | Partly | Placeholders (F13). |
| S23 | The `integrate` result is `ok` or a conflict with its files. | Partly | "Nothing to merge" (F6). |
| S24 | `ScopeOpened.copy` (id, n, line). | Covered | Labels are the app's (P5). |
| S25 | The question text is carried exactly. | Partly (P5) | Parsing the choices; E3 (F14). |
| S26 | — | Gap | F1 and F15: the paths and the item reach the agent through prompt rewriting. |
| S27 | — | Gap | The model and tools are not pinned or recorded per turn (F3). |
| S28 | Events with seq per stream (ADR-0003). | Elsewhere (P5) | — |
| S29 | — | Gap | Abandon with `by` and a reason; identity (F6, S45). |
| S30 | ADR-0008: versions live on the server. | Elsewhere (P6) | — |
| S31 | Loop budget, halt on exhaustion, Retry resets once (spec §4, §6). | Partly | Abandon (F6). |
| S32 | No shell strings (SE3); worktree names made safe. | Covered | Untested on Windows with the new engine. |
| S33 | Everything above, end to end. | Elsewhere (P5, P7) | Can't be judged before the cut-over. |
| S34 | Scopes in scopes; loop counters per scope, which start again inside each pass (spec §4). | Covered | Simulated with nested plans. |
| S35 | `StartRun` is checked; Stop then Resume (E11). | Partly | Required inputs (F6). |
| S36 | — | Elsewhere (CLI, P4/P5) | — |
| S37 | — | Elsewhere (editor, compiler) | — |
| S38 | — | Elsewhere (app) | — |
| S39 | 1: places per group (I1). 2, 3: loops per scope, with resets. 7: log and replay. 8: `serial`. | Partly | 4: `join: first` (F6). 5: messages (F9). 6: Continue (F6). 7: effects across a crash (F4). 9: synchronous git and runs on one repository (F5, D). |
| S40 | ADR-0008 | Elsewhere (P6) | — |
| S41 | ADR-0008 | Elsewhere (P6) | Drafts kept on the server: their autosave is not in any contract yet. |
| S42 | Envelope: "a query changes nothing". | Elsewhere (P6) | Test it: no write on any query path. |
| S43 | Crash → `open` → `Resumed`; the log is the truth (ADR-0002). | Partly | F4 (effects run twice), F11 (append failure), F7 (an interrupted turn's tokens). |
| S44 | — | Gap (P6) | Optimistic concurrency on save: a base version on each save, refused when stale. Needs an ADR. |
| S45 | ADR-0008, A5 config from the environment. | Gap | Identity and sign-in; run files in the repository (F15); absolute paths in prompts (F1); transcripts read from the home folder (agent runner). |

Totals:

| Status | Scenarios | Count |
|---|---|---|
| Covered | S01, S04, S07, S09, S12, S17, S24, S32, S34 | 9 |
| Partly | S02, S03, S05, S11, S15, S19, S20, S22, S23, S25, S31, S35, S39, S43 | 14 |
| Gap | S06, S08, S13, S14, S18, S21, S26, S27, S29, S44, S45 | 11 |
| Elsewhere | S10, S16, S28, S30, S33, S36, S37, S38, S40, S41, S42 | 11 |

## Who owns what

| Finding | Owner |
|---|---|
| F1, F2, F6, F8, F10, F12, F13 | Engine core. There is no thread of its own since #81 merged: P3, unless the coordinator assigns one. |
| F3 | Contracts and compiler, plus P3 (harness check) and P4 (place) |
| F4, F5, F7, F11, F15, W16 | P3 (workers), with P4 for leases and the process |
| F9, F14, `join: first`, F15 | Decisions for assaf, as ADRs |
| F16, F22, S45 identity, idempotency keys | P4 (process and Gateway) |
| F17, F18, F19, F21, G1–G9 | P2 (standard) |
| Generator gaps (all Route variants), world-model fakes, scenario → test map | Test-suite thread |
| S40–S44 (concurrent saves, queries never write, project id on runs) | P6 (Registry) |

## For the P4 thread: findings with no owner yet

When the engine process and Gateway thread (P4) starts, it picks these up. None of them has a thread today.

| Finding | What P4 needs to build |
|---|---|
| F3 (Blocker) | `RunStarted` freezes the harness hash, the run's place (repository, base commit, run branch), the capability bindings, and the project and workflow ids. Workers check the harness before they act. The contract part goes with the compiler, which must write the hash. |
| F16 | A `worker/1` contract in `@flowbench/contracts` (perform, progress, permission, steering, abort, hello) so a worker can live in another process or language. |
| F22 | Params typed as plain or secret. A secret is kept by name in the log and resolved by the worker when it is used, from a secret store P4 owns. |
| Leases (F11) | One engine process per run. A second process can't take a run without a lease, and the process that loses one closes its `Run`. |
| Idempotency keys | `idempotencyKey` is required on every command at the Gateway. A repeated key gets the first answer back, not a refusal. |
| Identity (S29, S45) | Every request is tied to a signed-in user. `Answered.by`, `Messaged.by`, Abandon and Retry record who acted. One user's runs aren't visible to another. Needs an ADR. |
