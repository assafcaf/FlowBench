# ADR-0043: Agents name their harness; the engine runs one ACP agent per harness

- **Status:** Accepted
- **Date:** 2026-12-04
- **Decided by:** assaf asked for Codex and Pi as agents in workflows, not only Claude Code (2026-12-04, item 2). The coordinator worked it out on his standing delegation. Accepted by the tech lead on assaf's delegation of 2026-12-06 (FLOW-108, 2026-12-08).
- **Amended by:** ADR-0046 (the harnesses an engine runs are the machine's setup, kept by the engine and seeded once from `FLOWBENCH_ENGINE_AGENT`/`FLOWBENCH_ENGINE_AGENTS`; readiness answers for each). ADR-0047 (every tool server reaches every harness through ACP; T9 is decided by the harness's capability, never its name, and T8 is gone).
- **Builds on:** ADR-0026 (any ACP agent from configuration), ADR-0037 (needs bound per repository), ADR-0041 and ADR-0042 (plumbing never touches the user's definitions).
- **Supersedes:** assumption AC1 (one agent program per engine, "until a run names its harness").

## Context

The compiler already emits harness files for three targets: Claude Code (`.claude/`), Codex (`.codex/`, `.flowbench/agents/`) and Pi (`.pi/`, `.flowbench/agents/`). The engine, though, ran one ACP agent for every turn (`FLOWBENCH_ENGINE_AGENT`). The Run dialog refused a workflow unless the engine's single target was among the workflow's targets. So a workflow ran on one harness or not at all, and Codex and Pi were reachable only by swapping the engine's one agent, which then ran every step.

What each harness offers over ACP (checked on the real programs, 2026-12-04):

| | Claude Code | Codex | Pi |
|---|---|---|---|
| ACP agent | `claude-agent-acp` | `codex-acp` 0.16.0 (Zed; a Rust binary that carries Codex) | `pi-acp` 0.0.35 + `@earendil-works/pi-coding-agent` 1.8.0 |
| Its role | the `agent` option (`.claude/agents/<a>.md`) | `-c developer_instructions=…` (shows as a developer message) | the guard extension appends it to the system prompt (`before_agent_start`) |
| Its tools | `.claude/settings.json` + the agent's file | `.codex/rules/*.rules` + its sandbox mode | the guard extension sets them (`setActiveTools`, `session_start`) |
| Model and effort | the agent file | `session/set_config_option` (categories `model`, `thought_level`) | the same (`model` values are `provider/model`) |
| Tool servers (MCP) | stdio and HTTP | stdio and HTTP | none: `pi-acp` drops the session's servers |
| Sign-in | `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` | `OPENAI_API_KEY` / `CODEX_API_KEY`, or `codex login` | the provider's key, or `pi` then `/login` |
| Linux sandbox | none of its own | bubblewrap (missing in the image) | none |

Other tools that run several coding agents (Zed's external agents, Vibe Kanban's executors) do it the same way: one ACP or CLI process per agent kind, picked per task, with model and mode set over the protocol rather than by rewriting the agent's prompt.

## Decision

1. **A Library agent may name its harness** (`AgentDef.harness`: `claude`, `codex` or `pi`). Without one it runs on the workflow's first target. The compiler emits the files of every harness a used agent names, as well as the listed targets. An unknown harness is error T1.
2. **The run plan names each agent step's harness**, and, for Codex and Pi, the model and effort the agent's `models`/`effort` resolve to for that harness. The engine's turn carries them.
3. **The engine runs one ACP agent per harness.** `FLOWBENCH_ENGINE_AGENT` stays the default (its `target`, `claude` unless set). `FLOWBENCH_ENGINE_AGENTS` adds more, keyed by harness. Two agents for one harness is an invalid config. Readiness names every agent program that is missing. The engine refuses to start a plan that names a harness it does not run, before any step runs. `GET /v1/agent` (engine-api 1.5) lists the harnesses, and the Run dialog checks against that list. It no longer checks the engine's one target.
4. **Model, effort and options are set over ACP** (`session/set_config_option`) after the session opens, never by words in the prompt. An agent's config may set options by id (`options`, e.g. Codex's `mode`). A value is matched by exact id, then exact name, then a unique case-insensitive part. Anything else fails the turn, naming what the agent offers.
5. **The role reaches each harness by that harness's own feature.** Each one reads `.flowbench/agents/<agent>.md` from the run's checkout. The engine fills `{role}` (or `{role|json}`) in the agent's arguments or environment. Codex gets it as developer instructions. Pi gets it through its launcher in the harness (`.pi/flowbench-agents/<agent>`, `--append-system-prompt <role file>`; QA P15-5, before that `FLOWBENCH_ROLE`). No FlowBench text is added (assaf, 2026-12-01: no tokens of ours in agent calls).
6. **Pi cannot be given tool servers yet.** A step with needs whose agent runs on Pi is compile error T9, so it never starts a run that would stop at that step.
7. **Docker:** the engine image carries `codex-acp`, `pi-acp` and Pi, pinned in `docker/agents/package-lock.json` and installed with no install scripts. compose ships a default `FLOWBENCH_ENGINE_AGENTS` for both. It passes `OPENAI_API_KEY`, `CODEX_API_KEY`, `GEMINI_API_KEY` and `OPENROUTER_API_KEY` when set. It keeps `~/.codex` and `~/.pi` in volumes, so a `codex login` or Pi `/login` inside the container persists.

## Consequences

- A workflow may mix harnesses step by step, e.g. a Codex drafter and a Pi polisher (`tests/docker/harnesses.ts` runs exactly that in the shipped compose, with a fake model).
- Codex in Docker runs with its own sandbox off (`mode: full-access`). The container is the boundary, and Codex's `auto` mode cannot run a command there without bubblewrap. Its `.codex/rules` still apply.
- Pi is started with `-a` (it trusts the project's extensions), so the compiled guard extension loads. A repository's own Pi extensions load too. That is the same trust Claude Code gives a repository's `.claude/settings.json`.
- An engine with no Codex or Pi agent configured still runs Claude-only workflows as before. A workflow that needs one is refused in the Run dialog and at start, with the setting to add.
- Pi is never given a Claude Code subscription token. Pi reads `ANTHROPIC_OAUTH_TOKEN`, but using the person's Claude subscription from another client is the subscription's terms to judge, not ours. Pi uses its own sign-in or a provider key.

## Alternatives considered

- **One harness per run (the run picks it):** simpler, but a workflow could not use the agent that fits each step, and the Library agent would not say where it runs.
- **Run Codex and Pi as their own CLIs (`codex exec`, `pi -p`) instead of ACP:** loses permission requests, streaming, cancel and resume, which the engine already speaks over ACP (ADR-0026).
- **Put the role and model in the prompt:** adds our words to the user's agent calls, which assaf ruled out.
