# ADR-0045: An agent's sign-in is checked, as the agent says it, before a run writes anything

- **Status:** Superseded by ADR-0046
- **Date:** 2026-12-06
- **Decided by:** found by the fresh-install stress test (assaf, 2026-12-06: "make sure other users will be able to smoothly install the app, set everything … and end up with functional workflow execution"); settled by the coordinator on assaf's standing delegation. Settled by the tech lead on assaf's delegation of 2026-12-06 (FLOW-108, 2026-12-08): ADR-0046 made this check one part of the machine's readiness. Its rule stands there (item 3: the agent's own `auth/status` answer, else a readiness command, else "unknown", never a guess), and the Run dialog's refusal comes from compiling against that readiness (item 5), before anything is written (ADR-0048).

## Context

A new install with no agent sign-in (the most common first-run state: `.env` copied, token not yet set) let the Run dialog say every stage was fine. Start then dressed the repository, committed on its branch, started the run, and the first agent step halted with the agent's bare "Authentication required". The Assistant's **Check** said "Works" in the same state, because opening an ACP session does not need a sign-in; only a prompt does.

## Decision

- **The agent says it itself.** ACP's `auth/status` (unstable in the SDK we pin; advertised as `agentCapabilities.auth.status`) answers whether the agent can start sessions without a sign-in. The engine asks each harness's agent (start, `initialize`, `auth/status`, close: no session, no prompt, no tokens) in an empty folder of its own, and `GET /v1/agent` carries the answers as `signIn` (engine-api/1.6).
- **Only the agent's own "no" stops anything.** `unauthenticated` is `signed-out`; `authenticated` and `not_required` are `signed-in`; an agent that does not advertise the method (Codex and Pi today), an answer we do not know, a failure or no answer in 20 s is `unknown`, which stops nothing. Nothing reads an agent's files or environment to guess: the check stays harness-agnostic.
- **The Run dialog refuses before the dress.** A version whose agents run on a harness that is `signed-out` fails the Compile stage, naming the agent and how to sign it in; nothing is written. The engine keeps an all-signed-in answer 5 minutes and asks again otherwise, so a sign-in shows at the next **Look again**.
- **The Assistant's Check** asks the same question after `initialize` and says "not signed in" instead of "Works".
- **A turn the agent refuses for want of a sign-in** (ACP `authRequired`, code -32000) fails with words that say so and where to sign in, instead of the agent's bare message.

## Consequences

- A first run on a fresh install stops in the dialog with the fix, before the repository gets a dress commit.
- Opening the Run dialog starts each harness's agent once (a second or two) while any agent is not known signed in.
- Agents that do not implement `auth/status` keep the old behaviour (the run halts at the first step, now in plain words).

## Alternatives considered

- **Look for the agent's credentials** (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `~/.claude`, `~/.codex/auth.json`): ties the platform to each agent's private layout and misses other ways to sign in (gateways, cloud credentials).
- **Send a one-word prompt:** spends tokens on every dialog open and is slow.
- **Leave it to the first step's halt:** the repository is already dressed and committed by then, and the message does not say what to do.
