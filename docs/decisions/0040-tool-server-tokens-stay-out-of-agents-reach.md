# ADR-0040: Tool server tokens come from the engine's environment and stay out of its agents' reach

- **Status:** Accepted
- **Date:** 2026-12-04
- **Decided by:** a gap found in a real Docker run (2026-12-04): the Library GitHub plugin's header `Bearer ${GITHUB_PERSONAL_ACCESS_TOKEN}` was passed as written, so the token had to be written literally into `FLOWBENCH_ENGINE_SERVERS`, and that broad token was readable by every run agent. Proposed for the independent reviewer under assaf's standing delegation (2026-12-02). Platform-only: no workflow or repository changes how the engine treats its servers. Accepted by the tech lead on assaf's delegation of 2026-12-06 (FLOW-108, 2026-12-08): what holds today is the `${NAME}` filling at turn time, `agentEnv` keeping `FLOWBENCH_*` and every named variable from agents, and the drop of user (ADR-0054).
- **Superseded in part by:** ADR-0047 (a server is defined once, in the Library plugin, and the engine fills only its `${NAME}` values from its secret store, ADR-0046; `FLOWBENCH_ENGINE_SERVERS` is only a per-machine override, so the Consequences' `.env` example is no longer the way). ADR-0054 replaced `FLOWBENCH_ENGINE_USER` with `FLOWBENCH_RUN_AS`.

## Context

The engine gives a turn the MCP servers its run binds, from `FLOWBENCH_ENGINE_SERVERS`. Before this:

- a header or a stdio server's environment could hold `{param:<name>}` (a run's own secret, ADR-0023)
  but nothing could name a value the machine holds, so a machine-wide token was written into the
  server definition itself;
- every agent inherited the engine's whole environment, `FLOWBENCH_ENGINE_SERVERS` included: an
  agent's `env` printed the token;
- in Docker the engine and its agents run as the same user, so even a variable removed from the
  agents' environment stays readable in `/proc/<engine pid>/environ`.

## Decision

- **`${NAME}` in a server's headers or environment is filled from the engine's environment** when a
  turn starts (`fillEnv`, @flowbench/agent-acp), before `{param:…}`, so a run's secret value is
  never read as a reference. A name with no value, or an empty one, fails the turn naming the
  variable and the server, never a value. In Docker the value goes in `FLOWBENCH_TOOLS_ENV`.
- **An agent inherits the engine's environment less two kinds of variables** (`agentEnv`): every
  `FLOWBENCH_*` variable (the engine's own configuration, the server definitions among them), and
  every variable a server names as `${NAME}`. The agent reaches a tool through its server, never
  through the server's credentials. Its own credentials (`CLAUDE_CODE_OAUTH_TOKEN`,
  `ANTHROPIC_API_KEY`), `PATH`, `HOME` and the rest still pass: the engine knows no agent from another.
  Scripts already get only the machine variables W17 names.
- **The engine image starts as root and becomes `FLOWBENCH_ENGINE_USER` (node) before it opens
  anything** (`dropTo`, engine-server `main.ts`). The kernel marks a process that changed user not
  dumpable, so its `/proc/<pid>/environ` belongs to root and the agents and scripts, running as
  node, cannot read it. Started as that user already (outside the image), nothing changes and the
  start log says the environment stays readable; started as root without it, the log says agents
  run as root. Windows: refused when set, since a process cannot change user there.
  *Amended by ADR-0054:* every service image now starts as root and drops itself the same way
  (one `dropTo` in `@flowbench/service-node`); the user is `FLOWBENCH_RUN_AS` (`uid:gid` the
  entrypoint works out, or a name), which replaces `FLOWBENCH_ENGINE_USER`.

## Consequences

- `FLOWBENCH_ENGINE_SERVERS='{"github":{"type":"http","url":"https://api.githubcopilot.com/mcp/","headers":{"Authorization":"Bearer ${GITHUB_PERSONAL_ACCESS_TOKEN}"}}}'`
  in `.env` (single-quoted: compose would otherwise fill `${…}` itself) and `GITHUB_PERSONAL_ACCESS_TOKEN=…` in the tools env file is now the way: the
  definition holds no secret, and no agent's environment does.
- A stdio server that read its token by inheriting the engine's environment still works (unnamed
  variables still pass), but the token is then readable by agents. Naming it in the server's `env`
  as `${NAME}` keeps it from them.
- What this does not cover: a header value is handed to the agent's own process (it makes the HTTP
  call), and a stdio server's environment lives in a process the agent starts, as the same user, so
  an agent's tools that look at its own process can still find them. A token should still be scoped
  to what the workflow's tools need. Running agents as a user of their own is the next step, and
  belongs with the node agent (docs/services.md).
- Changing the image's start user takes a rebuild (`docker compose up -d --build`); until then the
  engine runs as node, and only the first two rules apply.

## Alternatives considered

- **Expand `${NAME}` when the configuration is read.** The definition would hold the token in the
  engine's memory as configuration and in every error that prints it; filling at turn time keeps it
  to the one call, as `{param:…}` already is, and a server no run binds needs no variable.
- **Pass agents only an allow-list of variables, as scripts get (W17).** The engine knows no agent
  from another (harness-agnostic): each needs its own credentials and settings under names only it
  knows. Removing what the engine knows to be its own is the rule that holds for any agent.
- **Read the tokens from a file instead of the environment.** A file the engine reads as node is a
  file its agents, as node, read too. Only a change of user puts something out of their reach, and
  with it the environment is protected as well, so the file adds a place to configure for no gain.
- **Run each agent as a user of its own.** The strongest isolation, but it needs user management in
  the image and a checkout both users can write; it belongs with the node agent that runs turns
  across a process boundary (docs/services.md), not in this fix.
