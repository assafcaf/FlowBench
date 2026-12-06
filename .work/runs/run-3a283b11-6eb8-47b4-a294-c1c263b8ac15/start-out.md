# Feature brief: Resources (machines and subscriptions)

Requested by assaf, 2026-12-06 23:43 (Jerusalem). Target repo: FlowBench itself (a throwaway clone, never pushed upstream).
This brief is the input to the matt-peacock workflow (grill → spec → TDD). Whoever answers the grill uses it; a question it does not settle goes to the thread "Stress test grill-spec-TDD on a multi-subscription feature".

## What the person wants
1. A **Resources** section in the app's left panel. It holds **Machines** and **Subscriptions**.
2. **Machines.** Every agent step runs on a machine: the local machine (today's engine host) or a remote one.
   - A way to **connect a remote machine** (enrol it once, it stays linked) and run the harness there over **ACP**, the same way the engine runs it locally.
   - The app **tracks each machine's status** (online / offline / busy, last seen) and **available resources** (free run slots, CPU, memory, disk, which harnesses are installed and signed in).
3. **Subscriptions.** More than one subscription (e.g. two Claude Max accounts).
   - The view shows each subscription's **usage** (and limit when known), and **which projects, workflows and runs use it**.
   - **Every run uses a subscription**, chosen when it starts and shown on the run.
   - A **project setting: switch subscription automatically when one reaches its limit**.
4. Anything else the Resources panel should manage to widen the app (assaf invited additions). Candidates, the grill should decide which belong in v1:
   - Secrets/credentials as references (where each lives, which machine can read it).
   - Repositories checked out per machine.
   - Plugin/tool servers (MCP) available per machine.
   - Run slots and a queue: what waits for which machine or subscription, and why.
   - Placement rules: a step or project pinned to machine labels (gpu, windows…).

## Constraints the app already lives by (from project rules)
- Platform behaviour depends only on the platform; generic for any workflow.
- The engine executes exactly what the workflow defines; no tokens injected into agent prompts.
- Platform plumbing never silently overrides the user's declared intent; the compiler says when it would.
- Services own their data (no browser storage); contracts versioned per ADR-0055; every assumption in docs/assumptions.md; new ADR for each design decision; engineering standard in docs/engineering-standard.md.
- Only Claude credentials exist on the test PC (no OpenAI or Anthropic API key).
- Prior design to reuse: docs/… and flowbench/arch/01-services.md (Fleet service, node agent with the ACP adapter, node link contract, placement with a refusal reason).

## Done when (for this stress run)
- A spec (PRD) with user stories and testing decisions exists.
- Vertical slices built test-first, with `npm run gate` green in the clone.
- A remote machine can be simulated in tests (a second node agent process on the same host is fine).

Jira project: FLOW