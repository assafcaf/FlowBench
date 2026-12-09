# ADR-0059: The node link is a pinned `ws` WebSocket on Fleet's port, and liveness is derived from the last heartbeat

- **Status:** Proposed
- **Date:** 2026-12-09
- **Decided by:** proposed with FLOW-6 (US-4, US-5, US-7) for assaf, or the independent reviewer on his standing delegation (2026-12-02). It keeps the core principles: Fleet is the only writer of what it derives a machine's status from, every caller is known by a key or a token, and each side reads what the other sends strictly.
- **Builds on:** ADR-0058 (enrolment and the handshake), ADR-0057 (Fleet's door), ADR-0055 (contract headers; every shape read strictly is a command), ADR-0020 (`node:http`, no framework).
- **Amends:** FL5 / ADR-0058 item 4 (a second open entry point) and ADR-0058's "FLOW-6 reads `NodeEnvelope` strictly" (moved to FLOW-7), under the change rule in `docs/decisions/README.md`.

## Context

ADR-0058 gave both sides of the handshake as state machines with no transport. A node must now stay linked to the Fleet it pinned, say every 10 s that it is alive and what it has free, and Fleet must say which machines are online, busy or offline so placement can wait with a reason ("X offline since 14:02"). An admin must be able to lower a machine's slots and set its grace.

## Decision

1. **Transport.** The link is a WebSocket from `ws` (pinned at 8.23.1) on Fleet's own HTTP port, at `NODE_LINK_PATH` (`/v1/node-link`, in `node-link.ts`). The node dials its pinned URL with `http:` mapped to `ws:` and `https:` to `wss:`; TLS is Node's own against the system's authorities. Frames are JSON text, at most 64 KiB (FL17) until FLOW-7 carries work.
2. **Upgrade order: the second open entry point (amends FL5 / ADR-0058 item 4).** `nodelink-socket.ts` answers every upgrade in the door's order:
   - on `NODE_LINK_PATH`, the upgrade must name `node-link/2.x` in `flowbench-contract` (checked by the door's own `contractProblem` → `welcome`; a missing header or another major is 400 `incompatible`, naming `node-link/2.0`); then the WebSocket opens and the handshake is the credential: no token is read;
   - on any other path, no known token is 401 (`noToken()`, the door's step 4), known path or not. An upgrade never reaches the probes, so `/livez` and `/readyz` are 401 too;
   - with a known token, the contract for that client (400 `incompatible`, the door's step 5), then 404 (`nothingAt()`): no route takes an upgrade.
   A refusal carries its status with it (`Refusal = { status, error }`): the door's 401 is never looked up from `HTTP_STATUS.refused` (422). The raw-socket answer has a real status line with its reason phrase, the headers `service-node`'s `send()` writes, and the contract it is in.
3. **The link's life.** A link not welcomed within 10 s (FL13) is closed (4001). A newer welcomed link for the same machine closes the older one (4000); the older one's close never removes the newer from the registry. A binary frame or one that is not JSON is refused through `linkStep` and closed (1008); an oversize frame is closed by `ws` (1009). Shutdown ends every link before the store closes.
4. **What is kept.** `linkStep` stays pure and returns a `record`: on welcome, the hello's slots and harnesses; once linked, each heartbeat. Fleet keeps them in `machine_link` (migration 3, written only by the link) with the time it received them; the admin's settings are in `machine_settings` (written only by the settings route).
5. **Liveness is derived on read, never stored.** `livenessOf` (pure, `@flowbench/fleet`) gives placement's `Machine` fields from the last heartbeat and the clock: offline when never seen, or silent for more than 30 s (FL14; `offlineSince` is when the window ran out, undefined when never seen); busy when every slot is in use; else online. Slots are `min(offered, cap)`. A dropped socket does not make a machine offline at once: losing the link is the grace's concern (FLOW-11).
6. **Machine routes, `fleet-api/1.2`.** `GET /v1/machines` and `POST /v1/machines/settings` (machine named in the body), both the Gateway's. Slots may only be lowered, 1 to what the node offers (FL16); grace is 0 to 3600 s, 120 by default (FL16). `FleetMachineSettings` is a command; `FleetMachine` and `FleetMachineList` are answers. `node-link` stays 2.0: only a constant is added.
7. **The node.** `flowbench-node run [--data-dir] [--slots N]` (2 by default) links, sends a heartbeat at once and every 10 s (no slot in use until FLOW-7; the idle CPU share from `os.cpus()`, free memory, free disk of its data folder), and dials again after a drop with a backoff from 1 s doubling to 30 s with jitter. A refusal (by Fleet, or of a Fleet that is not the pinned one) ends the run with exit 1.

## Consequences

- **`NodeEnvelope` moves to FLOW-7 (amends ADR-0058).** No worker message travels yet, so nothing reads it in this slice; FLOW-7 reads it strictly and marks it a command then.
- **Hand-off: the link's TLS state (FL18).** Fleet serves plain HTTP; behind a TLS-ending proxy it cannot see whether the node dialled `wss://`. FLOW-16, which already extends the node link to report machine logins, adds the scheme the node dialled to the hello (`node-link/2.1`, additive), accepted only with the handshake's key proof; a loopback peer counts as local, and a node that does not say is "unknown", which the guard treats as not secure. It must land before FLOW-17's guard and FLOW-25's TLS flag. `FleetMachine` can gain an optional `linkSecure` as a `fleet-api` minor change.
- **No event when a machine goes offline.** Status is derived on read, so the live `fleet` topic (FLOW-24) will need its own timer to push "went offline"; the rule here does not change.
- **What the direction check does not prove.** `nodelink-socket.ts`, `machines.ts` and the node's `socket.ts` are not in `REQUEST_DOORS`, as ADR-0058 says of `nodelink.ts`; the contract tests prove the marks of the shapes they read.

## Alternatives considered

- **A stored status swept by a timer**: an event when a machine goes offline, but a second writer of status, a timer in every test, and a status that can go stale across a restart.
- **A separate port or process for the link**: isolates the link from the HTTP door, but a second address for every node and firewall, and a second door to keep in step.
- **Node's built-in `WebSocket`**: a client only; Node has no server. **socket.io**: its own protocol, with features the link does not need.
- **Long-polling heartbeats over `fleet-api`**: no new dependency, but no channel for FLOW-7's work, and every node would need a token.
