# FlowBench real app: service breakdown

Status: proposal, 2026-11-08. Nothing here is decided. Built on the team's PhoPho pages, not from scratch: *How to build this – architecture proposal* (Maor, 31 Oct), *Decision: ACP, and why not A2A*, *Resources* R1–R7 and *Execution* X1–X8 (Nadav, 6–7 Nov), *Feature request: the console session* (7 Nov), plus `model/compiler-model.md` and `11-feature-list.md`.

**If you remember one thing:** FlowBench has **twelve services as boundaries in the code** but ships as **three things**: a cloud control plane, a node agent on each machine, and a compiler package that both of them (and the browser editor) run. The ACP wrapper is not a cloud service; it lives inside the node agent. Each service owns its own tables in one Postgres.

---

## 1 · The whole picture

(Rendered: `img/overview.png`.)

```mermaid
flowchart LR
  subgraph USER["People"]
    WEB["Web app<br/>(the mock, made real)"]
    CLI["flowbench CLI"]
  end

  subgraph CLOUD["Control plane (our cloud)"]
    direction TB
    API["API gateway<br/>+ Identity & tenancy"]
    REG["Registry<br/>primitives, workflows,<br/>versions, layers"]
    COMPW["Compile worker"]
    ORCH["Run orchestrator<br/>(durable execution)"]
    FLEET["Fleet<br/>machines, logins, placement"]
    ATT["Attention<br/>inbox, gates, notify"]
    INT["Integrations<br/>connectors, triggers, delivery"]
    LINK["Node link<br/>(WebSocket, our protocol)"]
    EVT["Event log<br/>+ Analytics (read path)"]
    MCPS["FlowBench MCP server<br/>(for the console session)"]
  end

  subgraph STORE["Storage"]
    PG[("Postgres<br/>one schema per service")]
    OBJ[("Object store<br/>bundles by hash,<br/>artifacts, plugins")]
  end

  subgraph MACHINE["Each linked machine"]
    NODE["Node agent<br/>place · run · watch · emit"]
    ACP["Harness adapter<br/>= ACP client"]
    CC["Claude Code / Codex<br/>(ACP adapters)"]
    VAULT["Secret resolver"]
  end

  COMPLIB{{"Compiler package<br/>validate · resolve · lower<br/>(pure, no I/O)"}}

  WEB --> API
  CLI --> API
  API --> REG & ORCH & FLEET & ATT & INT & EVT
  REG --> COMPW
  COMPW -. uses .-> COMPLIB
  WEB -. uses for live checks .-> COMPLIB
  CLI -. uses .-> COMPLIB
  COMPW --> OBJ
  ORCH --> FLEET
  ORCH --> ATT
  ORCH <--> LINK
  LINK <== "outbound WebSocket, mTLS" ==> NODE
  NODE --> ACP --> CC
  NODE --> VAULT
  NODE --> OBJ
  INT --> ORCH
  ATT --> INT
  ORCH --> EVT
  MCPS --> API
  CLOUD ==> PG
```

The arrows that cross the cloud/machine line are the only real network boundary (team proposal §2). Everything else is a module call inside one image until scale says otherwise.

---

## 2 · The services, one row each

Your four guesses map like this: **platform** → API gateway + Identity + Registry + Orchestrator (it is several services, not one); **compiler standalone** → yes, as a package with three hosts; **ACP wrapper** → yes, as the harness adapter inside the node agent; **DB** → one Postgres, one schema per service, plus an object store.

| # | Service | Owns (single writer) | Main API | Runs where | Feature areas |
|---|---|---|---|---|---|
| 1 | **Web app** | nothing (UI state only) | calls the public API | browser | M, all screens |
| 2 | **API gateway + Identity & tenancy** | orgs, users, teams, members, roles (`Owned`, `Member`), API tokens | REST + SSE for live updates; auth; RBAC check on every call | cloud | L (SSO, RBAC) |
| 3 | **Registry** | primitives (Agent, Skill, Plugin, Resource, Artifact, Instructions), workflows, drafts, **immutable versions**, layers, overrides, pins, projects | CRUD on drafts; `publish(draft) → version`; `manifest(version, project)` | cloud | A, B, C |
| 4 | **Compiler** (package) | nothing; pure function | `validate(model)`, `resolve(manifest) → ResolvedWorkflow`, `lower(resolved, target) → bundle + origins + diagnostics` | browser, CLI, compile worker, node agent (drift check) | A, D |
| 5 | **Compile worker** | bundle index (hash → object key, compiler version) | `compile(manifest_hash, target) → bundle_hash` (cached by hash) | cloud | D |
| 6 | **Run orchestrator** | runs, step runs, attempts, run state machine, timers (gate timeouts, retries), interventions | `startRun`, `pause/resume/cancel/retry`, `onEvent` from nodes | cloud | E, F |
| 7 | **Fleet** | machines (keypair identity), enrolment, capabilities, slots, subscriptions, logins, access lists | `enrol`, `placement(step) → machine + login or refusal reason` | cloud | H |
| 8 | **Node link** | live connections, protocol versions | the cloud↔machine contract (ours, versioned like an external spec) | cloud edge | H, F |
| 9 | **Node agent** (+ ACP adapter) | per-session checkouts, local logs; never secrets at rest | over the link: `assign`, `cancel`, `steer`; emits events, artifacts | each machine | D (placement), F |
| 10 | **Attention** | attention items (gates, failures, questions, reviews), decisions, review cap | `inbox(user)`, `decide(item, decision)`; push notifications | cloud | G |
| 11 | **Integrations** | connectors, OAuth grants (refs), automations (trigger → mapping → pinned workflow → deliver), webhooks in | `onWebhook`, `deliver(run, target)`, `notify(channel)` | cloud | I, K |
| 12 | **Event log + Analytics** | append-only events, artifact lineage, metrics views | `append` (write); `query` on a read replica (A/B, blame, insights) | cloud | J, L (audit) |
| — | **FlowBench MCP server** (later) | nothing | the console's operation surface: read, answer, act, steer, propose | cloud | console session |
| — | **Storage** | Postgres (rows), object store (bundles by hash, artifacts, plugin packages) | | cloud | |
| — | **Secrets** | stay in the customer's vault; FlowBench stores references only | node reads the value at spawn | machine → vault | L |

### Why these lines and not others

- **Single writer per table.** Each row in "Owns" is written by one service only; others read through its API or the event log. This is what makes a later split cheap (the "database per service" rule from microservices, applied inside a monolith; Shopify's modular monolith works the same way).
- **Registry and Orchestrator are apart** because one is about *definitions that never change once published* and the other about *runs that change every second*. Same split as GitHub (workflow files vs. Actions runs) and Temporal (workflow code vs. history service).
- **Fleet is apart from the Orchestrator** because placement must explain itself (X4: capability, credentials, capacity, then locality) and the Resources screen reads it without any run in view.
- **Attention is its own service** because the inbox is FlowBench's center (one inbox for gates, failures, questions, reviews), and it is fed by runs, by integrations and later by the console.

---

## 3 · The compiler: one package, four hosts

```mermaid
flowchart LR
  M["Manifest<br/>(frozen at publish:<br/>version + pins + layer versions<br/>+ project + compiler version)"]
  subgraph C["Compiler package (pure)"]
    V["validate<br/>C1–C36"] --> R["resolve<br/>workflow, then project"] --> L["lower<br/>per target × platform"]
  end
  M --> V
  L --> B["Bundle<br/>files + line origins + diagnostics<br/>key = hash"]
  B --> OBJ[("Object store<br/>by hash")]

  E1["Browser editor:<br/>live checks while you draw"] -.-> C
  E2["CLI: flowbench validate / compile / check"] -.-> C
  E3["Compile worker: bundles for runs"] -.-> C
  E4["Node agent: drift check<br/>(hash on disk vs bundle)"] -.-> B
```

- **Pure, like Terraform's plan.** `compile(manifest, target) → bundle` reads nothing else: no network, no clock, no "latest". The team proposal's reasons hold (determinism, cache by hash, golden-file tests). Bazel and Nix use the same idea: inputs hashed, outputs content-addressed, cache for free.
- **Standalone as a package, not as a network service.** A compiler behind HTTP would stop the editor from checking as you draw (the mock does this today with `cmodel.js`) and the CLI from working offline. The compile worker is just the cloud host for the same package.
- **Language: TypeScript.** It is the only choice that runs natively in the browser, in Node for the worker and as a single-file CLI (bundled), and it continues `cmodel.js`. JSON Schema for the export comes from the TS types (roadmap item 1). If speed ever matters, Rust compiled to WASM keeps all four hosts.
- **Targets are adapters inside it:** `claude-code`, later `codex`, each × `linux | macos | windows` (proposal §6), each with a conformance report of what it could not express.

---

## 4 · The machine side: node agent and the ACP wrapper

```mermaid
flowchart TB
  LINK["Node link (cloud)"] <== "WebSocket, mTLS,<br/>dialled OUT by the node" ==> N
  subgraph N["Node agent (one Go binary per machine)"]
    direction TB
    H["Handshake: keypair id, OS, arch,<br/>harness versions, runtimes, labels,<br/>slots, logins (R2, R3, R7)"]
    S["Session supervisor<br/>one slot = one session"]
    W["Checkout manager<br/>fresh tree per session (X6)"]
    P["Placer<br/>download bundle by hash, write files,<br/>keep out of git, drift check"]
    SR["Secret resolver<br/>vault → env at spawn, never disk/logs"]
    A["Harness adapter = ACP client<br/>session/new, prompt, cancel,<br/>permission requests, events"]
    U["Artifact uploader<br/>step done = artifacts committed (X7)"]
  end
  A <-- "ACP over stdio (JSON-RPC)" --> CC["claude-code ACP adapter<br/>codex ACP adapter …"]
  U --> OBJ[("Object store")]
  P --> OBJ
```

- **ACP is spoken only here**, between the node and the local harness process. It never crosses to the cloud (team decision, 7 Nov). The cloud↔machine contract is ours.
- **Outbound only.** The node dials the cloud and holds the connection, so it works behind NAT and nothing connects into a laptop. This is how GitHub Actions self-hosted runners, Buildkite agents and Prefect/Dagster hybrid workers all work.
- **Go for the node** (team proposal §5): one static binary, easy cross-compile. The ACP adapters are separate processes over stdio, so the node's language does not have to match theirs.
- **v0 shortcut** from the ACP decision: with only Claude Code as a target, the adapter can call the Claude Agent SDK directly; the adapter interface stays the same so ACP slots in for the second target.
- **ACP permission requests** (the harness asks "may I run this?") become Attention items when the step's `permission_mode` says ask; that is how a mid-turn question reaches your inbox.

---

## 5 · How they talk: three flows

### 5.1 Publish

```mermaid
sequenceDiagram
  actor U as You
  participant W as Web app
  participant R as Registry
  participant C as Compiler (in browser)
  participant K as Compile worker
  participant O as Object store
  U->>W: Review and publish
  W->>C: validate(draft)
  C-->>W: no errors
  W->>R: publish(draft)
  R->>R: freeze version + pins + layer versions → manifest, hash it
  R->>K: compile(manifest, claude-code × linux)
  K->>O: put bundle by hash (skip if present)
  K-->>R: bundle_hash, diagnostics
  R-->>W: v13 published
```

### 5.2 Start a run (ticket from Jira)

```mermaid
sequenceDiagram
  participant J as Jira
  participant I as Integrations
  participant Or as Orchestrator
  participant F as Fleet
  participant L as Node link
  participant N as Node agent
  participant H as Claude Code (ACP)
  J->>I: webhook: ticket labelled
  I->>Or: startRun(automation → pinned v12, ticket)
  Or->>F: placement(step "Write spec")
  F-->>Or: machine m2 + login (or a refusal with its reason)
  Or->>L: assign(step run, bundle_hash, runtime)
  L->>N: assign
  N->>N: fresh checkout, place bundle, resolve secrets
  N->>H: session/new + prompt (ACP)
  H-->>N: updates, tool calls, permission requests
  N-->>L: events, artifacts uploaded
  L-->>Or: step run done (artifacts committed)
  Or->>Or: next step by connections
```

### 5.3 A gate (human decision)

```mermaid
sequenceDiagram
  participant Or as Orchestrator
  participant A as Attention
  participant I as Integrations
  actor U as You
  Or->>A: create item (gate "Ticket gate", evidence)
  A->>I: notify (Slack, email)
  Note over Or: durable timer: timeout_hours → on_timeout
  U->>A: approve (inbox, a key)
  A->>Or: decision = approve
  Or->>Or: follow the "decision == approve" connection
```

---

## 6 · Data: who owns what

```mermaid
flowchart LR
  subgraph PG["Postgres (one schema per service)"]
    id["identity.*<br/>orgs, users, members"]
    reg["registry.*<br/>primitives, workflows,<br/>versions (immutable), layers,<br/>overrides, manifests"]
    run["runs.*<br/>runs, step_runs, attempts,<br/>interventions, timers"]
    fl["fleet.*<br/>machines, capabilities,<br/>subscriptions, logins, acl"]
    at["attention.*<br/>items, decisions"]
    in["integrations.*<br/>connectors, grants (refs),<br/>automations, deliveries"]
    ev["events.*<br/>append-only, by month<br/>+ lineage"]
  end
  subgraph OBJ["Object store"]
    b["bundles/&lt;hash&gt;"]
    a["artifacts/&lt;run&gt;/&lt;id&gt;@v"]
    p["plugins/&lt;name&gt;@v"]
    t["transcripts/&lt;session&gt;"]
  end
  ev -. "read replica + materialized views" .-> AN["Analytics<br/>A/B, blame, insights"]
```

- **Published versions are rows that never update**; "current" is a pointer (team proposal §4.2).
- **Artifacts outlive the machine** (X5): bytes in the object store, Postgres holds ref, version and `derived_from`, which is the lineage graph.
- **Events are the system of record for what happened**, so A/B, blame, idle reasons and audit are queries, not new features. The analytics path reads a replica so scans never slow the write path.
- **Secrets never stored, never transit the cloud.**

---

## 7 · Ship as three things, split later

| Deployable | Contains | Why one unit |
|---|---|---|
| **Control plane** (one container image, several entrypoints) | API, Identity, Registry, Orchestrator, Fleet, Attention, Integrations, Event log, Node link; compile worker as its own entrypoint | three founders, a model still moving weekly; a transaction can change shape without crossing services |
| **Node agent** (one binary) | node agent + harness adapters | the only boundary forced by the network |
| **Compiler package** (npm + single-file CLI) | validate, resolve, lower, targets | must be byte-identical everywhere |

I agree with the team proposal here: microservices first would cost the thing we need most (cheap change). The twelve services above are **modules with their own API and schema**, so they can leave the monolith one at a time. The order they would leave, and the signal for each:

| Order | Split out | When |
|---|---|---|
| 1 | Compile worker | already a separate entrypoint; scale it when publishes queue |
| 2 | Node link | thousands of open WebSockets want their own scaling and deploys that don't drop connections |
| 3 | Analytics | when event scans need a column store (ClickHouse) |
| 4 | Orchestrator | when run volume needs its own capacity, or if we adopt Temporal |
| 5 | Integrations | when webhook bursts from many connectors need isolation |

---

## 8 · What leading products do, and what we take

| Product | How it is split | What FlowBench takes |
|---|---|---|
| **GitHub Actions** | definitions in the repo, a hosted control plane, self-hosted runners that long-poll out | outbound-only node; runs pinned to a definition; runner labels |
| **Buildkite** | hosted control plane, open-source Go agent on your machines; secrets stay on your side | the hybrid model is exactly "runs on your fleet"; Go agent; secrets on the machine |
| **Temporal** | server (history, timers, matching) + workers that run your code; durable execution | gates that wait hours, retries with `max_attempts`, timeouts: model the Orchestrator as durable execution, not ad-hoc jobs |
| **Terraform / HCP Terraform** | pure plan vs impure apply; remote agents for private networks | compiler is the plan (pure, hashed); placement and runs are the apply |
| **Prefect / Dagster hybrid** | cloud control plane + workers in the customer's infra pulling work | same split; orchestration metadata in the cloud, code and data on the customer side |
| **Kubernetes controllers / Argo** | desired state stored, controllers reconcile actual state | node agent reports capabilities and drift; cloud re-evaluates placement when they change (R7) |
| **Backstage** | a catalog of owned, typed entities with relations | Registry: primitives as owned, versioned entities; "Used in" as relations |
| **Zed + ACP** | editor speaks one protocol to many coding agents | the node speaks ACP to many harnesses; we don't write per-harness glue |
| **Shopify** | modular monolith with enforced module boundaries | ship one control plane, keep the twelve boundaries in code |

Anti-patterns we avoid: a compiler behind HTTP (kills live checks and offline use), a shared mutable working tree per machine (X6), trusting exit codes as "done" (X7), a scheduler before pinned placement has real runs (X3), secrets through our cloud.

---

## 9 · Decisions this needs from you

1. **Three deployables with twelve module boundaries, not microservices from day one.** Recommended (matches the team proposal).
2. **Compiler in TypeScript, as a package run in browser, CLI, worker.** Recommended; answers the team's Q2 ("cloud or local?") with "both, same bytes".
3. **Orchestrator engine:** start on Postgres (state machine + durable timers + a job queue), behind an interface, or adopt Temporal now. Recommended: Postgres in v0, revisit when gates and retries get complex.
4. **Layers get versions, and a publish pins them** (team Q1). Recommended; the bundle cache key is `(workflow version, layer versions, target, compiler version)`.
5. **Manifest becomes an entity** in `compiler-model.md` (team Q6). Recommended; the whole pipeline is built on it.

## 10 · Build order

Same as the team proposal, with the service names above:

| Phase | Build | Proves |
|---|---|---|
| 0 | Compiler package + CLI, golden files manifest → hash | the hard, pure part |
| 1 | Identity, Registry, publish → manifest → compile worker → object store; web app on the real API | one flow published end to end |
| 2 | Node agent (Claude Agent SDK adapter), Node link, Fleet (enrol, slots, logins, pinned placement), Orchestrator, Event log | real sessions on linked machines |
| 3 | Attention + Integrations (GitHub PR, Slack notify, Jira trigger) | the inbox and one automation |
| 4 | Layers, overrides, blame UI (line origins recorded from phase 1) | the system of record |
| 5 | ACP adapters, Codex target, platform variants; console session over the FlowBench MCP server | neutrality |
