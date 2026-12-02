# Scenario → test trace

Each scenario (S01–S45, `cases/`) and the tests that hold it: a test file from the repository root
and a part of the test's title, as `check:standard` reads them (packages/checks/src/trace.ts). The **Review** column is the status the independent design review gave it
(`docs/reviews/2026-12-02-design-review.md`, PR #85): what the design covers today. A scenario with no
test has a reason in the last column; most wait on a contract or on a service that does not exist yet.

| Id | Review | Tests | Not tested yet, and why |
|---|---|---|---|
| S01 | Covered | `tests/services/engine/scenarios.test.ts` › S01 (RC1) | — |
| S02 | Partly | `tests/services/engine/scenarios.test.ts` › S02 (P) | Abandon (F6) has no command yet. |
| S03 | Partly | `tests/services/engine/log-and-fold.test.ts` › a second engine that opens a run waiting on the person sees the same question, and can answer it (S03) | The stream to clients is the gateway's (P4). |
| S04 | Covered | `tests/services/e2e/app.test.ts` › S04: two people answer the same question at once; `tests/services/engine/contract.test.ts` › answer: allowed once for an open item | e2e switches on with the gateway. |
| S05 | Partly | `tests/services/engine/durability.test.ts` › a Stop during work keeps finished work and redoes only what was interrupted (S05) | A stopped status (F6, D2). |
| S06 | Gap | `tests/services/engine/scenarios.test.ts` › S06 (P) | "Nothing to merge" (F6) has no contract. |
| S07 | Covered | `tests/services/engine/scenarios.test.ts` › S07 (P, E3): an agent that ends without its output; `tests/services/engine/scenarios.test.ts` › S07 (E3): the same question file is asked once; `packages/engine/test/engine.test.ts` › a "?" in the reply asks nothing; `packages/engine/test/engine.test.ts` › a question file left as it was is not asked again | — |
| S08 | Gap | — | Needs a timing budget, which R8 keeps out of tests: it belongs in a benchmark (G3). |
| S09 | Covered | `tests/services/engine/scenarios.test.ts` › S09 (P, RC5) | — |
| S10 | Elsewhere | `tests/services/engine/scenarios.test.ts` › S10 (RC3) | The card is the app's (P5). |
| S11 | Partly | — | Runs on one repository across processes (D, F5). |
| S12 | Covered | `tests/services/engine/scenarios.test.ts` › S12 (RC2); `tests/services/engine/stress.test.ts` › a list of 200 items under the plan | Queue order (F20) is not specified. |
| S13 | Gap | `tests/services/engine/scenarios.test.ts` › S13 (RC4) | The harness hash (F3): no field to test. |
| S14 | Gap | — | Continue and carried instances (F6): no contract. |
| S15 | Partly | — | Project and workflow ids in `RunStarted` (F3). |
| S16 | Elsewhere | `tests/services/services/per-service.test.ts` | P5, P6. |
| S17 | Covered | `tests/services/engine/scenarios.test.ts` › S17 (RC5) | — |
| S18 | Gap | — | Messages between agents (F9): no contract. |
| S19 | Partly | — | Tokens summed across tries: a test to write; cache tokens (F7). |
| S20 | Partly | `tests/services/workers/agent.test.ts` › reports its live story while it works | Cache tokens (F7). |
| S21 | Gap | — | Model and cache tokens per turn (F7). |
| S22 | Partly | — | Placeholders (F13). |
| S23 | Partly | `tests/services/workers/workspace.test.ts` › integrate | "Nothing to merge" (F6). |
| S24 | Covered | `tests/services/engine/scenarios.test.ts` › S24 (RC3) | — |
| S25 | Partly | — | Choices as buttons are the app's (P5); E3 (F14) is assaf's. |
| S26 | Gap | — | F1, F15: paths reach the agent through the prompt. |
| S27 | Gap | `tests/services/engine/scenarios.test.ts` › S27: each agent turn runs the agent the definition names | Model and tools pinned per turn (F3). |
| S28 | Elsewhere | `tests/services/e2e/app.test.ts` › events since seq n are exactly the events after n | P5. |
| S29 | Gap | — | Abandon with `by` and a reason (F6, S45). |
| S30 | Elsewhere | — | P6 (versions on the server). |
| S31 | Partly | `tests/services/engine/scenarios.test.ts` › S31 (P) | Abandon (F6). |
| S32 | Covered | `tests/services/e2e/app.test.ts` › S32: a data folder and repository path with spaces | Windows run on the new engine. |
| S33 | Elsewhere | `tests/services/e2e/app.test.ts` › a run goes from start to end through the gateway alone | Whole app (P5, P7). |
| S34 | Covered | `tests/services/engine/simulation.test.ts` › profile "${p.name}" | The "deep" profile runs scopes in scopes with loops. |
| S35 | Partly | `tests/services/engine/contract.test.ts` › start: refused when the run has started; `tests/services/engine/contract.test.ts` › stop and resume: only when running; `tests/services/e2e/app.test.ts` › a start that does not hold to the contract is refused as invalid | Required inputs (F6). |
| S36 | Elsewhere | — | CLI (P4, P5). |
| S37 | Elsewhere | — | Editor and compiler. |
| S38 | Elsewhere | — | App accessibility. |
| S39 | Partly | `tests/services/engine/stress.test.ts` › a list of 200 items under the plan; `tests/services/engine/simulation.test.ts` › runs every real workflow from the stress rounds; `tests/services/engine/durability.test.ts` › a crash between an effect's work and its record; `tests/services/engine/contract.test.ts` › answer: allowed once for an open item | Held: 1 places (stress), 2 and 3 loops per scope (simulation), 7 crash between work and record, 8 one answer at a time. Open: 4 `join: first` losers (assaf), 5 F9, 6 F6, 9 F5 and D. |
| S40 | Elsewhere | `tests/services/services/conformance.test.ts` › two copies on the same data folder both serve | Concurrent saves (P6). The case file is on assaf's PC (ba40707). |
| S41 | Elsewhere | — | Drafts on the server (P6). |
| S42 | Elsewhere | — | "A query changes nothing" will be a conformance test once a service binds (P6). |
| S43 | Partly | `tests/services/engine/durability.test.ts` › a crash at any event reaches the same outcome; `tests/services/engine/durability.test.ts` › a crash between an effect's work and its record; `tests/services/engine/durability.test.ts` › a crash while a person | Open: F11, F7. D6 is decided: a started turn or script halts after a crash and runs again only on Retry. |
| S44 | Gap | — | Optimistic concurrency on save needs an ADR (P6). |
| S45 | Gap | `tests/services/services/conformance.test.ts`; `tests/services/e2e/app.test.ts` › a secret given to the agent never enters the run log or an event | Held: data only in its folder, config from env, secrets kept out of the log. Open: identity and sign-in; F15, F1. |

## Findings the tests hold open

F2 (a pass route that halts) and F8 (bounds on lists and self-nesting) were held open here until
the engine fixes (#87) landed; their tests now pass unmarked.

These tests fail today on purpose (`it.fails`). Each one turns red when the bug is fixed, and that
is the signal to take its mark off:

- **Windows script arguments.** `workers/script` › "passes the arguments through exactly…" fails on
  Windows only: Git Bash expands `{run}` to `run` before the script sees it. engine-node should turn
  that off for the scripts it starts (`MSYS=noglob`).

**Done again after a crash.** Decided (D6): a turn or a script that had started when the engine
went down halts its step and runs again only on Retry. `engine/durability` checks that across its
crash sweep, and that the sweep does reach such halts (`REDONE_ONLY_ON_RETRY`).
