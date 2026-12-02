# ADR-0009: Node 24 LTS is the minimum runtime, and CI also runs the current LTS

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** assaf, 2026-12-02 (decision card: "Node 24 LTS minimum, test on 26")

## Context

The handoff planned a minimum of Node 22.13, the first 22 release where `node:sqlite` needs no flag. On 2026-12-02, Node 22 gets security fixes only until 2027-04-30. Node 24 (LTS) gets them until 2028-04-30, and Node 26 (LTS) until 2029-04-30.

## Decision

- `engines.node` is `>=24.11.0` in the root and in every standard package, the first LTS release of Node 24.
- `.nvmrc` pins 24.23.0 for development.
- CI runs the gate on Linux and Windows at 24.11.0 and at 26.14.0.
- Each service checks its Node version at startup (`checkRuntime`, `NODE_MINIMUM`).
- `npm run check:standard` keeps these places equal (rule TS3).

## Consequences

- assaf's PC moves to Node 24 instead of 22.20.
- An API that only newer Node has fails CI on 24.11.0.

## Alternatives considered

- **Node 22.13 minimum**: as planned, but in five months it gets no security fixes.
- **Node 26 only**: longest support, but the newest line is the least proven by our dependencies.
