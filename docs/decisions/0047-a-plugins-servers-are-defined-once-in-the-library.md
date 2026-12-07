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

## Amendments

- **2026-12-07, amendment 1: a run says what its agents act as, and a server can keep to the run's repository (tech lead, after QA P15-6).** In the grill run an agent reached the person's GitHub repository through a tool server's token. A tool server acts as its token, on all that token reaches, and the person was never shown that before the start. github-mcp-server has no repository allowlist: its toolsets, read-only mode and lockdown limit what it does, and its own docs say lockdown is not an authorization boundary. So the boundary is the token, and the platform's job is to say what each one reaches and to give a server that can limit itself the run's repository.
  1. **The Run dialog lists every credential per tool server.** The engine's start check (`/v1/check`, engine-api/1.15) answers `credentials`: for each server a run's agents are given that reads a `${NAME}`, its secrets by name and, where the token's shape tells, how far it reaches (`credentialsOf`, contracts). The Gateway passes them through the preflight (gateway/1.11). The dialog draws one line per server under the stages, e.g. "github (the run's tracker): acts as the token in GITHUB_TOKEN, on whatever that token can reach" (`credentialWords`). **Starting the run is the consent**: the list is part of the plan whose token the start carries, so a start never consents to credentials it did not show. Values never leave the engine.
  2. **The run's repository is a platform slot, `${FLOWBENCH_REPOSITORY}`.** A server definition may read it (`--repository ${FLOWBENCH_REPOSITORY}`, a toolset's owner/repo filter). The engine fills it per run, never from the machine's setup, from `RunStarted.repository` (engine/1.10).
     - **The rule: the run's repository is its primary repository, the one the run's branch is made in (`place.repo`), as that repository's `origin` remote names it on its host (`owner/name`, or a group path).** The engine reads it from the person's repository at the check and at the start, and replaces whatever a client sent. It never picks another remote, another repository of the run, or a default.
     - A plan that gives a server reading the slot, on a repository whose origin names no hosted repository, is refused at the check and at admission, naming the server and what to add. A turn is never given a stand-in.
     - Readiness does not probe such a server (it has no repository until a run gives it one); the runner's check before the turn does (P7-3).
     - The slot is never a secret: readiness, M5 and F23 leave it out, as they leave out `${FLOWBENCH_STEP_DIR}`.
  3. **Fine-grained tokens are advised, and a wide token is said.** Settings › Runs and docs/plugins.md advise a token limited to the repositories runs need. Readiness reads each present secret's shape against one table, `TOKEN_SHAPES` (contracts), which F23 uses too: a pattern, what it is and, for a shape that reaches everything its owner can reach (a classic GitHub token, a GitLab personal token, an Atlassian or Linear API key), that reach. A run that would act as one gets warning M8; Settings shows the reach beside the secret. A new vendor is one row of data. Readiness carries the reach in words, never the value.
  - **Proven** in:
    - `contracts/test/credentials.test.ts`: the credential list and its words, the slot left out of secrets, the reach from the table, M8.
    - `engine-node/test/clone.test.ts`: the repository read from https, ssh and scp-style origins; nothing for a local path, a file URL, or another remote.
    - `engine/test/integrity.test.ts`: `RunStarted.repository`, and a turn given servers carries it.
    - `agent-acp/test/runner.test.ts`: the slot filled from the run, never from the machine; no repository fails the turn.
    - `engine-server/test/http.test.ts` and `machine.test.ts`: the check's credentials and repository, the refusal with no origin, a client's repository replaced, the readiness reach.
    - `gateway/test/dress.test.ts`, `studio/test/launch.test.ts` and `web/test/runs/credentials.test.tsx`: the list reaches the dialog and changes the plan's token.
