# ADR-0003: Services talk only through versioned contracts

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** assaf, 2026-12-02 (asked to split the app into decoupled services with structured API handshakes)

## Context

The app's parts read each other's files and memory: the web app keeps projects in browser storage, the runs server keeps waits in memory, and the CLI reads run folders directly. A change in one part broke another, and nothing could be deployed on its own.

## Decision

- The services are Gateway, Registry, Compiler (a package), Engine (a core plus workers), Repos, Inbox, Assistant and Insights. Web, CLI and MCP are clients of the Gateway.
- They share only `packages/contracts`: one envelope for commands, queries and events; a hello/welcome version check; idempotent commands; events with a sequence number per stream; one error shape.
- A contract version is `<service>/<major>.<minor>`. A minor only adds; a major breaks and is refused by an older peer.

## Consequences

- A service can be rewritten, or moved to its own process, without its peers noticing.
- Every boundary needs a schema and tests; that is more code up front.
- `npm run check:standard` keeps standard packages from importing each other's internals (rules A2, A3).

## Alternatives considered

- **Keep one app with shared modules**: fastest now, but it is what produced the coupling.
- **gRPC or OpenAPI first**: strong tooling, but the transport would be fixed before the services are; the envelope works as a function call in one process and over HTTP between processes.
