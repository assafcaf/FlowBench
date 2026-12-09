# ADR-0057: Fleet is its own service and answers two clients, each with its own token

- **Status:** Proposed
- **Date:** 2026-12-09
- **Decided by:** proposed with FLOW-4 (US-50, US-51) for assaf, or the independent reviewer on his standing delegation (2026-12-02). It meets the core principles: services are decoupled (Fleet keeps its own store and speaks only through `fleet-api/1`), and every caller is known by a secret of its own.
- **Amends:** ADR-0024 (the engine answers only the Gateway): widened for Fleet only, which answers the Gateway and the engine, each with its own service token.

## Context

Fleet places runs on machines, hands out slots and counts each subscription's usage. Two parts need it: the Gateway, which enrols machines and shows them to people, and the engine, which asks for a placement, takes and releases slots and reports usage and limits. ADR-0024 lets a service answer only the Gateway, through one service token; the engine cannot reach Fleet that way without going through the Gateway for every slot.

## Decision

1. **Fleet runs as its own process** (`packages/fleet-server`), with its own SQLite store (`fleet.db` in its data folder; nothing else reads it), configured under `FLOWBENCH_FLEET_`, answering `fleet-api/1` over HTTP (`node:http`, ADR-0020), with `/livez` and `/readyz` like every service.
2. **It answers two clients, the Gateway and the engine, each with its own service token** (`FLOWBENCH_FLEET_GATEWAY_TOKEN_FILE`, `FLOWBENCH_FLEET_ENGINE_TOKEN_FILE`). Only their SHA-256 digests are kept, and a request's token is compared with both in constant time. Two identical tokens are refused at start (FL2).
3. **The client is taken from the token, never from the request.** Each route names the clients it answers. A hello that names the other client is refused.
4. **The door, in order:** every answer names `fleet-api/1.0`; `/livez` and `/readyz` need no token; an unknown token is **401** `refused`; then the contract, for the token's client, before any route is looked up (ADR-0055); then 404 or 405; then a known token on the other client's route is **403** `refused`, naming whose route it is (FL3).
5. **The engine still answers only the Gateway**; only Fleet takes a second client.

## Consequences

- The engine calls Fleet directly for slots and usage, without a hop through the Gateway.
- An operator tells a missing or wrong secret (401) from a client calling the wrong route (403), and neither answer shows a token.
- Rotating either token needs Fleet and that client to read the new file; a restart of each does it.
- Later slices add their routes through the same route table, each naming its clients.

## Alternatives considered

- **One token shared by both clients**: simpler to deploy, but then any route is open to both, and a leaked engine token would enrol machines.
- **Everything through the Gateway**: keeps ADR-0024 as it is, but puts a second hop and the Gateway's availability on every slot an engine takes.
- **Fleet inside the Gateway's process**: no new service, but its store and its load would be the Gateway's, against ADR-0008's one store per service.
