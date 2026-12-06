# Plan: Resources (machines and subscriptions)

- **Brief:** `topic.md` (assaf, 2026-12-06). Grilled in 12 questions; every branch is resolved.
- **Target:** a throwaway FlowBench clone. Jira: one FLOW unit of work, with one task per slice.
- **Prior design:** the 2026-11-08 architecture proposal (outside this repo). We reuse its **concepts** (Fleet, node agent, node link, placement that explains itself, a single writer per table), not its stack (no Go node, no cloud Postgres, no mTLS PKI).

## Domain terms

| Term | Meaning |
|---|---|
| **Resources** | An install-wide sidebar place (under the Inbox, on every page) with **Machines**, **Subscriptions** and the **Queue**. |
| **Machine** | A host that runs a **node agent**. It has an Ed25519 identity; its id is the hash of its public key. The local machine is one more machine. |
| **Node agent** | The process on a machine. It dials Fleet, serves `worker/1` effects (git, scripts, ACP turns), reports readiness and resources, and keeps run checkouts. It never stores subscription tokens. |
| **Fleet** | A new service, the only writer of machines, enrolment, capabilities, liveness, slots, the queue, subscriptions, logins and usage. |
| **Node link** | The node ↔ Fleet WebSocket and its contract `node-link/1` (handshake, heartbeat, the envelope `{machine, message}` that carries `worker/1`). It's a separate module inside Fleet's process, so it can move out later. |
| **Enrolment** | Linking a machine once, with a one-time code (single use, 15 min, stored hashed) plus the node's public key. "Remove machine" revokes the key. |
| **Status** | `online` · `busy` (online, 0 free slots) · `offline` (no heartbeat for 30 s), plus *last seen*. |
| **Slot** | Capacity for **one running agent turn or script** on a machine. Git moves take none, and halted or waiting runs hold none. 2 per machine by default. |
| **In-run limit** | The engine's existing `WaitingForSlot` / max parallel copies. It applies within one run, is separate from slots, and is shown as a distinct reason. |
| **Placement** | `placement(step) → machine + login | wait(reason) | refusal(reason)`, checked in the order **capability → credentials → capacity → locality**. |
| **Pinned machine** | v1 policy: every step of a run goes to the machine its first step was placed on. The API stays per step. |
| **Subscription** | One account that agents spend: name, **harness**, **kind** (`plan` with an optional typed limit, or `metered`/pay-as-you-go). |
| **Login** | The credential a subscription reaches a turn with. Fleet keeps it write-only. It's put into the agent's env at spawn under the variable the harness config names (Claude: `CLAUDE_CODE_OAUTH_TOKEN` / `ANTHROPIC_API_KEY`). |
| **Machine login** | A machine's own file sign-in (e.g. `codex login`), read-only from readiness. Its usage is unknown. |
| **Usage** | "Spent by FlowBench": per-turn tokens `{input, output, cacheRead, cacheWrite}` summed per subscription over windows (default rolling 5 h and 7 d). |
| **Limit pattern** | A per-harness configured regex over a failed turn's error/stderr, with an optional reset-time capture. Claude's ships by default. |
| **Subscription states** | `available` · `near limit` (≥ 90 % of a typed limit) · `at limit — resets ~T` · `can't tell`. |
| **On-limit rule** | A project setting: an ordered list of allowed subscriptions + `Stop and ask` (default) or `Switch to the next in the list`. |
| **Grace** | A per-machine setting (default 2 min). Turns keep running through a link drop, and reports are buffered and replayed. |
| **Mirror** | The run's own branch fetched back to the engine host after each committing step. Never the person's branch. |

## Decisions

### Scope (Q1)
- **D1. v1 has three parts:**
  - (A) subscriptions in full;
  - (B) minimal remote machines: enrol, carry `worker/1` over a node link, status and resources, ACP steps on the remote;
  - run slots + a queue with the reason a run waits.
- **D2. Deferred to v2:** secrets per machine, repositories per machine, MCP/tool servers per machine, placement labels, per-person access lists, per-step placement across machines, moving a run between machines.

### Placement (Q2, Q8, Q12)
- **D3. A whole run lives on one machine (v1 policy).** The API stays step-shaped, so per-step placement can come later without a contract change.
- **D4. The repository travels as a `git bundle`** of the run's start commit. The node makes the run's checkout with the ADR-0049 layout. The remote never touches the person's repository (ADR-0048).
- **D5. Check order and outcomes:**
  - **Capability** (a machine has the harness; it holds each secret the bound tool servers need) → **refuse**.
  - **Credentials:**
    - no login, or a token would cross an unencrypted non-loopback link → **refuse**;
    - subscription at limit → **wait** with the reset time, or switch (D18).
  - **Capacity** (a free slot) → **wait**: "waiting for a slot on X (2/2 busy)".
  - **Locality:**
    - after the first step, only the pinned machine; if it's offline → **wait**: "X offline since 14:02";
    - for the first step, prefer the local machine, then the most free slots.
- **D6. The queue lives in Fleet**: an entry is `{run, step, harness, subscription?, machine?, since, reason}`. The oldest *placeable* entry goes first (no head-of-line blocking). Fleet pushes "placed" to the engine.
- **D7. The node sets its slots (default 2)**, sends them in the handshake, and an admin may lower them. Busy = online with 0 free.
- **D8. Remote machines in v1 hold no tool-server secrets.** A run whose bound servers need a secret is placed only where the secret exists (the local machine). Elsewhere the refusal is "<machine> has no secret <NAME>".

### Services and contracts (Q3, Q11)
- **D9. Fleet is its own service:**
  - `packages/fleet` (pure logic) + `packages/fleet-server` (HTTP + node-link WebSocket, SQLite via better-sqlite3);
  - its own container;
  - contract `fleet-api/1`.
- **D10. Fleet answers two clients, each with its own service token:**
  - the **Gateway**: Resources, enrolment, project settings;
  - the **engine**: placement, slot take/release, usage reports, limit reports.

  A new ADR widens ADR-0024 for Fleet only. The engine still answers only the Gateway.
- **D11. Nodes dial out to Fleet.**
  - Fleet relays `worker/1` between the engine (one channel) and nodes, addressed by machine, keeping no message state.
  - Fleet is the only writer of liveness and capabilities.
  - The node link is its own module and contract (`node-link/1`) inside Fleet's process.
- **D12. Engine-side changes:**
  - the engine no longer runs workers in process in production; the in-process workers stay for unit tests;
  - `packages/node-agent` wraps `engine-node` workers + the `agent-acp` runner via `serveWorkers`.
- **D13. `worker/1.8` adds three things:**
  - the per-call login env, sent by Fleet at perform;
  - a `limited {resetsAt?}` failure;
  - per-call message numbers for replay and dedup.

  Contracts are versioned per ADR-0055 and held by `check:standard contracts`.

### Identity and transport (Q4)
- **D14. Identity is an Ed25519 keypair** (`node:crypto`), made on the node's first start and kept 0600.
  - Enrolment: `flowbench-node enrol <fleet-url> <code>`. The code is one-time, expires in 15 min, and is stored hashed. Fleet's key fingerprint comes with the command and is pinned by the node.
  - Every connection: Fleet challenges, the node signs. No stored bearer token, no mTLS/CA.
- **D15. Transport and liveness:**
  - a WebSocket via a pinned `ws` (no install script, listed in `docs/stack.md`);
  - TLS when Fleet is served over `wss://`. FlowBench issues no certificates;
  - heartbeat every 10 s with free slots, CPU, memory and disk; offline after 30 s.
- **D16. Encryption in transit depends on deployment** (an assumptions row). The Resources screen says so when a link isn't encrypted. Tokens never cross an unencrypted non-loopback link (D5).

### Subscriptions, usage, limits (Q5, Q6, Q7)
- **D17. Subscriptions and logins:**
  - **Logins:** the token is write-only in Fleet's store, as Settings › Runs secrets are today. The node puts it in that turn's env only: never on disk, in logs or in a prompt. A subscription goes only to the harness it names, so a Claude token never goes to Pi (ADR-0043).
  - **Machine logins** show read-only, with usage unknown.
  - **Upgrade:** the `.env` `CLAUDE_CODE_OAUTH_TOKEN` seeds a subscription named "Default".
- **D18. Run binding and the on-limit rule:**
  - **Binding:** a run binds **one subscription per harness it uses**, in the Run dialog. The default is the project's first available one. It's logged as `subscription_bound` and shown on the run. A harness with no subscription and no machine login → refused, with the reason.
  - **Project rule:** an ordered list + `Stop and ask` (default) | `Switch to the next`. A switch carries out the person's declared rule and is logged as such: `subscription_switched {harness, from, to, reason, setting}`.
  - **Stop and ask:** the run halts with "X is at its limit (resets ~T)". The ADR-0051 resume takes an optional other subscription.
  - **Switch:** the same turn's session continues on the next available subscription (ADR-0051 resume, triggered by the setting). If the harness can't continue that session under the other account, the turn **starts fresh**. The run page and the log say "continued fresh: session could not move accounts", never silently.
  - **None available:** the run waits in the queue: "all subscriptions for claude at limit; first resets ~T". It resumes by itself at the reset, or the person picks one.
  - **Typed limits** are checked only at placement of the next step and never cut a running turn.
  - **Switching is per run.** New runs skip a subscription at its limit.
- **D19. Usage is only "spent by FlowBench".**
  - The engine reports each turn's tokens with the subscription id to Fleet, idempotent by effect id.
  - Windows can be set per subscription; the defaults are 5 h and 7 d.
  - No private usage endpoint is read.
  - The blind spot (use outside FlowBench) is an assumptions row.
- **D20. A limit is known only two ways:**
  - **(a) A recognised refusal:** the harness's limit pattern, with the reset time. Without a reset time, a re-probe at most hourly.
  - **(b) A typed limit reached by counted usage.**

### Failures (Q9)
- **D21. Link loss:**
  - The grace is a per-machine setting, default 2 min. Turns keep running; reports are buffered (capped), numbered per call, and replayed on reconnect. The engine dedups.
  - Past the grace, the node aborts its turns. The run halts with "lost the link to <machine>", and resume waits for the machine.
- **D22. No run moves machines in v1.** After each committing step, the engine fetches the run's branch as an incremental bundle into the engine-host mirror, so a dead machine loses at most the step in progress.
- **D23. Removing a machine with pinned runs needs confirmation.** Those runs halt with "machine removed", keep the mirrored branch, and can be **restarted** (not resumed) elsewhere.
- **D24. Engine restarts:** leases move the run (ADR-0021). The new owner re-attaches to open calls through Fleet by call id. A call the node no longer has fails as in D21.

### UI (Q10)
- **D25. Resources is install-wide**, a sidebar row under the Inbox on every page. Project settings gets only a **Subscriptions** tab (the ordered list + the on-limit rule).
- **D26. Machines:**
  - **The list** shows status dot + last seen, slots `1/2`, CPU/memory/disk free, harness chips (installed · signed in · can't tell), "Connect a machine", and the TLS notice.
  - **The detail** shows handshake facts, grace and slots settings, pinned runs, queue entries for it, and Remove.
  - **Settings › Runs (ADR-0046) becomes the local machine's detail.** Its readiness moves to the node agent, and its secrets stay there for the local machine only.
- **D27. Subscriptions:**
  - **The list** shows name, harness, kind, state + reset time, spent per window vs the typed limit, and "Add subscription" (token write-only).
  - **The detail** shows usage per window and **used by**:
    - projects that list it;
    - runs bound now or in the last 7 days, linked;
    - workflows, derived from those runs.

    Plus the switch history.
- **D28. The Queue section** lists every waiting step with its reason in plain words, and says **which limit** holds it: a Fleet machine slot vs the run's own in-run limit.
- **D29. Permissions and live updates:**
  - Anyone signed in may change Resources (as AC16). Access lists are v2, an assumptions row.
  - Live updates use a `fleet` topic on the one browser stream (ADR-0050). They must also work, and are tested, in the per-tab fallback when the SharedWorker fails.

### Packaging and upgrade (Q11)
- **D30. Docker:**
  - a small `fleet` image;
  - a `node` image runs the local machine as a compose service. It carries **everything the engine image and env carry for agents today**:
    - the ACP agents (`docker/agents/package-lock.json`);
    - uv/uvx;
    - the `FLOWBENCH_ENGINE_SERVERS` overrides;
    - the `tools.env` secrets;
    - the `/tools` mount;
    - login volumes (`~/.codex`, `~/.pi`);
    - the readiness checks;
  - the engine image keeps only git (bundles, mirror).

  A remote machine runs the same image or `npx flowbench-node`.
- **D31. Dev:** `npm run dev` (`packages/stack`) starts Fleet + one local node and auto-enrols it on loopback.
- **D32. Upgrade:**
  - `setup.db` harnesses seed the local node's settings;
  - the `.env` token becomes "Default";
  - in-flight runs re-attach to the local node, which sees the same checkouts through the shared volume.
- **D33. The local node shares the run-workspace volume with the engine.** A marker file (not config) detects the shared folder, so local runs skip bundles. It's one code path with a shortcut.

### Testing (Q12)
- **D34. Unit tests:**
  - placement order and every refusal/wait reason;
  - the queue (oldest placeable first);
  - usage windows; limit states; limit-pattern matching with the reset time;
  - enrolment code; challenge signing;
  - contract tests for `fleet-api/1`, `node-link/1`, `worker/1.8` with both readers (ADR-0055).
- **D35. One-host integration:** Fleet-server + **two node-agent processes** (one "local" on the shared folder, one "remote" with its own data dir and bundles) + the testkit **fake ACP agent**. It covers:
  - enrol; heartbeat → offline;
  - a remote run with the branch fetched per step;
  - kill/restore of the remote's socket within and past the grace;
  - removing a machine with a pinned run;
  - an engine restart re-attaching through Fleet;
  - a secret-needing run refused on the remote.
- **D36. Subscription tests:** the fake agent reads its token env, and `limited-*` tokens fail with Claude's real limit text. They cover:
  - two subscriptions;
  - Stop and ask vs Switch;
  - continue-session vs "continued fresh";
  - everything at limit → queue → resume at the reset;
  - the TLS guard refusing a token on a plain non-loopback link.
- **D37. Web tests:** Resources screens on a fake Fleet stream in both the SharedWorker and per-tab modes, with light/dark screenshots.
- **D38. A manual smoke, not in the gate:** the real Claude token on the second node, to confirm the limit pattern and session resume.

### Delivery
- **D39. Slices** (each a FLOW task under one unit of work, test-first, `npm run gate` green; **each ships its own ADRs, assumptions rows and failure-mode notes** with its code):
  1. Contracts: `fleet-api/1`, `node-link/1`, `worker/1.8`.
  2. Fleet skeleton + enrolment + identity + heartbeat; Resources › Machines (read-only).
  3. The local node agent serving today's workers through Fleet; in-process workers off; node image, compose, dev auto-enrol, upgrade.
  4. Remote run: bundles out, per-step mirror fetch, grace/reconnect, remove machine.
  5. Slots + queue + placement reasons (run page and Resources › Queue).
  6. Subscriptions: model, write-only token, Run dialog binding, usage reports, Subscriptions screens.
  7. Limits + the project on-limit rule + switch / continue-fresh / wait-for-reset.
  8. The final `docs/services.md` map pass and a cross-check that every decision has its ADR and assumption row.
- **D40. Expected new ADRs** (from ADR-0057):
  - Fleet as a service with two clients (amends 0024);
  - node link + identity (keypair, one-time code, signed challenge, `ws`);
  - whole-run placement with a step-shaped API and the refusal order;
  - repository by bundle + per-step mirror;
  - slots and the Fleet-held queue;
  - subscriptions and logins (write-only, env at spawn, the TLS guard);
  - usage and limit detection;
  - the on-limit rule, switching and continue-fresh;
  - link grace and failure handling;
  - agent tooling moves to the node image (amends 0032, 0046).

## Residual risks
1. **Cross-account session continuation is unproven.** There's only one real Claude account. Whether Claude Code can resume a session started under another OAuth token is untested. D18's continue-fresh fallback covers it, but if continuing always fails, Switch always loses the turn's work.
2. **Limit detection rests on an error text.** If Anthropic changes Claude Code's limit message, the pattern stops matching. The subscription then stays `can't tell` and Switch never fires, failing as plain turn errors. The pattern is config, but the drift is silent until someone notices.
3. **Usage is blind to use outside FlowBench.** The same Max account used in a terminal or by another tool makes "spent by FlowBench" understate. The refusal is the only true signal.
4. **Account terms.** Sharing one Claude Max subscription token across machines, and rotating several accounts automatically, may conflict with the subscription's terms (the ADR-0043 note on Pi applies in spirit). It's the person's call, and it should be said on the Subscriptions screen.
5. **Fleet is a single relay.** All worker traffic goes through Fleet. A Fleet outage longer than the grace halts every running turn on every machine. Fleet's own failover isn't in v1.
6. **Unencrypted by default.** A dev install is plain http, so remote nodes off loopback can't receive tokens (refused by design) until TLS is set up. A remote machine in a real deployment needs a TLS-fronted Fleet, and FlowBench doesn't provide the certificates.
7. **Remote machines are limited in v1.** No tool-server secrets there (D8), so plugin workflows that need tokens run only locally. The value of remote machines is narrower than the brief suggests until v2.
8. **Moving the agent tooling out of the engine image is the riskiest slice (3).** Anything the engine image or env carried implicitly could be missed, and plugins that work today would break on the local node. Mitigation: an inventory check in slice 3, and the existing plugin and docker harness tests run against the node image.
9. **Checkout disk on remote machines.** Checkouts stay until the run ends. No cleanup policy or disk-pressure placement is defined beyond showing free disk. That's a v2 candidate, worth an assumptions row.
10. **Test realism.** The "remote" node shares the host's OS, network and tools, so real NAT, latency, clock skew (reset times) and OS differences aren't covered by the gate.
11. **Multiple engine processes** re-attaching through Fleet (D24) are only tested by an engine restart, not by two concurrent engines competing for runs.
