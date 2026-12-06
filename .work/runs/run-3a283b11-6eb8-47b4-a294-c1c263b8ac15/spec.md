# Spec: Resources (machines and subscriptions)

Source: `plan.md` (decisions D1–D40, risks R1–R11). Target: a throwaway FlowBench clone; one FLOW unit of work, one task per slice.

## Problem

Today all agent work runs in the engine's own container, against one `.env` Claude token. A run can't use another machine, and a run can't tell which account it spends. When a subscription hits its limit, the turn fails as a plain error. The person can't see what is waiting, or why.

v1 adds **Resources**, an install-wide place with three parts:
- **Machines**: enrol a host, see its status, and run a whole run there.
- **Subscriptions**: named accounts per harness, with usage and limit state.
- **Queue**: every waiting step, with the reason it waits.

## User stories

**Machines**
1. As a person, I can connect a machine with a one-time code, so a second host can run my agents.
2. As a person, I see each machine's status (`online` / `busy` / `offline`), last seen, slots `1/2`, CPU/memory/disk free and harness chips (installed · signed in · can't tell).
3. As a person, I'm told when a link is unencrypted, so I know why tokens won't go to that machine.
4. As a person, I can set a machine's grace and lower its slots, and remove it. Removing a machine with pinned runs needs confirmation.
5. As a person, a run started on a remote machine stays there. Its branch is mirrored to the engine host after each committing step, so a dead machine loses at most the step in progress.
6. As a person, a short link drop doesn't kill my turn (grace, default 2 min). A longer drop halts the run with "lost the link to X".

**Queue and placement**
7. As a person, a run that can't start shows why in plain words: "waiting for a slot on X (2/2 busy)", "X offline since 14:02", or "all subscriptions for claude at limit; first resets ~T".
8. As a person, I can tell a Fleet slot limit from the run's own in-run limit.
9. As a person, a run that can never be placed is refused with the reason, for example "X has no secret NAME" or "no login for codex".

**Subscriptions**
10. As a person, I add a subscription (name, harness, kind `plan` or `metered`, optional typed limit). Its token is write-only.
11. As a person, I bind one subscription per harness in the Run dialog. It's logged as `subscription_bound` and shown on the run.
12. As a person, I see spent-by-FlowBench per window (default 5 h and 7 d) and the state: `available` · `near limit` · `at limit — resets ~T` · `can't tell`.
13. As a person, I see what uses a subscription (projects, runs from the last 7 days, workflows) and its switch history.
14. As a project owner, I set an ordered list of allowed subscriptions and an on-limit rule. `Stop and ask` is the default. The other option is `Switch to the next`.
15. As a person, when a switch can't carry the session across accounts, the run says "continued fresh: session could not move accounts". It never does this silently.
16. As an existing user, my `.env` token becomes a subscription named "Default" and in-flight runs carry on after the upgrade.

## Modules touched and interfaces

**New contracts** (versioned per ADR-0055, held by `check:standard contracts`)
- `fleet-api/1`: HTTP, with a service token per client.
  - Gateway client: machines, enrolment codes, subscriptions, project settings, queue.
  - Engine client: `placement(step) → {machine, login} | wait(reason) | refusal(reason)`, slot take/release, usage report (idempotent by effect id), limit report. Fleet pushes "placed".
- `node-link/1`: WebSocket. It covers the handshake (public key, signed challenge, slots, harnesses) and a heartbeat every 10 s. The `{machine, message}` envelope carries `worker/1`.
- `worker/1.8`: adds the per-call login env, a `limited {resetsAt?}` failure and per-call message numbers for replay and dedup.

**`packages/fleet`** (pure logic)
- Placement in the order capability → credentials → capacity → locality.
- Queue: oldest placeable first, with no head-of-line blocking.
- Usage windows, subscription states and limit-pattern matching with the reset capture.
- Enrolment code (hashed, 15 min, single use) and challenge verification.

**`packages/fleet-server`** (HTTP + node-link WebSocket, SQLite via better-sqlite3, pinned `ws`)
- It is the only writer of machines, enrolment, capabilities, liveness, slots, the queue, subscriptions, logins and usage.
- The node link is a separate module inside the process.
- It relays `worker/1` by machine and keeps no message state.
- It serves the `fleet` topic to the Gateway.

**`packages/node-agent`** (`flowbench-node enrol <fleet-url> <code>`)
- It wraps the `engine-node` workers and the `agent-acp` runner via `serveWorkers`.
- It holds an Ed25519 key (0600) and pins Fleet's fingerprint.
- It reports readiness and resources, and keeps run checkouts built from bundles.
- It puts the login in the turn's env only.
- It buffers, numbers and replays reports across a link drop, and aborts turns past the grace.

**Engine**
- Production no longer runs workers in process. The in-process workers stay for unit tests.
- It asks Fleet for placement, reports usage and limits, and dedups replayed reports.
- It sends the run's start commit as a bundle and fetches the run's branch as an incremental bundle into the mirror after each committing step.
- It adds the `subscription_bound` and `subscription_switched {harness, from, to, reason, setting}` events.
- It re-attaches to open calls through Fleet by call id after a restart (leases, ADR-0021).
- The ADR-0051 resume takes an optional other subscription.
- It keeps only git in its image.

**Gateway**
- It adds routes to Fleet and a project Subscriptions setting.
- It adds a `fleet` topic on the browser stream (ADR-0050).

**Web**
- Resources is a sidebar row under the Inbox, on every page.
  - Machines (list and detail), Subscriptions (list and detail), and Queue.
  - The Subscriptions screen carries the account-terms note (R4).
- Settings › Runs becomes the local machine's detail.
- The project settings get a Subscriptions tab.
- The Run dialog gets a per-harness subscription picker.
- The run page shows the machine, the subscription and the wait reason.

**Packaging**
- A `fleet` image and a `node` image. The node image carries everything the engine image and env carry for agents today (see D30).
- Compose runs the local node on a volume shared with the engine, with a marker file for the shortcut that skips bundles.
- `npm run dev` (`packages/stack`) starts Fleet and one local node and auto-enrols it on loopback.
- `setup.db` harnesses seed the local node's settings.

**Docs**
- New ADRs from 0057 (the ten listed in D40, amending 0024, 0032 and 0046).
- Assumptions rows and failure-mode notes shipped per slice.
- A final `docs/services.md` pass, and `docs/stack.md` lists `ws`.

## Delivery slices

Each slice is a FLOW task, test-first, with `npm run gate` green. Each ships its own ADRs, assumptions rows and failure-mode notes.

1. Contracts.
2. Fleet skeleton, enrolment, identity, heartbeat, and Machines (read-only).
3. Local node agent through Fleet; in-process workers off; node image, compose, dev auto-enrol, upgrade. This is the riskiest slice (R8), so it includes an inventory check against today's engine image and env.
4. Remote run: bundles, per-step mirror, grace/reconnect, remove machine.
5. Slots, queue and placement reasons.
6. Subscriptions: model, token, Run dialog binding, usage, screens.
7. Limits, the on-limit rule, switch / continue-fresh / wait-for-reset.
8. Docs map pass and a cross-check that every decision has an ADR and assumption row.

## Testing decisions

**Unit tests, through pure public functions in `packages/fleet`**
- Placement: each step of the order, and every refusal and wait reason.
- Queue ordering.
- Usage windows and subscription states, including `near limit` at 90 %.
- Limit-pattern matching with the reset time, and the hourly re-probe when there's none.
- Enrolment code: single use, expiry, stored hashed.
- Challenge signing.

**Contract tests**
- `fleet-api/1`, `node-link/1` and `worker/1.8`, each with both readers (ADR-0055).

**One-host integration, through the Fleet HTTP and node-link seams**
- Setup: fleet-server, two node-agent processes (a "local" one on the shared folder and a "remote" one with its own data dir), and the testkit fake ACP agent.
- Cases:
  - enrol;
  - heartbeat stops → offline;
  - a remote run with the branch fetched per step;
  - socket kill and restore within and past the grace;
  - remove a machine with a pinned run;
  - an engine restart re-attaching through Fleet;
  - a secret-needing run refused on the remote.

**Subscription tests, on the same rig**
- The fake agent reads its token env. `limited-*` tokens fail with Claude's real limit text.
- Cases:
  - two subscriptions;
  - Stop and ask vs Switch;
  - continue vs "continued fresh";
  - everything at limit → queue → resume at the reset;
  - the TLS guard refusing a token on a plain non-loopback link.

**Web tests**
- Resources screens on a fake Fleet stream, in both SharedWorker and per-tab fallback modes.
- Light and dark screenshots.

**Manual smoke, not in the gate:** the real Claude token on the second node, to confirm the limit pattern and cross-account session resume (R1, R2).

## Out of scope (v2 or later)

- Secrets, repositories and MCP/tool servers per machine. Remote machines hold no tool-server secrets, so such runs go only to the local machine.
- Placement labels, per-person access lists (anyone signed in may change Resources) and per-step placement across machines.
- Moving a run between machines. A removed machine's runs can only be restarted elsewhere.
- Reading private usage endpoints. Use outside FlowBench is a known blind spot.
- Issuing certificates, mTLS or a CA, and Fleet failover.
- Checkout cleanup and disk-pressure placement.
- Real NAT, latency, clock-skew or cross-OS coverage, and concurrent engines competing for runs.

## Open risks carried

- R1: cross-account session continuation is unproven. The fallback is continue-fresh.
- R2: limit detection rests on Claude's error text. If it drifts, the state is `can't tell` and Switch never fires.
- R3: usage is blind to use outside FlowBench.
- R4: account-terms questions about sharing or rotating subscriptions. This is stated on the screen.
- R5: Fleet is a single relay. An outage longer than the grace halts all turns.
- R6 and R7: plain-http installs can't send tokens off loopback, and remote machines can't use tool secrets.
- R8: moving agent tooling to the node image.
- R9: checkout disk on remote machines. This needs an assumptions row.
- R10 and R11: test realism and concurrent engines.
