# ADR-0021: The engine answers only the Gateway, which signs people in and fills who acts

- **Status:** Proposed
- **Date:** 2026-12-02
- **Decided by:** proposed by the engine service piece (P4), 2026-12-02; waits for assaf

## Context

Review S45: nothing says who a command comes from. The engine records `by` on answers and messages, and a deployed engine must not take commands from anyone who reaches its port.

## Decision

- The engine takes every request but `/livez` and `/readyz` only with `Authorization: Bearer <service token>`, the token read from `FLOWBENCH_ENGINE_TOKEN_FILE`; it compares SHA-256 digests in constant time.
- The engine trusts the actor in the request; only the Gateway sets it.
- The Gateway (next PR) signs people in with access tokens it keeps only as SHA-256 hashes, gives sessions, fills `by` with the signed-in person, scopes idempotency keys per person, and lets a person act only on runs they started (GW1–GW7 in `docs/engine-service-spec.md`).

## Consequences

- One trust boundary: the engine never parses a person's credentials.
- Rotating the service token needs both processes to read the new file; a restart of each does it.
- Single sign-on (OIDC) can replace access tokens in the Gateway later; the engine does not change.

## Alternatives considered

- **mTLS between Gateway and engine**: stronger, but a certificate authority to run for a local tool; it fits a server deployment later.
- **No auth on localhost**: any local process could act as anyone.
