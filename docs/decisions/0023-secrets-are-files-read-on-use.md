# ADR-0023: Secrets are files the engine reads on use, and their values never reach the log

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-03. It meets the core principles: secret values reach only the call that needs them and never the log.

## Context

Finding F22: a run's plan names secret params (a tracker token), and `StartRun.secrets` names, by param, the secret that holds each. Rule SE2 says no secret reaches scripts, logs, events or errors. The engine needs a store that works on a laptop and on a server, with no secret in the environment or the database.

## Decision

- One file per secret, `FLOWBENCH_ENGINE_SECRETS_DIR/<name>`: a regular file (no link, no folder), at most 64 KiB (P10), and on POSIX not readable by group or others (`chmod 600`); one final line ending is dropped; an empty file is refused.
- A turn reads its secrets when it starts, hands the values to the agent runner for that call only (`CallSecrets`, by param), and forgets them when it ends.
- Every value read is replaced by `[secret <name>]` in every progress report, permission, result and error before the engine records it; an error is rethrown as a new error with no cause, so no stack or cause carries a value.

## Consequences

- A server mounts its secret store (Kubernetes secrets, a vault agent) as files; nothing in the engine changes.
- A secret is never in the environment of a script or in `engine.db`.
- Redaction replaces exact values only; a value an agent transforms (encodes, splits) is not caught. Agents get secrets through their tool servers, not their prompt, which keeps that rare.

## Alternatives considered

- **Environment variables**: inherited by every child process, readable in `/proc`, easy to log.
- **A database table, encrypted**: needs a key, which is itself a secret somewhere.
- **A vault client in the engine**: a dependency and a network call on every turn; mounting files covers the same servers.
