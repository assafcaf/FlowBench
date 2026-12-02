# ADR-0007: The engine reads only a proven run plan, and does not depend on the compiler

- **Status:** Proposed
- **Date:** 2026-12-02
- **Decided by:** waiting for assaf

## Context

If the engine imported the compiler, every compiler change could change how runs behave, and the engine could not be tested without it.

## Decision

- The engine's only input is a run plan, proven by `checkRunPlan` in contracts before a run starts and again when its log is read back.
- The engine does not depend on `@flowbench/core` (enforced by `architecture.json`).
- The compiler's tests write golden run plans, and the engine's simulator reads them, so the two meet only at the contract.

## Consequences

- The engine can be released and tested on its own.
- A plan shape the compiler adds is refused by the engine until the contract has it.

## Alternatives considered

- **The engine reads the workflow file and compiles it itself**: two places would decide what a workflow means.
