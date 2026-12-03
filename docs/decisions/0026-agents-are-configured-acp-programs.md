# ADR-0026: The engine reaches every agent through ACP, as a program named in configuration

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-03. It meets the core principles: any agent through ACP, named in configuration; the engine knows no agent by name, answers no permission itself and adds nothing to the prompt.

## Context

The platform must run any harness (Claude Code, Codex, Gemini CLI, Pi) and inject no words of its own into an agent's work. The studio's runner knew each agent by name in code (`agents.ts`): how to start it, which `_meta` makes it run as a given agent definition, which environment keeps it off the person's own connectors. An engine on a server must not need a code change to run another agent.

## Decision

- `packages/agent-acp` runs one turn through the Agent Client Protocol and knows no agent by name.
- The agent is configuration (`FLOWBENCH_ENGINE_AGENT`): its program, arguments, environment and session `_meta`, with `{agent}`, `{cwd}` and `{roleFile}` filled per turn. For example, Claude Code is `{"command": "claude-agent-acp", "env": {"ENABLE_CLAUDEAI_MCP_SERVERS": "false"}, "meta": {"claudeCode": {"options": {"settingSources": ["project"], "agent": "{agent}"}}}}`.
- Tool servers are configuration too (`FLOWBENCH_ENGINE_SERVERS`), and a turn gets exactly the ones its run bound; `{param:…}` in their environment or headers is filled from the turn's secrets for that call only (ADR-0023).
- Every permission the agent asks goes to the person; the person's words go into the live session where the agent says it can take them (`_session/steering`); Stop cancels the session and ends the process after a grace.

## Consequences

- A new agent is a configuration change, proven by the same tests.
- One agent per engine until a run names its harness (assumption AC1). Engines with different agents can serve different runs.
- What the studio's code knew per agent (Codex's developer instructions inline, Pi's launcher) has to be expressible as arguments and `_meta`; where it is not, a small launcher script is the agent's program.

## Alternatives considered

- **Keep the studio's per-agent code**: works today, but every agent is a code change in the engine, against "the platform supports any workflow".
- **Each agent's own SDK**: richer per agent, but the engine would depend on every vendor's SDK.
