# ADR-0004: The engine runs as its own process first; other services stay modules in one process

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** assaf, 2026-12-02 (in the project thread: "whatever you think is best" on the engine plan)

## Context

Splitting every service into its own process at once would mean building deploy, discovery and auth before any of them works. The engine is the part whose crashes, restarts and long work matter most.

## Decision

- The engine is the first service with its own process and its own store.
- The other services are modules behind the same contracts, in one process, until each is moved out in its own piece of work.

## Consequences

- The contracts are proven between real processes early, on the part that needs it most.
- Until a service moves out, a bug in it can still take down the shared process.

## Alternatives considered

- **All services as processes now**: more moving parts before any of them is proven.
- **Everything in one process for now**: the engine's crash and restart behaviour would go untested.
