# ADR-0005: fb.sh is retired as a state store

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** assaf, 2026-12-02 (in the project thread: "whatever you think is best" on the engine plan)

## Context

`fb.sh`, dressed into each repository, kept run state in files of the user's repository. That made run behaviour depend on the repository, against the principle that the platform owns behaviour.

## Decision

- Run state lives only in the engine's log.
- Old runs are converted once into the event log.
- fb.sh keeps only its script and git helpers, which workers may call.

## Consequences

- A run's truth no longer lives in the user's repository.
- A one-time converter is needed, with its own tests.

## Alternatives considered

- **Keep fb.sh files as a read-only export**: possible later as a view of the log; it is not a source of truth.
