# ADR-0021: One writer per run, by fenced leases checked in the append's own transaction

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-03. It meets the core principles: one writer per run, checked inside the append's own transaction, so no run has two histories.

## Context

Finding F11 (PR #85): two engine processes on one store could both act on a run, so two schedulers would write one log. A crash must not leave a run orphaned, and a process that paused (a long GC, a suspended laptop) must not write after another took the run over.

## Decision

- The store holds a lease per run: owner, expiry and a fence number (`leases` table, store schema 2).
- A lease is taken when free, expired, or already this process's; taking it from another holder raises the fence.
- Every append checks, inside the same `BEGIN IMMEDIATE` transaction, that this process holds the lease; otherwise it throws `LeaseLost` and writes nothing.
- The process renews every third of the lease length (30 s by default, P2), sweeps for expired leases every lease length, and gives its leases back on shutdown.
- A run whose lease another process took is closed and dropped at once, by the renewal or by the failing append, and never reopened by the loser.

## Consequences

- A paused process can never write after losing its lease, even once: the check and the write are one transaction.
- After a crash, runs move to another process within about one lease length.
- The lease rides on the store; a Postgres store implements it with a row lock and the same fence.

## Alternatives considered

- **A file lock per run**: does not cross machines, and a crashed holder can leave it behind.
- **Checking the lease only on renewal**: leaves a window where a paused process writes after losing the run.
- **A coordinator service (etcd, ZooKeeper)**: proven, but one more system to run for a check the store can do itself.
