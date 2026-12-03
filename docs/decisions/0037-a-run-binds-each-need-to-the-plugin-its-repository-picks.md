# ADR-0037: A run binds each need to the plugin its repository picks

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** the coordinator, on assaf's standing delegation (2026-12-02), after a real run of a dressed harness on the engine in Docker started with no tracker although its repository picks one. It meets the core principles: the repository's own pick decides (the workflow names a kind of tool, never a vendor), the rule holds for any capability and any plugin, and the engine adds no words of its own to any agent call. Confirmed by the independent reviewer, 2026-12-03.

## Context

An agent step may need a kind of outside tool (`needs: ["tracker"]`). Each repository picks the Library plugin that fills it with `use_<need>=<plugin>` in `.flowbench/config.env`, and the compiled harness allows the step's tools as `mcp__<need>__*` (`needServerName`). The engine gives a turn exactly the servers its run bound (`StartRun.bindings`, ADR-0026), by the names the engine knows (`FLOWBENCH_ENGINE_SERVERS`). Nothing filled `bindings`: the Run dialog started every run with none, so a step that needs a tracker either was refused (a required need) or ran without one (an optional need). And a bound server would have gone by its configured name, so its tools would not have matched `mcp__<need>__*`.

## Decision

- At start, the client that read the repository (the Run dialog's studio) binds every need of the version's steps to the servers of the plugin the repository picks: `{ capability, servers: <the plugin's server names, in its order> }` (`runBindings` in @flowbench/core). An optional need the repository has not picked is left out. A required need with no pick, or a pick that names no plugin providing it, stops the start, naming the setting and the choices.
- The engine knows each server by the plugin's server name (unique across a Library, F2) in `FLOWBENCH_ENGINE_SERVERS`; that is where its address, command and credentials live.
- In a turn's session a bound server goes by its need: `tracker`, then `tracker-2`… for a plugin with more servers, whichever plugin was picked. The agent's tools are `mcp__tracker__…`, as the harness allows them.
- The binding is pinned in `RunStarted` like every other start fact; a restart starts with the same bindings (WEB6).

## Consequences

- Two repositories on one engine can pick different trackers; each run gets its own.
- `FLOWBENCH_ENGINE_SERVERS` names servers as the Library's plugins name them (`atlassian`, `linear`…), not as the need.
- A start from another client (the CLI, MCP) must send the bindings itself; the Gateway passes them as given, and the engine refuses a start that leaves a required need unbound.

## Alternatives considered

- **The engine reads `config.env` from the run's base commit**: it would make the engine read the dressed harness's own files to decide what a run is, where a start's facts belong in the start command.
- **Name the configured server by the need (`tracker`)**: one engine could then serve only one tracker, and the repository's pick would decide nothing.
- **Keep the configured name in the session**: the agent's tools would be `mcp__atlassian__…`, which the compiled harness does not allow.
