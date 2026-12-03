# ADR-0025: Workers speak `worker/1`, a versioned message contract any channel can carry

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-03. It meets the core principles: a versioned contract between engine and workers, proven on both sides (ADR-0003).

## Context

Finding F16: the engine calls its workers through a TypeScript interface, so a worker can only live in the same process and language. The planned node agent (a Go process on each machine) must do effects for the engine, and every message across that boundary must be proven (R4).

## Decision

- `packages/contracts/src/worker.ts` defines every message: the worker's `hello` and the engine's `welcome` or `refused`; `perform`, `abort`, `answer` and `steer` to the worker; `progress`, `permission`, `steerable`, `done` and `failed` from it. One call is one effect, answered once.
- `remoteWorkers(channel)` is the engine's side and looks like any `Workers`; `serveWorkers(channel, workers)` is the worker's side. Each proves every message on arrival.
- A message that breaks the contract fails the call it names, on either side, or is reported when it names none. A message for a call no longer open is dropped.
- The handshake uses the same rule as every service: same major, the worker's minor no newer than the engine's.

## Consequences

- Workers can move into another process or language without the engine changing.
- The in-process workers stay as they are; the channel is only used where a boundary exists.

## Alternatives considered

- **gRPC streams**: typed, but needs codegen in both languages and HTTP/2.
- **Keep the TypeScript interface**: no boundary to prove, but no worker outside this process.
