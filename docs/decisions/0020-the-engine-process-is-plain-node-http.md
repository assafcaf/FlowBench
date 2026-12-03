# ADR-0020: The engine process serves plain `node:http`, holds its runs under leases, and owns one data folder

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-03. It meets the core principles: one process with plain node:http, no framework, clock and timers passed in; it owns one data folder (ADR-0008).

## Context

ADR-0004 makes the engine its own process first. The core (`packages/engine`) runs one run in memory against a `LogStore` and `Workers`; something must host many runs, take commands and stream events, and survive restarts, crashes and a second process on the same store. The engineering standard asks for proven inputs at every boundary (R4), bounds (R5), no error dropped (R6), config from the environment validated at start (ADR-0008) and health probes.

## Decision

- `packages/engine-server` is the process: `startEngine(config, deps)` opens its stores in `FLOWBENCH_ENGINE_DATA_DIR` (the log `engine.db`, the idempotency keys `commands.db`, run folders under `runs/`), leases and opens every unfinished run, and only then listens.
- The HTTP API (`engine-api/1.0`, `packages/contracts/src/engine-api.ts`) is served by `node:http` with no framework: five routes, each proven with the contract's own schemas; errors map to HTTP by `HTTP_STATUS`; bodies are at most 1 MiB; pages at most 1,000.
- The event stream is server-sent events, one stored line per event, `id:` its seq, resumable with `Last-Event-ID`.
- Only the Gateway calls it, with a service token (ADR-0024); `/livez` and `/readyz` need none.
- Commands carry a required idempotency key, answered from `commands.db` for 7 days.
- Clock and timers come in as dependencies (`Clock`, `Every`) so tests drive them by hand (R7, R8).

## Consequences

- No framework to audit or upgrade, and every byte that comes in is proven by our contracts; the cost is that routing, body limits and SSE are our code, each with tests.
- One engine process per data folder; a second process on the same store is safe (ADR-0021) but serves only the runs it holds.
- A Postgres store later implements the same `LogStore` and lease methods; nothing above the store changes.

## Alternatives considered

- **Fastify or Express**: mature routing and plugins, but a dependency on the serving path for five routes, and their validation would sit beside, not replace, the contract's schemas.
- **WebSockets for the stream**: two-way, but the stream is one-way; SSE resumes with `Last-Event-ID` for free and passes through proxies.
- **gRPC**: typed, but needs codegen and HTTP/2 everywhere, and the browser cannot call it without a proxy.
