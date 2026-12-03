# ADR-0034: Assistant settings and Find's rerank are the Assistant service's; the Run dialog asks the engine which harness it runs

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** assaf asked for every screen to work on containers, in every aspect; the independent reviewer accepted the record on his standing delegation, 2026-12-03. It meets the core principles: the agent check sends no prompt and spends no tokens, a browser never names a program a server starts, a person's model lives in the service that runs the turn rather than in a browser, and the Run dialog checks against the engine's own configuration, one source.

## Context

Two screens still called the studio server inside the web app's dev server, which answers only its own machine's loopback:

- **Assistant settings** listed four coding agents, let the person pick one and a model, and tested one, all through the studio (`/agents`, `/config`, `/agents/test`). On containers every call is refused, so the page said "Start the editor with npm run dev". Worse, since the editor's Assistant moved to the Assistant service (ADR-0027), nothing the page saved reached it: the service runs the agent its configuration names (`FLOWBENCH_ASSISTANT_AGENT`), so the page was stale on every setup.
- **Find**'s "Ask the assistant" ran one agent turn in the studio (`/find`), refused on containers the same way.
- **The Run dialog** checked that a version compiles for the harness the run's agent reads (Claude Code's `.claude/agents/`, or the exec layer Codex and Pi read) against the agent saved in the studio's own settings. The engine runs the agent in `FLOWBENCH_ENGINE_AGENT`, so the two could differ, and on containers nothing could change the studio's.

## Decision

- **The Assistant service owns them** (`assistant-api/1.3`, additive), and the page reaches them through the Gateway like everything else:
  - `GET /v1/agent`: the configured agent, checked now. The service starts it in an empty folder, opens a session and closes it (no prompt, no tokens) and answers its name, version, sign-in methods and models, or why it does not work (AS18).
  - `GET/PUT /v1/settings`: each person's own model, kept in the service's database. Each of their new turns is set to it when the agent offers it (AS17).
- **Which agent runs is the service's configuration**, not a person's setting. The page names it and says where it is set. A browser never names a program a server starts.
- **Find's rerank is a conversation of a `find` profile** (no tools, no reads, instructions that ask for JSON only): one turn over the candidates, read to its end, then deleted. No new route: profiles are configuration (ADR-0029).
- **The engine says which harness its agent reads** (`engine-api/1.2` `GET /v1/agent`, ES28; `gateway/1.3` `GET /v1/engine/agent`, GW15): `FLOWBENCH_ENGINE_AGENT` gains an optional `target` (a compile target id, default `claude`). The Run dialog's plan asks it each time and fails Compile, naming the target, when the version does not compile for it. One source: the engine's configuration.
- The studio keeps only what prepares repositories for the Run dialog (ADR-0033). Its `/status`, `/agents`, `/config`, `/agents/test` and `/find` routes, and the code only they used, are removed.

## Consequences

- Assistant settings and Find work the same with `npm run app`, on containers and on a server.
- A person's model follows them, not their browser; nothing is cached in the browser.
- Choosing another agent (Codex, Gemini, Pi) is a deployment change (`FLOWBENCH_ASSISTANT_AGENT`), not a click. The page says so.
- Running Codex or Pi on the engine is one setting (`target` beside its command), and the Run dialog checks against it.
- A check starts one agent process; checks asked while one runs share it.
- `tests/docker/screens.ts` walks every screen on containers and fails on any dev-server message, refused request or console error.

## Alternatives considered

- **Pass the studio's settings routes through the Gateway with launch grants (ADR-0033's pattern)**: it would make the page answer, but its choice would still not reach the Assistant service, and a person could pick the program a server starts.
- **A stateless `POST /v1/rank` route on the Assistant**: a second way to run a turn, with its own bounds and permissions; a profile reuses the conversation's.
- **Keep the model in the browser**: lost on another browser, and never seen by the service that runs the turn.
