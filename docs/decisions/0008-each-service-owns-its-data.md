# ADR-0008: Each service owns its data, and config comes from the environment

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** assaf, 2026-12-02 ("everything has its own database, no relay on browser storage", and "ready to be deployed on a claude server")

## Context

Projects, drafts and versions live in browser storage; chats are mirrored in the browser; run records live in the user's repository; readable folders come from one environment variable read in many places. None of that survives a move to a server.

## Decision

- Each service keeps its state in its own store, and no other service reads that store. Nothing that matters lives in browser storage or in process memory across requests (rule R11).
- Each service reads its configuration from the environment under its own prefix, and proves it at startup with `readConfig` (contracts). A misspelt variable is refused. No value appears in an error.
- Each service proves its Node version at startup with `checkRuntime`, and answers `/livez` and `/readyz` (`HEALTH_PATHS`, `readiness`).

## Consequences

- A service can run on a server, be restarted, or run twice, without losing what it knew.
- The web app's stores must move behind the Registry (piece P6) before this holds for the app.

## Alternatives considered

- **Keep browser storage for drafts**: a draft would then exist on one browser only, and a fresh browser overwrote the catalog in the past.
- **Config files per service**: one more thing to mount on a server; the environment is the platform's way (twelve-factor app).
