# ADR-0002: A run's state is a fold over an append-only event log, with one scheduler

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** assaf, 2026-12-02 (in the project thread: "whatever you think is best" on the engine plan)

## Context

Seven stress iterations found about 45 issues. Every one traced back to five missing properties (handoff §8): one source of truth for a run's state, an identity for each unit of work, runs pinned to an immutable version, one scheduler that owns concurrency, and one engine API. Run truth lived in five places (fb.sh files, a run record JSON with 37 save points, `log.md`, git refs, and server memory).

## Decision

- A run is an append-only list of events with gap-free sequence numbers. Its state is `fold(log)`, and `apply` is the only code that changes state.
- `RunStarted` freezes the run plan, the version, inputs and repository params. Nothing is read from anywhere else later.
- One pure scheduler, `decide(state)`, returns the next single action. Effects are recorded as intents (`EffectRequested`) before they happen, and answered once.
- A deterministic simulator checks invariants I1–I12 on real and generated plans, with crashes and replays.
- The contract is `docs/engine-spec.md`.

## Consequences

- A crash loses nothing: the log is replayed and the same state comes back (I7).
- Every view reads one truth, so views can't disagree.
- Each event type is a contract. Changing one needs a migration of stored logs.

## Alternatives considered

- **Patch the existing engine bug by bug**: rejected by assaf ("we are patching holes in a strainer").
- **A database row per run, updated in place**: no history, and a crash mid-update leaves a state no one wrote.
- **Temporal or Zeebe as the engine**: proven, but a server to run beside FlowBench, and their workflow model is not ours. Their ideas (event history, deterministic replay) are taken.
