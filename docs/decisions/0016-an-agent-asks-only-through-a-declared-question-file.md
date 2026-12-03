# ADR-0016: An agent asks the person only through a declared question file

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** assaf, on a decision card (2026-12-02, assumption E3, review finding F14)

## Context

ACP has no signal that says "this turn is a question". The engine guessed from the agent's reply: a last paragraph ending in "?", a list of choices under a question, or a "?" in the last three paragraphs. A rhetorical "?" read as a question stops a run for nothing, and a question worded without "?" is missed. The engine also asked the person whenever an output was missing, so "ended without writing" and "asked something" were one path.

## Decision

- An agent step that may ask names a question file in its plan (`brief.question`). A step that may ask must name one, and only such a step may have one. It is never also an output.
- The engine asks the person only when that file was written anew in the turn: changed from what it held before the step began, and not the question it last asked. The person sees the agent's reply, with the file beside it. Their answer goes back into the same session.
- The engine never reads the reply for a question. An agent that writes neither its outputs nor a question halts, naming what is missing. Retry with a note goes on in the same session.
- The compiler gives a step that can ask `.work/runs/{run}/questions/<step>[-{item}].md`, and one line in its brief saying how to ask. That line comes from the workflow's own "can ask" setting.
- The plan's `sameAsks` is no longer read. It stays in the contract so older plans still read (ADR-0012).

## Consequences

- Whether a step asks is decided by the workflow and a file, never by how a reply reads. The same turn asks or doesn't ask on every replay.
- A workflow's brief says how to ask, so an agent without that line can't stop the run to ask.
- Missing outputs halt rather than ask, so the person sees them as a halt with Retry.

## Alternatives considered

- **Keep reading the reply** (the old E3): misreads rhetorical questions, and no wording rule is right for every model.
- **A structured ACP field or tool call for questions**: not in ACP today. A platform-made tool would put the platform's words into the agent's context.
- **Ask on missing outputs too**: it makes the engine invent a question the workflow never asked.
