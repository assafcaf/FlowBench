# Grill: Resources, question 12 (the last open branch)

## Settled so far
- **Q1–Q10:** see the earlier files.
- **Q11:**
  - Packages `fleet`, `fleet-server`, `node-agent` + new contract versions.
  - A Fleet container. A node image as the local machine, carrying **everything** agents use today: the ACP agents, uv/uvx, `FLOWBENCH_ENGINE_SERVERS` overrides, `tools.env` secrets, the `/tools` mount, and readiness. The engine keeps git only.
  - Dev auto-enrols a local node. The upgrade path as described. A shared-folder shortcut by marker file.

## A consequence to confirm first (follows from Q1 + Q11)
Tool-server secrets stay on the **local** node, and per-machine secrets are v2. So a remote node holds **no** tool-server secrets. I propose the following:
- A run whose bound servers need a secret is placed only on a machine that has it. In v1, that's the local one.
- Otherwise placement **refuses on capability**: "<machine> has no secret JIRA_TOKEN".
- Remote machines in v1 run workflows with no secret-bearing tool servers.

## Question 12: how is it tested, and in what slices?
**My recommendation, testing:**
- **Unit (vitest):**
  - `fleet` pure logic: placement order and each refusal/wait reason; the queue, oldest placeable first; usage windows; limit states; limit-pattern matching with the reset time.
  - Enrolment code and challenge signing.
  - `worker/1.8` and `node-link/1` contract tests, both readers (ADR-0055), plus `check:standard contracts`.
- **Integration, on one host:**
  - Fleet-server + **two node-agent processes**. One is "local" (shared folder); the other is "remote" (own data dir, bundles), with a **fake ACP agent** from testkit.
  - Covered:
    - enrol;
    - heartbeat → offline after a missed window;
    - a run on the remote node with the branch fetched back per step;
    - kill/restore the remote's socket inside and past the grace (Q9);
    - remove a machine with a pinned run;
    - an engine restart re-attaching through Fleet.
- **Subscriptions** with the fake agent. It reads its token env, and a token named `limited-*` fails with Claude's real limit text. Covered:
  - two subscriptions;
  - Stop-and-ask vs Switch;
  - continue-session vs "continued fresh";
  - all at limit → queue with the reset → resumes;
  - the TLS guard refusing a token on a non-loopback plain link.
- **Web:**
  - the Resources screens with the fake Fleet stream, in **both** the SharedWorker mode and the per-tab fallback;
  - screenshots light/dark, as the repo does.
- **One real smoke, manual, not in the gate:** the real Claude token on the second node, to confirm that the limit pattern and session resume across accounts hold. With one real account, cross-account resume stays **unproven**, a residual risk.

**My recommendation, slices (each a FLOW ticket, built test-first, gate green):**
1. Contracts: `fleet-api/1`, `node-link/1`, `worker/1.8`.
2. Fleet service skeleton + enrolment + identity + heartbeat; Resources › Machines (read-only).
3. Node agent: local node serving today's workers through Fleet. The engine stops using in-process workers; the node image + compose + dev auto-enrol + upgrade.
4. Remote run: bundles out, per-step fetch back, the grace and reconnect, remove.
5. Slots + queue + placement reasons on the run page and in Resources › Queue.
6. Subscriptions: model, write-only token, the Run dialog binding, usage reports, the Subscriptions screens.
7. Limits + the project on-limit rule + switch / continue-fresh / wait-for-reset.
8. ADRs, assumptions rows, failure-modes/fleet.md, docs/services.md map update.

Do you confirm the secrets consequence, and the test plan and slice order?
