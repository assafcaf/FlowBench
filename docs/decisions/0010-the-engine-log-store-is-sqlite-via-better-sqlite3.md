# ADR-0010: The engine's local log store is SQLite through better-sqlite3, behind the LogStore contract

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** assaf, 2026-12-02 (decision card: "better-sqlite3, pinned exactly")

## Context

The engine needs a durable, local, all-or-nothing store for its event log, behind the `LogStore` contract, with a Postgres store for servers later. The worker patches use `node:sqlite`. On 2026-12-02 `node:sqlite` is not stable in any Node release: it prints an ExperimentalWarning on Node 22, the current docs (Node 26.14.0) mark it a release candidate, and the PR to mark it stable (nodejs/node#67654) is open.

## Decision

- `SqliteLogStore` uses `better-sqlite3` 13.2.0, pinned exactly, with a row in `docs/stack.md`.
- The schema version check, gap-free sequence numbers and all-or-nothing appends stay as they are; only the driver changes.
- When `node:sqlite` is stable in an LTS line we support, a new ADR may move to it.

## Consequences

- A native addon: it ships prebuilt binaries, and on a platform with none it compiles at install. CI on Windows and Linux proves the install.
- Postgres stays the server store, behind the same contract.

## Alternatives considered

- **node:sqlite**: no native addon, but not stable yet; we would depend on an experimental API.
- **Postgres from the start**: server-grade, but every local run and every test would need a Postgres server.
