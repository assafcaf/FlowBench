# ADR-0017: Messages between agents go through the engine

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the coordinator, on assaf's standing delegation of 2026-12-02 (P8 card 2)

## Context

A message connection between two agent steps relied on the harness's own messaging tool (Claude Code's `SendMessage`). The engine did not see a message, so the log could not say what one agent told another, a message could reach a step that had not started, and another harness without that tool could not run the workflow.

## Decision

- An agent step's plan lists its message connections (`sends: [{to, file}]`): the note's file, and an agent step of the same workflow that runs once. The compiler emits one for each message connection between steps of the same stage, where both may be working. A note to a later step is read from its file when that step runs, because its brief names it.
- When a turn wrote a note's file anew, the engine asks a worker to deliver it (`deliver` effect) into the receiver's session, but only if the receiver is working on a turn then. It records `MessageDelivered`, or `MessageDropped` with why: the receiver was not working, or its session could not take it.
- A message never starts a step. Each version of a note is sent to its receiver once.
- The harness's own messaging tool is no longer relied on. It stays in the agent's tools for peers until peers move to the engine too.

## Consequences

- The log says what each agent told another, and when a message was dropped.
- Any harness whose session can take words mid-turn (the same path as a person's steering) can run a workflow with messages.
- A note reaches its receiver when the sender's turn ends, not mid-turn.

## Alternatives considered

- **Keep the harness's tool**: invisible to the engine, and tied to one harness.
- **Start the receiver when a message arrives**: a message would become a second kind of dispatch.
- **Deliver mid-turn through the worker's progress reports**: possible later, and it needs the same event pair.
