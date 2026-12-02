# Regression scenarios from stress iterations 1–6, plus deployment readiness

This folder holds 39 scenarios (S01–S39) taken from hands-on stress testing of FlowBench on 2026-12-02, plus 6 deployment-readiness scenarios (S40–S45) for the hosted, service-based design. In those tests, real runs were driven through the app, the CLI and MCP, using real workflows and real models (mostly Haiku). Each scenario is a plain file stating:

- the workflow;
- the steps a person takes;
- what went wrong (or what must keep working);
- what should happen.

The files describe behaviour only. They do not depend on any engine's internals, so the same scenarios can judge the old engine and the new one.

## Layout

| Path | What |
|---|---|
| `cases/NN-*.md` | One scenario per file. The YAML front matter holds `id`, `title`, `area`, `found`, `severity`, `old_engine` (its status on the old engine), `workflow`, `repo` and `needs`. |
| `workflows/*.json` | The real `flowbench.workflow/v1` definitions those runs executed, copied from each run's pinned `definition.json`. All pass `parseWorkflow` and `validate` with no errors. |
| `tools/mock-tracker.mjs` | A local stand-in for an issue tracker, served as a stdio MCP server. Items live in `$MOCK_TRACKER_FILE`. `workflows/ship-v2.json` refers to it as `${FLOWBENCH_MOCK_TRACKER}`. Never use a real Jira or GitHub tracker in tests. |

## Workflow fixtures

| File | Harness | Shape |
|---|---|---|
| `mini.json` | mini 0.1.0 | writer → gate (reject loops back, max 2) |
| `stress.json` | stress 0.1.0 | asker (questions) → planner → dispatch fanOut 2 → check (fail loops, max 2) → reviewer → gate; a message edge planner → writer |
| `copies.json` | copies 0.1.0 | lister → dispatch fanOut 2 of nested `one` (writer → check, fail loop max 3) → gate (reject loops to lister, max 2) |
| `fruit-note.json` | ship 0.1.1 | the iteration-4 warm-up (agent → gate) plus an early ship |
| `feature-lab-v3/v4/v5.json` | feature-lab 0.1.2–0.1.4 | planner → dispatch **fanOut 4** of `implement-task` (implementer → npm test check, fail loop max 2) → after → reviewer → gate "Ship it?" (reject loops to planner, max 2); a message edge reviewer → planner |
| `feature-lab-v6.json` | feature-lab 0.1.5 | the same with **fanOut 1** |
| `feature-lab-v8.json` | feature-lab 0.1.7 | the same with **fanOut 2** |
| `doc-pass-v2.json` | doc-pass 0.1.1 | script → dispatch fanOut 4 of `document-module`, which nests `check-docs` (check loop); glossary agent with a message edge; publish gate looping back to the copies |
| `ship-v2.json` | ship 0.1.16 | 6 workflows: spec, gates, plan, nested build with build-task copies (fanOut 10), merge into main, tracker ledger |

## Terms used in "How to check"

These are things any test can observe about a run, whatever the engine.

| Term | Meaning |
|---|---|
| Instance | One step, in one copy context, on one try: `workflow.step[copy chain]#attempt`, for example `implement-task.implement[2]#3`. |
| Agent turn | The interval during which an agent's model was working (session opened → turn ended). Count concurrency with these, never with step rows: a row may say "start" while the instance still waits for a place (see S12). |
| `instance-queued` / `instance-started` / `instance-ended` | Waiting for a place, got its place, finished (done, failed, halted, stopped, cancelled). |
| `decision-requested` / `decision-answered` | A gate, question, halt or permission waiting on a person, and its single answer. |
| `loop-taken` | A loop connection was followed, and the target will run again (with the comment it carries). |
| `integrated` / `conflict` | A copy's branch merged into the run branch, or not. |
| `run-started` (definition hash, version) / `run-ended` (result, notice) | The run's pinned definition, and its end. |
| Facts | Ground truth the test reads itself: git commits, uncommitted files, files on disk. |

## Index

| Id | Scenario | Area | Severity when found | On the old engine |
|---|---|---|---|---|
| [S01](cases/01-gate-reject-comment-reaches-agent.md) | A gate reject comment reaches the looped-back agent word for word | engine | High when found, then withdrawn | passing |
| [S02](cases/02-retry-after-exhausted-loop.md) | Retry on an exhausted gate loop goes where its card says, with the comment and the budget it states | engine, app | High, then Low | partly fixed |
| [S03](cases/03-terminal-run-waiting-at-gate.md) | A run started from the terminal that waits at a gate shows needs-you, with cost and lanes | cli, app | High | fixed (PR #73) |
| [S04](cases/04-answered-elsewhere-race.md) | Two clients answer the same decision; one wins and the other is told at once | cli, app, engine | Low | partly fixed |
| [S05](cases/05-stop-mid-copy-resume.md) | Stop during copies, then Resume: finished work is kept, interrupted work redone, nothing reads as still running | engine, app | Medium | mostly passing |
| [S06](cases/06-looped-fanout-item-nothing-to-do.md) | A check fails because of one fan-out item; the item that already succeeded is not forced to ask a person | engine | Medium | partly fixed |
| [S07](cases/07-repeated-question-cap.md) | An agent that keeps asking the same thing in new words is halted after a fixed number of tries | engine | Medium | open |
| [S08](cases/08-parallel-starts-do-not-block.md) | Starting several runs at once does not block the server | perf | Medium | fixed |
| [S09](cases/09-fanout-same-file-conflict.md) | Parallel copies that edit the same file: conflicts halt clearly, and Retry redoes the copy on the current run branch | engine | High | passing (PR #77) |
| [S10](cases/10-halt-inside-copy-is-answerable.md) | A halt inside a copy can be opened and answered from every place that shows it | app | High | fixed |
| [S11](cases/11-parallel-retries-share-checkout.md) | Several Retries pressed at once never race on the run's git checkout | engine | Medium | not seen since iteration 4 |
| [S12](cases/12-retry-and-fanout-places.md) | A Retry takes a free fan-out place at once, waits visibly when there is none, and the limit always holds | engine, app | Medium | fixed (PR #78); visible wait (PR #80) not yet checked |
| [S13](cases/13-restart-pins-version.md) | Restart from scratch re-runs the version of the run it restarts, says so, and records it | engine, app | High | run fixed (PR #78); dialog (PR #80) not yet checked; no harnessHash |
| [S14](cases/14-continue-on-newer-version.md) | Continue on a newer version carries over only what it says, and marks what it carried | engine, reporting | Medium | open |
| [S15](cases/15-run-page-uses-the-runs-own-project.md) | A run's page shows the run's own project, workflow and version, whatever project is selected | app | High | partly fixed |
| [S16](cases/16-open-draft-does-not-block-answers.md) | An open workflow draft never blocks answering any run, in any tab | app | High | fixed (PR #78) |
| [S17](cases/17-honest-end-notice.md) | The closing notice tells the truth about the branch | reporting | Medium | fixed (PR #78) |
| [S18](cases/18-unread-messages-are-reported.md) | Messages are delivered as defined, and any never read are reported | engine, reporting | Low | open |
| [S19](cases/19-tokens-add-up-across-tries.md) | Per-agent tokens add up to the run's total, across loops, Retries and stops | reporting | Medium | fixed (PR #78) |
| [S20](cases/20-live-tokens-during-a-turn.md) | A working agent shows its token use live, from its first turn | reporting | Medium | open |
| [S21](cases/21-cost-matches-tokens.md) | Run cost equals the tokens priced at the model's rates, everywhere it is shown | reporting | Medium | open |
| [S22](cases/22-artifact-paths-and-made.md) | Each step lists the files it really wrote, with every path template expanded | reporting, app | Medium | partly fixed |
| [S23](cases/23-integrate-log-is-honest.md) | A failed integrate is never shown as merged | reporting, app | Medium | not checked again |
| [S24](cases/24-copies-can-be-told-apart.md) | Copies, and the agents and scripts inside them, can be told apart by their item | app | Medium → Low | partly fixed |
| [S25](cases/25-question-choices-as-buttons.md) | An agent's question that lists choices offers them as answers | app | Low | open |
| [S26](cases/26-brief-says-where-relative-paths-start.md) | A fan-out item's relative file path is resolved against its own worktree | engine | Medium | not checked again |
| [S27](cases/27-agent-model-and-tools-as-defined.md) | Each agent session uses the model and only the tools its definition gives it | engine (fidelity) | keep passing | passing |
| [S28](cases/28-new-card-shows-on-open-run-page.md) | A new card appears on a run page that is open on an earlier item | app | Low | open |
| [S29](cases/29-abandon-and-superseded-runs.md) | Abandon is recorded truthfully, and a run superseded by Continue stops asking for attention | app, reporting | Low | open |
| [S30](cases/30-version-history-lives-on-the-server.md) | Every saved version lives on the server; a fresh browser neither loses old graphs nor overwrites the catalog | app, storage | High | not checked again |
| [S31](cases/31-always-failing-check-breaker.md) | A check that always fails loops to its limit, then halts; Retry gives a fresh budget; Abandon ends the run | engine | keep passing | passing |
| [S32](cases/32-unicode-and-space-paths.md) | Repos and input files with spaces and non-ASCII characters work end to end | engine, app, cli | keep passing | passing |
| [S33](cases/33-ship-end-to-end-with-mock-tracker.md) | The full ship workflow from request to merged change, with a local mock tracker | end to end | keep passing | passing |
| [S34](cases/34-nested-in-nested-with-loops.md) | A nested workflow inside a nested workflow inside copies, with check loops and a gate loop | engine | keep passing | passing |
| [S35](cases/35-start-validation-and-stop-mid-turn.md) | The Run dialog refuses empty inputs; Stop mid-turn, then Resume, finishes cleanly | app, engine | Low | passing; dialog points open |
| [S36](cases/36-cli-command-forms.md) | The CLI accepts its command in every shell form | cli | Low | fixed |
| [S37](cases/37-editor-and-assistant.md) | Building a workflow in the editor and with the Assistant | editor | Medium / Low | open |
| [S38](cases/38-accessibility.md) | Every input and button has a unique, meaningful accessible name | app | Low | open |
| [S39](cases/39-coverage-gaps-not-yet-run.md) | Shapes no stress run has covered yet: nested copies, join first, gate in a loop, crash, many runs | engine | coverage gap | never run |

### Deployment readiness (added for the hosted, service-based design)

| Id | Scenario | Area | Severity | On the old engine |
|---|---|---|---|---|
| [S40](cases/40-fresh-browser-sees-everything.md) | A fresh browser shows every project, version, run and chat exactly as the server has them | deployment, storage | High | fails |
| [S41](cases/41-cleared-browser-loses-nothing.md) | Clearing the browser's storage loses nothing, including an unsaved draft | deployment, storage | High | fails |
| [S42](cases/42-opening-the-app-never-writes.md) | Opening and browsing the app never writes server data; only a person's save does | deployment, storage | High | fails |
| [S43](cases/43-service-restarts-lose-nothing.md) | Restarting any service, or the whole server, mid-run loses nothing, and runs carry on | deployment, engine | High | partly |
| [S44](cases/44-two-browsers-editing-at-once.md) | Two browsers editing the same project at once never silently overwrite each other | deployment, editor | High | not tested |
| [S45](cases/45-served-from-another-host.md) | The app works when it is served from a different machine than the browser and the repos | deployment | High | fails by design |

## Withdrawn findings (left out on purpose)

- Iteration 1 #3: "cost about 6–8× too low". I had priced at Haiku 4.5 rates. The Haiku cost issue in S21 is a separate, later finding.
- Iteration 1 #12: "the transcript's attempt number doesn't advance". log.md counted correctly.
- Iteration 6: "3 copies at once with fanOut 2". Timed by agent turns, the limit held. This led to S12 case B (a queued Retry looked as if it was running).

## Evidence

The raw evidence stays on the tester's PC under `D:\programing\FlowBench\stress\iter-N\` (`report.md`, `raw/`, `shots/`). It includes run snapshots (`final-<rid>.json`), poller timelines, fidelity audits, transcripts' token counts and screenshots. Ask for any file by scenario id.
