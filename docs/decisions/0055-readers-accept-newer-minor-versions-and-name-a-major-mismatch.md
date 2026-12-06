# ADR-0055: Readers accept a newer minor version of a contract; a major mismatch is named, never a parse error

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06), after every Run on assaf's Docker app failed with "its answer to GET /v1/engine/agent breaks gateway/1.4: Unrecognized key: signIn".
- **Amends:** ADR-0003 (services talk through versioned contracts) and ADR-0012 (stored events evolve only by adding): this applies the same rule to answers between services.

## Context

The engine added a field (`signIn`) in a minor version. The web container's server, still running older code, parsed the engine's answer strictly and refused it, so no run could start until someone restarted it by hand. Two flaws meet here:

- Readers reject unknown fields in another service's answer. Then every additive change breaks every older reader, which is what a minor version promises not to do. Services can always skew: in dev mode, while an image is replaced, and in any rolling deploy on a server.
- The dev watch restarts the engine, the Gateway and the Assistant on a package change, but not the web container's server-side code.

## Decision

1. **Commands are strict and answers are tolerant.** A service refuses unknown fields in what it is asked to do (a misspelt field must not be ignored). A client reading another service's answer, event or stream ignores fields it does not know, within the same major version. One helper in `packages/contracts` builds both readers from one schema, so no contract chooses on its own.
   - **Must-understand fields** (amended 2026-12-06, tech lead, with ADR-0049 amendment 1). A field whose value changes what the whole record means, such as a run folder's layout, is marked with `mustUnderstand()`. A reader that meets a value it does not know refuses the record in plain words ("This run was started by a newer engine (layout 4): update FlowBench.") and never reads past it. A new value of such a field is a minor change: older readers fail loudly by design, the way a certificate's critical extensions do. The contract check counts it as additive. A new optional field would not do here: an older reader would drop it and read the record wrongly.
2. **Additive changes bump the minor; anything else bumps the major.** That means a new optional field, a new event type that readers may skip, or a new endpoint. Additive depends on direction (tech-lead ruling, 2026-12-06): an answer may add fields and send less; a command, which a service reads strictly, may accept more (a field it no longer requires, a new optional field, a new value or option), never less. A version constant opened to a `sameMajor` pattern that still matches it is additive. A check in `check:standard` compares each contract with main and fails when a change that is not additive keeps the same major.
3. **Every service names its contracts and versions** in `/readyz`. A client compares majors when it first connects and on every reconnect. A mismatch is reported in plain words naming both sides and the fix ("The web app speaks engine-api 1, the engine speaks 2: restart the web container"), on the screen that needed the answer and in the readiness report (ADR-0046).
4. **Dev watch covers every process.** The web container's server-side code restarts on a package change, like the other services. An update (`git pull` plus watch, or `docker:up`) restarts every FlowBench process that imports changed code.

## Consequences

- An engine that adds a field never stops an older web app again.
- A test runs each client against an answer that has an extra field, and each service against a command that has an unknown field.

## Alternatives considered

- **Always restart everything together**: needed in dev, but impossible in a rolling deploy, and it hides the skew instead of tolerating it.
- **Tolerant everywhere**: a misspelt field in a command would be dropped silently.
