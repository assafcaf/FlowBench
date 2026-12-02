# ADR-0006: Run policy lives in the run plan

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** assaf, 2026-12-02 (in the project thread: "whatever you think is best" on the engine plan)

## Context

How often a failed check goes back to the agent, and how many identical endings halt a step, were engine constants. That is behaviour a workflow may want to set, and a constant hides it.

## Decision

- The run plan's `policy` holds `checkTries` and `sameAsks`.
- When a workflow sets none, the defaults are 2 and 3 (assumptions E1 and E2). With `sameAsks` = N, the person is asked N − 1 times, and the Nth ending halts the step.

## Consequences

- The engine has no policy of its own; each run carries the numbers it runs by, frozen in `RunStarted`.
- The defaults are assumptions and still need assaf's approval in `docs/assumptions.md`.

## Alternatives considered

- **Engine constants**: hidden from the workflow and the same for every run.
- **Project settings**: a run would then depend on settings that can change after it started.
