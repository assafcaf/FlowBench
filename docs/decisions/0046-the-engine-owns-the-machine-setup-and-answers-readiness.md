# ADR-0046: The engine owns the machine's setup and answers one readiness question for every screen

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06: "he will take decisions for me … provide real solutions to every bug found"), after the four stress tests of 2026-12-06.
- **Amends:** ADR-0008 (config from the environment) for the operator's setup only; ADR-0045 (sign-in checked at launch) becomes one part of this.

## Context

What a machine can run is spread over environment variables written as JSON (`FLOWBENCH_ENGINE_AGENT`, `FLOWBENCH_ENGINE_AGENTS`, `FLOWBENCH_ENGINE_SERVERS`, `docker/tools.env`), and each screen finds out what is missing in its own way, at its own moment:

- the sign-in is checked only at launch, only for agents that answer ACP `auth/status` (Claude Code); Codex and Pi fail at their first turn (install #1, #9; QA #8);
- whether an agent takes HTTP tool servers is learnt only when a turn starts (integrations #5);
- a tool server or token missing on the engine is learnt only at start (integrations #3, #6; QA #10);
- Settings checks only the Assistant's agent.

These are one flaw: the machine has no model of itself that the rest of the platform can ask. Every check is late, partial and written per screen.

## Decision

1. **The machine setup is the engine's data.** The engine keeps, in its own store, the harnesses it can run (the ACP program per harness, as ADR-0026/0043 configure it) and the secret values tool servers need (written, never read back, ADR-0023). The environment variables seed that store on first start and stay valid, so nothing breaks; after that the Gateway's setup API and a Settings screen change it. Process wiring (URLs, token files, data folder) stays in the environment.
2. **Readiness is one contract.** The engine answers `readiness`: per harness, whether its program starts, its version, what it said in ACP `initialize` (tool-server transports, auth methods), and whether it is signed in; per secret name, present or not; per stdio server program, found or not. Each answer carries when it was checked.
3. **Signed in is a fact or "unknown", never a guess.** Where the agent answers `auth/status`, that answer. Otherwise a harness may name a readiness command in its configuration (for example Codex's own `codex login status`); the engine runs it and reads its exit code. With neither, the state is `unknown` and every screen says so ("can't tell if Pi is signed in"), never "works". No turn and no prompt is spent on a check.
4. **The engine probes at start, on demand, and before every run start**, and caches the result. Admit uses the same function, so a start is refused for exactly the reasons the screens already showed.
5. **The compiler checks a version against a target.** `validate(version, target)` takes a readiness snapshot as an optional input and adds "not runnable on this machine" findings (missing harness, not signed in, no HTTP transport for an HTTP server, missing secret, missing program). The Run dialog, the plugin page, Settings ("Runs: signed in / not signed in / can't tell"), MCP `dryRun` and the publish review all render these findings; none computes its own.

## Consequences

- A new user sees every gap on one Settings page before the first run, with the fix for each.
- `bindingGaps` and the sign-in check in admit become callers of the one readiness function.
- The engine store gains a setup table; the Gateway gains setup read/write (secrets write-only) under the person's session.
- A harness that answers nothing about sign-in stays honest: "can't tell" is a warning, not an error.

## Alternatives considered

- **Keep the environment as the only source and add more checks per screen**: each new check repeats the late, partial pattern the stress tests found.
- **Spend a tiny prompt to prove sign-in**: works for every harness, but costs tokens, needs a model call per check, and is the platform talking to an agent outside any workflow.
- **A separate Machine service**: cleaner on paper, but the engine is the only process that starts agents and holds their secrets; splitting it moves secrets across a contract for no gain today. When the node agent of docs/services.md exists, readiness moves with it.
