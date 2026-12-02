# ADR-0016: `join: first` cancels what began, and a turn or script that may have half-run is never redone on its own

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the coordinator, on assaf's standing delegation of 2026-12-02 (P8 card 1); assaf's decision card D6 (2026-12-02)

## Context

With `join: first`, items and copies already at work kept working after one was done, using machines and money for work the block no longer needed. After a crash, the engine asked again for whatever was in flight, so an agent turn or a script that had already acted outside the engine (a commit, a ticket, a message) could act twice without anyone seeing it.

## Decision

- Once one item or copy is done, one that never began is skipped. One that began (at work, waiting on the person, or halted) is **cancelled**: `Cancelled` is its own outcome, not skipped (it ran) and not failed (nothing went wrong). Cancelling a copy cancels everything inside it. Effects are given up and their workers told to stop, questions expire, and what it wrote stays on its branch. Only the done ones are merged or gathered.
- The engine records `EffectStarted` before a turn or a script reaches its worker. When the engine opens a run after a crash (`Resumed` with `crash`), a step whose turn or script had started halts, saying it may have done part of its work. The person's Retry runs it again from its brief. An effect never started, a check of an agent's outputs, git work and file reads are asked for again, because they are safe to repeat. After a person's Stop and Resume, what was stopped runs again.

## Consequences

- Runs stop paying for work the workflow said it doesn't need.
- The engine never repeats an outside action unseen. A crash costs a person's look and a Retry.

## Alternatives considered

- **Let at-work items finish** (the old rule): wastes their work and delays the block.
- **Redo after a crash, marked as maybe twice**: the repeat still happens, only labelled.
- **Redo silently** (the old E11): an outside action can happen twice with no trace.
