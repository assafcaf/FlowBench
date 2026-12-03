# ADR-0028: The Gateway names the person to the Assistant, under the service token

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-03. It meets the core principles: one door for people; the Gateway alone says who acts, and a grant reaches only one turn.

## Context

Conversations belong to people. Only the Gateway signs people in (ADR-0024). The Assistant must know whose conversation a request touches, without signing anyone in itself.

## Decision

- The Assistant answers only requests carrying the service token (constant-time compare), as the engine does. With the token, the Gateway names the person in the `flowbench-person` header; the client never sends it, and the Gateway overwrites anything a client tries.
- A conversation is its creator's. Another person's answers as one that does not exist (404), so ids cannot be probed.
- Idempotency keys are kept per person.
- What a turn may do as the person (edit the project's draft) comes as a grant the Gateway mints and passes in `flowbench-grant`. The Assistant writes it to a file readable only by itself for that turn and removes it when the turn ends (ADR-0023); a tool server reads it from there (`{param:grantFile}`).

## Consequences

- Anyone holding the service token can act as anyone. The token is a file read on use, never in the environment or a log; the Assistant listens on `127.0.0.1` unless told otherwise (AA1).
- The Gateway mints a grant for each turn (GW13): an hour long, kept as a digest, reaching only the project draft. A tool that leaks it can do no more than the turn could.

## Alternatives considered

- **The Assistant checks people's session tokens itself.** Two services holding sign-in would drift; the Gateway is the one door.
- **A signed token per request (JWT) instead of a header.** Stronger if the network between them is not trusted, but needs key management; the header under a service token is what the engine uses today, and both can move together later.
