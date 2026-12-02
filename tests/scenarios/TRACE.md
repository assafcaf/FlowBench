# Scenario → test trace

Each scenario (S01–S45, `cases/`) and the tests that hold it, in `tests/services` unless the path
says otherwise. The **Review** column is the status the independent design review gave it
(`docs/reviews/2026-12-02-design-review.md`, PR #85): what the design covers today. A scenario with no
test has a reason in the last column; most wait on a contract or on a service that does not exist yet.

| Id | Review | Tests | Not tested yet, and why |
|---|---|---|---|
| S01 | Covered | `engine/scenarios` › S01 | — |
| S02 | Partly | `engine/scenarios` › S02 | Abandon (F6) has no command yet. |
| S03 | Partly | `engine/log-and-fold` › "a second engine that opens a run waiting on the person…" | The stream to clients is the gateway's (P4). |
| S04 | Covered | `e2e/app` › S04; `engine/contract` › "answer: allowed once…" | e2e switches on with the gateway. |
| S05 | Partly | `engine/durability` › "a Stop during work keeps finished work…" | A stopped status (F6, D2). |
| S06 | Gap | `engine/scenarios` › S06 | "Nothing to merge" (F6) has no contract. |
| S07 | Covered | `engine/scenarios` › S07 (two tests); `packages/engine/test/engine.test.ts` | — |
| S08 | Gap | — | Needs a timing budget, which R8 keeps out of tests: it belongs in a benchmark (G3). |
| S09 | Covered | `engine/scenarios` › S09 | — |
| S10 | Elsewhere | `engine/scenarios` › S10 (the engine part) | The card is the app's (P5). |
| S11 | Partly | `workers/workspace` (one move at a time per checkout) | Runs on one repository across processes (D, F5). |
| S12 | Covered | `engine/scenarios` › S12; `engine/stress` › 200 items | Queue order (F20) is not specified. |
| S13 | Gap | `engine/scenarios` › S13 (the plan is frozen) | The harness hash (F3): no field to test. |
| S14 | Gap | — | Continue and carried instances (F6): no contract. |
| S15 | Partly | — | Project and workflow ids in `RunStarted` (F3). |
| S16 | Elsewhere | `services/per-service` (todo: Registry drafts) | P5, P6. |
| S17 | Covered | `engine/scenarios` › S17 | — |
| S18 | Gap | — | Messages between agents (F9): no contract. |
| S19 | Partly | `engine/simulation` (tokens in every turn result) | Cache tokens (F7). |
| S20 | Partly | `workers/agent` › "reports its live story…" (usage) | Cache tokens (F7). |
| S21 | Gap | — | Model and cache tokens per turn (F7). |
| S22 | Partly | `engine/simulation` (fidelity: outputs per item) | Placeholders (F13). |
| S23 | Partly | `workers/workspace` › integrate | "Nothing to merge" (F6). |
| S24 | Covered | `engine/scenarios` › S24 | — |
| S25 | Partly | — | Choices as buttons are the app's (P5); E3 (F14) is assaf's. |
| S26 | Gap | — | F1, F15: paths reach the agent through the prompt. |
| S27 | Gap | `engine/scenarios` › S27 (agent and brief as defined) | Model and tools pinned per turn (F3). |
| S28 | Elsewhere | `e2e/app` › "events since seq n…" | P5. |
| S29 | Gap | — | Abandon with `by` and a reason (F6, S45). |
| S30 | Elsewhere | — | P6 (versions on the server). |
| S31 | Partly | `engine/scenarios` › S31 | Abandon (F6). |
| S32 | Covered | `e2e/app` › S32; `workers/agent` (Unicode prompt) | Windows run on the new engine. |
| S33 | Elsewhere | `e2e/app` › "a run goes from start to end…" | Whole app (P5, P7). |
| S34 | Covered | `engine/simulation` › profile "deep" | — |
| S35 | Partly | `engine/contract` › start, stop and resume; `e2e/app` › "a start that does not hold to the contract…" | Required inputs (F6). |
| S36 | Elsewhere | — | CLI (P4, P5). |
| S37 | Elsewhere | — | Editor and compiler. |
| S38 | Elsewhere | — | App accessibility. |
| S39 | Partly | 1: `engine/stress` (limits). 2, 3: `engine/simulation` profile "loopy". 7: `engine/durability` › "a crash between an effect's work and its record…". 8: `engine/contract`. | 4: `join: first` losers (assaf's decision). 5: F9. 6: F6. 9: F5, D. |
| S40 | Elsewhere | `services/conformance` › restart, two copies | Concurrent saves (P6). The case file is on assaf's PC (ba40707). |
| S41 | Elsewhere | — | Drafts on the server (P6). |
| S42 | Elsewhere | — | "A query changes nothing" will be a conformance test once a service binds (P6). |
| S43 | Partly | `engine/durability` (crash at every event; crash between work and record; answer half written) | F4 rule per kind (D6), F11, F7. |
| S44 | Gap | — | Optimistic concurrency on save needs an ADR (P6). |
| S45 | Gap | `services/conformance` (data only in its folder, config from env); `e2e/app` › secrets | Identity and sign-in; F15, F1. |

## Findings the tests hold open

These tests fail today on purpose (`it.fails`). Each one turns red when the bug is fixed, and that
is the signal to take its mark off:

- **F2.** `engine/routes` › "F2: a check whose pass route halts…". The route sweeps leave out that
  one shape until then (`KNOWN_F2`).
- **F8.** `engine/stress` › "F8: a list of 6,000 items…" and "F8: a plan whose nested workflow runs itself…".

**Done again after a crash.** `engine/durability` shows that a turn or a script can be carried out
twice when the engine dies between the work and its record. The spec allows that today
(`REDONE_BY_SPEC_TODAY`). Whether it should is decision D6.
