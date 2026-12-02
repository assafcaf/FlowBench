# ADR-0012: Stored events evolve only by adding, and every log names its contract version

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the coordinator, on assaf's standing delegation of 2026-12-02 ("one session which has my approval to do whatever he see fit"); the independent review (PR #85) raised no objection

## Context

Run logs are kept for as long as their runs matter, and the engine reads them back on every open. Today nothing says how an event type may change. A change that renames or removes a field would make every older log unreadable, and `open` would fault (design review G5, F17).

## Decision

- Within a contract major, an event type only gains optional fields. Nothing is renamed, removed or given a new meaning.
- `RunStarted` records the engine contract version the log was written with.
- Readers stay strict (R4): an event with a field the reader does not know is refused, never skipped. So a reader opens a log only when its own contract minor is at least the minor in `RunStarted`; an older reader refuses a newer log as `incompatible`, naming both versions, instead of faulting on its first unknown field.
- A breaking change is a new major, with an upcaster that turns each older event into the new shape when it is read. The stored log is never rewritten.
- Golden logs from every released major are kept as fixtures, and the engine must open each of them.

## Consequences

- Old runs stay readable across upgrades, and a crash replay never depends on the version that wrote the log.
- Each major costs an upcaster and its tests.

## Alternatives considered

- **Migrate stored logs in place on upgrade**: rewrites the only truth, and a failed migration loses it.
- **No rule, fix breakage when it happens**: the breakage is found when someone opens an old run.
