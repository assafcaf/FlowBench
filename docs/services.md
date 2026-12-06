# FlowBench services: a one-page map

FlowBench lets a person **design a workflow** (steps, agents, gates, loops), **publish** it as a frozen version, and **run** it on a repository with coding agents doing the work. The platform is split into a few services. Each one owns its own data and speaks a versioned contract. People reach all of them through one door, the Gateway.

This page explains how the parts fit. Each service's spec has the exact rules, and the decision records (`docs/decisions/`) say why.

## The principles everything follows

1. **Platform behaviour depends only on the platform.** A workflow or a repository never changes how FlowBench itself behaves. FlowBench runs any workflow.
2. **The engine runs exactly what the workflow defines.** It doesn't retry, redo, reorder or skip anything the workflow didn't ask for, and it never judges the workflow's design ([engine spec](engine-spec.md)).
3. **No platform words in an agent's prompt.** The engine adds nothing of its own to what an agent is told. An agent asks the person only through a question file its step declares ([ADR-0016](decisions/0016-an-agent-asks-only-through-a-declared-question-file.md)).
4. **Each service owns its data**, in its own database, and talks to the others only through contracts ([ADR-0003](decisions/0003-services-talk-through-versioned-contracts.md), [ADR-0008](decisions/0008-each-service-owns-its-data.md)). Nothing that must last lives in a browser.
5. **Nothing is lost, nothing is done twice.** A run is an append-only log of events ([ADR-0002](decisions/0002-run-state-is-an-event-log.md)). Every command carries an idempotency key, so a retry gets the first answer. Two writers meet by revision checks or fenced leases, never by "last one wins".
6. **Every choice is written down.** A choice the code makes that no workflow or contract decides is a row in [assumptions.md](assumptions.md). Every rule the tools can check is checked ([engineering standard](engineering-standard.md)).

## The map

```mermaid
flowchart LR
  subgraph People
    WEB["Web app<br/>(editor, runs)"]
    MCP["MCP / CLI"]
  end
  DOOR["Web door<br/>(same origin, holds the sign-in)"]
  subgraph GW["Gateway: the one door"]
    G["sign-in · sessions<br/>who acts · run owners"]
    REG[("Registry<br/>projects, drafts, versions")]
    LIB[("Library<br/>shared agents, skills, plugins…")]
    CMP["Compiler<br/>(keeps nothing)"]
  end
  ENG[("Engine<br/>runs, as event logs")]
  AST[("Assistant<br/>conversations")]
  WRK["Workers<br/>git · scripts · agent turns"]
  AGT["Any ACP agent<br/>(Claude Code, Codex…)"]
  TOOLS["Workflow tools<br/>(MCP server)"]

  WEB --> DOOR --> G
  MCP --> G
  G --> REG
  G --> LIB
  REG -- "compile each version" --> CMP
  G -- "start · commands · events" --> ENG
  G -- "conversations" --> AST
  ENG --> WRK --> AGT
  AST --> AGT
  AGT -. "edits the draft, as the person" .-> TOOLS -.-> G
```

Cylinders keep data. The Gateway calls the Registry, the Library and the Compiler directly, as modules. The engine and the Assistant are services with their own HTTP API and data, and they answer only the Gateway ([ADR-0004](decisions/0004-engine-runs-as-its-own-process-first.md)). On one machine, `packages/stack` starts them all together.

## What each service does

| Service | Owns | In one sentence | Read |
|---|---|---|---|
| **Gateway** | people, sessions, who started which run | The one door: it signs people in, fills in who is acting, lets each person act on their own runs, and passes requests to the services. | [engine-service-spec §6](engine-service-spec.md), [ADR-0024](decisions/0024-the-engine-answers-only-the-gateway.md) |
| **Registry** | projects, one shared draft each, published versions | Keeps what people design. A version is frozen forever, together with what it compiled to: a run plan, or the problems that stop it running. | [registry-spec](registry-spec.md), [ADR-0013](decisions/0013-the-registry-keeps-projects-drafts-and-versions.md) |
| **Library** | shared agents, skills, plugins, rules, artifact types, scripts | The building blocks every project can copy. Each has frozen versions. Find searches here. | [library-spec](library-spec.md), [ADR-0015](decisions/0015-the-library-keeps-shared-entities-projects-keep-copies.md) |
| **Compiler** | nothing | Turns a workflow into the **run plan** the engine walks and the **harness** a repository is dressed with. The same input always gives the same output. | [compiler-spec](compiler-spec.md), [ADR-0014](decisions/0014-the-compiler-is-a-stateless-service.md) |
| **Engine** | every run's event log, leases, run workspaces | Runs a published version: it decides each next step from the log and hands the work to workers. | [engine-spec](engine-spec.md), [engine-service-spec](engine-service-spec.md) |
| **Workers** | nothing of their own | Do the engine's effects on a machine: git (worktrees, commits, merges), the workflow's scripts, and agent turns over ACP. | [ADR-0025](decisions/0025-workers-speak-a-versioned-message-contract.md), [ADR-0026](decisions/0026-agents-are-configured-acp-programs.md) |
| **Assistant** | each person's conversations | Where a person talks with an agent: the editor's Assistant, Ask on a run, a run's review. | [assistant-spec](assistant-spec.md), [ADR-0027](decisions/0027-the-assistant-is-its-own-service.md) |
| **Workflow tools** | nothing | The editing tools an agent uses (add a step, connect, validate…). They read and save the project's shared draft through the Gateway, as the person. | [workflow-tools-spec](workflow-tools-spec.md), [ADR-0030](decisions/0030-agent-tools-edit-the-shared-draft-through-the-gateway.md) |
| **Web app** | nothing that must last | Draws the editor and the runs. It reaches the Gateway through a door on its own origin and holds no credential. | [cutover-spec](cutover-spec.md), [web-registry-cutover](web-registry-cutover.md), [run-view-spec](run-view-spec.md) |

## A run, start to finish

1. **Design.** You edit the project's draft in the editor, or the Assistant's agent edits it with the workflow tools. Every save names the revision it read, so two editors never overwrite each other.
2. **Publish.** The Registry freezes the draft as version *n* and asks the Compiler for its run plan and harness hash. A version that doesn't compile is still kept, marked not runnable.
3. **Start.** You start a run of a published version on a repository. Until a Repos service exists, the studio server inside the web app checks the repository first through the Gateway's preflight, writing nothing there; the run starts from the branch's commit and the engine lays the harness on the run's own branch ([ADR-0048](decisions/0048-a-run-never-writes-to-the-persons-repository.md)). The Run dialog reaches it through the Gateway, which passes each request on with a grant for that one request ([ADR-0033](decisions/0033-the-run-dialog-goes-through-the-gateway-with-a-launch-grant.md)), so it works wherever the page reaches the Gateway: one machine, containers, a server. The Gateway records the run as yours, reads the version's run plan from the Registry, and hands it to the engine.
4. **Run.** The engine takes a lease on the run and makes a workspace for it, outside your own checkout ([ADR-0022](decisions/0022-run-files-live-in-a-platform-workspace.md)). It then walks the plan: each step becomes an effect that a worker does. That can be a git move, a script, or an agent turn.
5. **Ask.** When an agent writes its question file, or asks a permission, the engine records it and waits. You answer through the Gateway, and your answer is a command in the log.
6. **Watch.** Every fact is an event in the run's log. The page folds those events into what you see (`run-view`), live over a stream.

## How the services talk

- **Contracts.** Each service's requests, answers and events are typed and versioned in `packages/contracts`. Both sides prove every message: a service reads a command strictly (an unknown field is refused), and a client reads an answer, an event or a stream tolerantly (a field or an event type a newer minor added is dropped or skipped). One schema gives both readers (`readCommand`, `readAnswer`, `readEvent`). A minor version only adds; anything else is a new major, and `check:standard contracts` holds every change to that against main. Each service names its contracts on `/readyz`; a client that finds another major says so in plain words, naming what to restart ([ADR-0055](decisions/0055-readers-accept-newer-minor-versions-and-name-a-major-mismatch.md)). The deployment shape (compose files, env names, mounts) is versioned the same way: a service started under another setup refuses to serve and says to start FlowBench again, and `/readyz` names the commit its image was built from (`image`) and the commit of the code it runs (`code`; they differ only while dev mode syncs). A refusal names its cause (`reason`), and clients explain failures from it, never from the HTTP status.
- **One door.** Only the Gateway talks to the engine and the Assistant, using a service token. Everything else goes through the Gateway as a signed-in person.
- **Commands and queries.** A command changes state and needs an idempotency key, which is kept 7 days. A query changes nothing.
- **Events.** The engine, the Registry, the Library and the Assistant each write an ordered stream with no gaps. A client reads it from a sequence number, or follows it live.

## Where to go next

- What every service must meet: [engineering-standard.md](engineering-standard.md)
- Every choice the code makes, and why: [assumptions.md](assumptions.md)
- What each service does when things break: [failure-modes/](failure-modes/)
- Dependencies and why each one was chosen: [stack.md](stack.md)
