# ADR-0063: A loop's re-entered step keeps its session only when its author says so

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decided by:** the tech lead (FLOW-65, PR #259 review, 2026-12-08), on the approach he approved with changes on 2026-12-08.
- **Builds on:**
  - ADR-0018 and ADR-0051: the engine adds no retry, redo or words of its own; a failing effect halts its step once, with one way on; a person's Retry starts a step again from its brief and drops its session.
  - ADR-0058: a published version freezes its build; the default adds nothing to compiled output, so nothing is re-pinned.
  - engine/1.11 (QA P9): a try a loop sends back is told what its brief's `again` says, from the plan.
  - FLOW-129: a step's next effect waits while its own last worker has not let go, so two processes never hold one session.

## Context

When a loop sends the work back (a check fails, a reviewer rejects), the engine resets the steps between where the loop goes back to and where it started (`LoopWentBack`). The fold forgets each reset instance, and its session with it. So the next try always starts a new session from its brief, told the `again` text and the loop's feedback.

That is right for most loops: a fresh try does not carry a wrong turn forward. But some authors want the opposite. A writer whose reviewer asks for "shorter" does best in the session that wrote the draft, which already holds the ticket, the code it read and its reasoning. Today the workflow has no way to say so.

## Decision

1. **A block setting, never inferred.** An Agent step may say `session: "fresh" | "keep"`. Absent is `fresh`, today's behaviour. The engine never guesses one from the other.
2. **The compiler writes only `keep`.** The plan's agent step carries `session: "keep"` when kept and nothing otherwise. A step that says `fresh` aloud compiles to the same bytes and pin as one that says nothing (the compiler leaves the default out before it hashes). Golden output is unchanged and no build is re-pinned (ADR-0058).
3. **The fold carries the session only for `keep`.** On `LoopWentBack`, before the reset forgets an instance whose plan step says `keep`, its session is held; the instance's next `InstanceReady` takes it. Each item of a step over items (`id#n`) keeps its own session, never a sibling's. A log written before this, or a step without `keep`, folds exactly as before.
4. **The kept try is told what a fresh try would add, and nothing else.** Its turn is `fresh: false`, with its session, `say` = the brief's filled `again` for that loop, then the loop's feedback, then a person's note for it if any. With nothing to tell (no `again`, no feedback, no note), it starts fresh: the engine has no words of its own (F1). The turn effect carries `keep: true`.
5. **A kept session that cannot be continued halts; it never silently starts fresh.** A runner that cannot continue the session of a `keep: true` turn fails the turn with a named fault (`SessionNotContinued`), whose words say the step "could not continue its earlier session: <the agent's reason>". The step halts once (`kind: worker`), the kept session is dropped from its state, and its one way on is Retry, from the brief. A silent new session would run something other than what the workflow says. Person Retry drops the session, as ADR-0051 says. Person Continue, and every turn without `keep`, keep today's notice and new session.
6. **The compiler refuses what cannot work.**
   - **F35 (error):** `keep` on a step whose agent works in a worktree. Each try gets its own worktree, so a kept session would work in a folder that is gone.
   - **T11 (error):** `keep` on a harness that cannot continue a session. What a harness can do is a declared default, `SESSION_RESUME` beside the other target tables (`compile/targets/caps.ts`, assumption K10). Each `true` is proven by the pinned ACP agent's own `initialize` answer (`sessionCapabilities.resume` or `loadSession`), recorded in `packages/core/test/validate/acp-initialize.json` and checked against the pins. Anything unproven is `false`. Today Claude Code (claude-agent-acp 0.113.0), Codex (codex-acp 0.16.0) and Pi (pi-acp 0.0.35) all can.
   - **F36 (warning):** `keep` on a step no loop of its workflow goes back over: it has only one try.
7. **Contracts, additive.** The plan's agent step gains `session?: "keep"` (compiler, registry, engine-api, import), and the `turn` effect `keep?: true` (engine/1, worker/1). Readers stay tolerant; a reader that does not know `keep` starts afresh with its notice, as before.

## Consequences

- An author can keep a writer's context across a reviewer's send-back, and the run does exactly that or halts saying why.
- A kept try is told less than a fresh one: not its brief again, only what the loop carries. A loop with nothing to carry starts the try fresh.
- Whether a harness can continue a session is declared per harness, not read from the machine. The follow-up (`HarnessReadiness.resumes`, from `initialize`, and an M rule) proves it on the machine; until then an agent upgraded to one that cannot resume halts its kept steps, in plain words, with Retry.
- A step inside a nested workflow that a parent loop resets starts fresh: only the steps of the loop's own workflow keep their session, and F36 warns where nothing else re-enters.

## Alternatives considered

- **Keep the session whenever there is one.** Refused: it changes every existing loop, and a fresh try is the safer default.
- **Fall back to a new session with a notice, as Continue does.** Refused: the author asked for the session; a silent change of what runs breaks ADR-0018 and ADR-0051.
- **A new rule file for the harness check.** Refused: per-harness capability rules live in `validate/targets.ts` (T1 to T10) with their tables in `caps.ts`; `capabilities.ts` is the F27 tool check.
- **Infer `keep` from the loop (a gate with a comment).** Refused: never inferred; the author says it on the block.

## Tests

- `packages/core/test/validate/session.test.ts`: `keep` reaches the plan; `fresh` said aloud compiles byte-identical to absent; F35, F36 and T11 with their words; `SESSION_RESUME` matches the recorded `initialize` answers of the pinned agents.
- `packages/engine/test/engine.test.ts` › "a step that keeps its session between a loop's tries (ADR-0063)": the kept try goes on in its session told the filled `again`; feedback only; nothing to tell starts fresh; no `keep`, fresh as before and nothing kept; each item keeps its own; a session that cannot go on halts once with Retry alone, and Retry starts afresh; a kept turn given up before it began is asked again in its session.
- `packages/engine/test/admission.test.ts` › "a loop reset of a step that keeps its session…": the kept try waits for the old turn to let go (FLOW-129), then goes on in the same session.
- `packages/agent-acp/test/runner.test.ts` › "a step that keeps its session never starts a new one…": `SessionNotContinued`, no new session.
- `tests/e2e/kept-session.test.ts`: a reviewer's reject sends the work back; the mock ACP agent continues the same session id in a new process; the oracle finds nothing wrong.
