# ADR-0047: A plugin's tool servers are defined once, in the Library, and reach every harness through ACP

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06), after the integrations stress test and the QA setup findings.
- **Amends:** ADR-0037 (the engine knew servers by name in `FLOWBENCH_ENGINE_SERVERS`), ADR-0026 (servers as engine configuration). ADR-0040's `${NAME}` filling stays.

## Context

A plugin's server (its command or URL, arguments, headers) is written in the Library, and again, under the same name, in the engine's `FLOWBENCH_ENGINE_SERVERS` (integrations #6, QA #10). The two copies can differ and nothing compares them before a start. Separately, servers reach an agent two ways: a step's needs through ACP `mcpServers` (any harness), an agent's own plugins through `.mcp.json` (only Claude Code reads it), so Codex and Pi agents lose their plugins in app runs (integrations #7).

The reason for the engine copy was credentials (ADR-0040). Credentials are values; the shape of a server is not a secret.

## Decision

1. **The Library plugin is the one definition** of each of its servers. Secrets appear in it only as `${NAME}` slots. The plan pins the definitions (`plan.servers`, part of the version and so of its hash); bindings and agent steps name them. A run's start carries no definitions.
2. **The engine supplies only values**: it fills `${NAME}` from its secret store (ADR-0046) when a turn starts, as ADR-0040 already does, and keeps them out of agents' reach as ADR-0040 says. `FLOWBENCH_ENGINE_SERVERS` stays only as a per-machine override (a local path to a program) and is reported as such in readiness.
3. **Every tool server reaches a turn through ACP `mcpServers`**, the step's needs and the agent's own plugins alike, for every harness. In engine runs the harness carries no server entries in `.mcp.json`; the compiler's engine target leaves them out. `.mcp.json` stays for a harness installed in a repository for use outside FlowBench (ADR-0048).
4. **Compile against a target** (ADR-0046) reports a server whose transport the harness does not take, a missing secret, or a missing program, on the plugin page and in the Run dialog, before a run is tried.

## Consequences

- A new user adds a plugin once and types its token once, in Settings.
- T8 is deleted: Codex agents get the same servers as Claude Code. An agent with plugins, or a step with needs, on a harness that takes no tool servers is an error (T9), decided by capability (the machine's readiness `toolServers`, else the harness's declared default: Pi none), never by the harness's name.
- A plugin's stdio command runs on the engine machine. That is the same trust a workflow's scripts already have; the engine runs only programs that exist there, and readiness names any that don't.

## Alternatives considered

- **Offer to copy the Library definition into the engine's configuration**: removes the typing, keeps two copies that can drift.
- **Keep `.mcp.json` for Claude Code and ACP for the others**: two paths for one thing, and the stress test showed the second path is the one that gets forgotten.
