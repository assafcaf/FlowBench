# ADR-0061: How much a machine runs at once is the platform's, and the person sets it

- **Status:** Accepted
- **Date:** 2026-12-07
- **Decided by:** the tech lead on assaf's delegation of 2026-12-06 (QA P17-6, 2026-12-07). Built by the "install" stress-test thread.
- **Builds on:**
  - ADR-0046: the machine's setup (`setup.db`, Settings › Runs).
  - ADR-0055 item 5: the deployment shape is versioned (A9).
  - assaf's principle of 2026-12-02: the engine runs exactly what the workflow defines.
- **Leaves room for:** ADR-0060: live run controls (a run's cap, a step's cap, paused, held, priority), read by this scheduler.

## Context

In QA's run-2eedf497, a nested workflow fanned out 5 copies, each a Claude agent that ran `npm ci`, a build and the tests. On assaf's PC the five ran at once. The load reached 27, and the whole Docker stack froze: the Gateway's `/readyz` timed out, and the web app stopped answering.

A workflow's fan-out is its intent. The engine ran it exactly, and that was right. What was missing was the machine's own limit. Nothing said how much this machine can do at once, and nothing kept the control plane alive when the steps took everything.

## Decision

1. **Steps at once on this machine.** The machine's setup holds a number of agent and script steps that may run at once (`setup.db` meta `setting:slots`, `PUT /v1/setup/capacity`; Gateway `PUT /v1/engine/setup/capacity`).
   - Unset, it is worked out from what the engine sees: half its cores, and no more steps than its memory holds at 2 GB each, at least 1. Inside a container, these are the container's limits.
   - Settings › Runs shows it as "Steps at once", with where it comes from and the load now ("4 of 4 busy · 1 waiting · 9.0 GB free"). The person can set it or go back to the worked-out number.
   - Every run on the engine shares the slots. A turn or a script asks for a slot before it starts. With none free, it waits, and the engine records `EffectWaiting` with the reason: "Waiting for a slot on this machine (5 of 5 busy)". The run page shows the reason on the step's lane.
   - Waiting steps start in the order they first asked. Nothing is dropped or reordered. The fan-out stays an upper bound.
   - A change in Settings takes effect at once: waiting steps look again.
2. **Memory guard.** Before a step starts, the engine checks the memory available (its container's limit counted) against a floor: 1024 MB, `FLOWBENCH_ENGINE_MEMORY_FLOOR_MB` to change it. Below it, the step waits with that reason, and the engine looks again every 5 seconds. A running step is never stopped for memory pressure.
3. **The control plane stays alive.**
   - In compose, the engine container gets `cpus` and `mem_limit`. `npm run docker:up`, `docker:dev` and `update` work them out from what docker has: all cores but one, and the memory less 15% (at least 1.5 GB). `FLOWBENCH_ENGINE_CPUS` and `FLOWBENCH_ENGINE_MEMORY` in `.env` choose them; 0, or a plain `docker compose up`, sets no limit.
   - The Gateway (with the Registry and Library), the web app and the Assistant get `cpu_shares: 2048` (twice the engine's) and a small `mem_reservation`, and `oom_score_adj: -500`. The engine container has `oom_score_adj: -200`.
   - Every agent and script process the engine starts raises its own `oom_score_adj` to 800 right after it starts (Linux; raising needs no privilege). Under OOM the kernel kills a step's process first, never the engine server. The crash-mid-turn halt (ADR-0051) reports it, and the person resumes.
4. **Contracts and deployment.** `EffectWaiting` (engine), and `Capacity`, `CapacityWrite` and the capacity route (engine-api, gateway) are minor versions, through change files (`changes/*/1/machine-capacity.md`, `effect-waiting.md`). The compose change bumps `DEPLOYMENT_VERSION` to 6 (A9).

### Where per-run controls plug in

ADR-0060 (accepted 2026-12-07) adds live run controls: a run's own "at most N at once", a step's cap, pausing new starts, holding a copy, and priority between runs. The resume thread builds them. They reach the scheduler in one place, agreed with that thread:

- The engine asks for room with a `StepAsk {ticket, run, step, controls}`. `controls` is a `StepControls {cap?, stepCap?, copyCaps?, paused?, held?, priority?}`, which `Run.controlsOf(effect)` reads from the run's fold, sending only what is set. `step` is the step's key, `<workflow>.<step>` (Amendment 1).
- The machine's room decides, and nothing else does. A held copy waits ("Waiting: this copy is held"), then a paused run ("Waiting: the run is paused"), then a run at its cap, then a step at its cap. Then each capped copies step above it, counting open copies (Amendment 1). Any of these holds nobody else back. Then free slots: the effective number is min(fan-out, cap, step cap, copies caps, free slots).
- Waiting asks go by priority (higher first), then by first ask. With no controls, every run is uncapped and of one priority, which is the first-come order above.
- After a control changes, the engine pumps the run and calls `Admission.changed()`, so waiting asks of other runs look again.

## Consequences

- A wide fan-out on a small machine takes longer, visibly, instead of freezing the machine.
- The worked-out number is a guess. On a machine where steps are light, the person can raise it in Settings.
- A grandchild that a step forks before the score is written keeps the step's starting score. The window is a few milliseconds, and the engine container's own limit still bounds it.
- `availableMemory()` counts the page cache as used on some kernels, so the floor can hold a step a little early. Lowering the floor is the person's choice.

## Amendment 1 (2026-12-08): a cap on copies counts copies (Proposed)

FLOW-64 wires the run controls into the room. A cap on a copies step (ADR-0060 item 2.1) is bounded by the step's `copies.max`, so its N is a number of copies, and the QA grill run's owner pick (2026-12-07) was "at most 2 slices at once". Counting turns would let every copy start and interleave, each with its own worktree and build: the load that froze the machine.

- **`StepControls.copyCaps`.** One entry per capped copies step above the ask: `{key, name, at, copy, open}`. `copy` is the copy the ask lies in (its scope id); `open` is the copies of that step the run's fold shows open. `StepAsk.step` is the step's key (`<workflow>.<step>`), the key a step cap names.
- **An open copy.** A copy is open from its first started turn or script until its scope ends. A halt that leaves it with nothing at work closes it: it holds no worker, so its next start after Retry waits like any new copy's, with its reason.
- **The room counts.** It admits an ask only if, for every entry, its copy is among the open copies or the copies of the run's asks holding a slot under that key, or that union has fewer than `at` copies. Else the ask waits: "Waiting: Slice runs at most 2 copies at once". `busy` changes as each ask is taken, so one pass of asks made before the fold hears of `EffectStarted` cannot let N+1 copies in.
- **Every cap binds.** The order of the checks is: held, paused, the run's cap, the step's cap, then each copies cap. An open copy skips only its own copies cap; an item cap inside capped copies, and capped copies inside capped copies, all bind at once. Nothing is summed or shadowed.
- Rejected: counting turns inside capped copies (the nearest cap only). It bounds workers, not copies, and lets every copy start.

## Alternatives considered

- **Cap the fan-out in the workflow.** Refused: the fan-out is the workflow's intent, and the same workflow runs on machines of every size. How much a machine does is the platform's.
- **Kill or pause running steps under pressure.** Refused: a step stopped mid-turn loses its work and repeats it. A step that has started runs to its end; only new starts wait.
- **Fixed compose limits.** Refused: one number cannot suit a laptop and a server. The limits are worked out from what docker has, and the person can set them.
- **A queue per run.** Refused: the machine is shared. One room for every run on the engine is the only place that sees the whole load, so the run controls of ADR-0060 plug into it.

## Tests

- `engine/test/admission.test.ts`: a fan-out wider than the slots waits in order and completes; a memory wait; a closed run gives up its ticket.
- `engine-server/test/room.test.ts`: derived slots, FIFO order, the memory floor and its poll, a settings change, a run's cap, a step's cap, a held copy, a paused run and priority; the copies count, open ∪ given a slot, nested caps (Amendment 1).
- `engine/test/admission.test.ts` (Amendment 1): a cap of 2 on 5 copies, one pass of first asks, a copy between turns, raising the cap, a halted copy, an item cap inside capped copies, pause and resume, hold and Undo, priority between runs.
- `engine-server/test/http.test.ts`: the capacity route and the setup view.
- `engine-node/test/failures.test.ts`: a real child's `oom_score_adj` is 800 on Linux.
- `run-view/test/fold.test.ts`: the lane says why a step waits, and clears when it starts.
- `stack/test/docker-images.test.ts`: the engine's limits from `docker info`, and a person's own left alone.
