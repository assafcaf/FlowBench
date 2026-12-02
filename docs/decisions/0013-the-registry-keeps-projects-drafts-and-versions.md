# ADR-0013: The Registry keeps projects, one shared draft each, and frozen versions, in its own database

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the coordinator, on assaf's standing delegation, 2026-12-02. It meets the core principles: the Registry owns its data (ADR-0008), reaches the compiler only through a port, and never merges or rewrites a person's workflow. One part was assaf's own decision (2026-12-02, decision card): a version is kept even when it does not compile, marked not runnable.

## Context

Projects, drafts and versions live in each browser's localStorage. A fresh browser pushed its sample over the catalog the server kept, two tabs overwrite each other's work, a project keeps only its newest 50 versions, and a run can be pinned to a version that is gone. The stress rounds traced several failures to this (property C: runs pinned to an immutable version stored on the server; S41, S44). ADR-0008 says each service owns its data; this is the Registry's share.

## Decision

- **What it keeps.** A project has an id that is never reused, a name, and a revision that every change raises by one. It has one draft, shared by everyone, and versions numbered 1, 2, 3 …, each frozen with its document, note, who published it, and what it compiled to: a run plan, or the problems that stop it.
- **Where.** In its own SQLite database (better-sqlite3, ADR-0010), behind the `RegistryStore` contract, so a Postgres store can follow. Nothing in a browser.
- **How two writers meet (optimistic concurrency).** Every change names the revision it read. The store checks it inside the write's transaction, after taking the write lock. A change from an old revision is refused as `conflict`, and the caller reads again and decides. Nothing is merged and nothing is overwritten.
- **Retries.** Every command carries an idempotency key, kept with its answer in the same transaction. The same request again gets the same answer, done once.
- **Order.** Every change writes one event in the same transaction, into one stream with gap-free seq numbers.
- **The compiler is a port.** The Registry asks a `Definitions` port to compile each new version and proves its answer (`checkRunPlan`). The Registry does not depend on the compiler package.
- **The catalog is a read.** `catalog.list` answers every live project at its newest version. Nobody writes it.
- **Delete retires.** A retired project leaves every list; its versions are kept and its id is not reused.

## Consequences

- No browser can overwrite another's work, and every run can be pinned to a version that stays.
- Every editor write needs the revision it read, so a stale tab gets a refusal it must handle (read again). The web cut-over (P5) shows it in plain words.
- One shared draft per project until there are users; per-person drafts come with identity.
- Every version ever published is kept (up to G3); storage grows with history.

## Alternatives considered

- **Last writer wins** (what the browser does today): simple, and it silently loses work.
- **Merging drafts** (three-way merge, or CRDTs as in collaborative editors): no lost work, but a merged workflow may be one nobody designed, and the engine runs exactly what a workflow defines. Revisit with real-time co-editing.
- **Event-sourcing the Registry like the engine** (state as a fold over its events): one model everywhere, but a project's state is small and changes rarely; a table plus an outbox event in the same transaction gives the same guarantees with less code.
- **Pessimistic locks** (check out a draft): blocks the second person until the first lets go, and a lost tab holds the lock.
- **Refuse to publish what does not compile:** every version would run, but history a person wants to keep would be lost. assaf chose to keep it, marked not runnable.
