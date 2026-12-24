# ADR-0069: Steps and loops may carry a token budget, and a version may be run as a set of trials

- **Status:** Accepted
- **Date:** 2026-12-24
- **Decided by:** the coordinator on assaf's delegation of 2026-12-02. An independent reviewer agent briefed as tech lead asked for changes (the token definition, turn-end checks, the counters, trials as one start), which are applied here (FLOW-172, 2026-12-24).
- **Builds on:**
  - ADR-0006: what bounds a run (its policy) lives in the plan, never in the engine.
  - ADR-0012: event bodies only grow; a new field or event is additive.
  - ADR-0051: a halt names its kind and the ways it may go on.
  - ADR-0058: a published version freezes its build. A field nobody sets must add nothing to the compiled output, or every stored build is re-pinned.
  - ADR-0063: a loop's re-entered step starts fresh unless its author says `keep`.
  - ADR-0064: results are recorded on a version, keyed by its harness, as trials and successes.

## Context

A loop today ends in one of two ways. Its check passes or its gate decides, or it runs out of tries, counted by `maxAttempts` (at most 20). An agent step is bounded by turns only (`limits.maxTurns`), and FlowBench's engine does not even enforce that: only the agent's own harness may read it from the agent's frontmatter. A person comparing two versions of a workflow has to start each run by hand and add up the outcomes themselves.

People who build agent workflows ask for three more bounds and one more way to run:

- **S1.** A loop that ends by what it has spent, not only by a count. An agent that improves a result step by step needs more than 20 tries when each is cheap, and fewer when each is dear.
- **S2.** A cap on what one step may spend, in tokens, not only in turns.
- **S3.** Run one version several times and see the spread of what came out, as the evidence behind a result (ADR-0064).

A cap in money is not asked for here. The engine knows tokens, which every harness FlowBench runs reports through ACP, but it does not know prices. ADR-0064 already leaves cost in dollars to whoever records a result.

## Decision

1. **What a token is.** Every budget counts what a harness reports for each turn it ended (ACP `PromptResponse.usage`, per prompt turn): **input + cache writes + output**. A field the harness leaves out counts as 0.
   - Cache reads are not counted: they re-read what a turn already paid for, and on Claude they are most of the number.
   - Cache writes are counted, since on Claude they are most of the new input. A recorded Claude turn reports input 8, cache writes 6,501 and output 328.
   - A harness's side models (a summary model, say) are not in `usage`, so they are not counted.
   - The run view keeps showing every kind of token. Where a budget is shown, it is shown with its own word ("spent"), never the run view's total, which counts cache reads.

2. **A step's token limit (S2).**
   - An agent and an agent step may say `limits.maxTokens` (1,000 to 100,000,000). The step's own limit wins over its agent's, as with `maxTurns`. It is the first step limit FlowBench's engine itself enforces; `maxTurns` stays a frontmatter hint to the harness.
   - The compiler puts the limit that applies on the agent step in the run plan (`maxTokens`). A step that says none gets no field, so no plan or stored build changes (ADR-0058, proved by a test).
   - The engine keeps `spent` on each step instance, summed in the fold from each ended turn's `EffectDone` tokens. Replay gives the same number; no clock or live signal is read. It is 0 on every new try: a loop sending the work back, a retry, and a continue in the session after a budget halt. Every way on from any halt of the step resets it, `untrack` included: the person has looked at the step, so what it spends next is counted afresh.
   - When an ended turn takes a try past its limit, `decide` records a step halt, `Halted {inst, kind: "step", why, budget: {spent, limit}}`, instead of going on from that step. There is no turn in flight then, so nothing is given up. The work the turn did stays in place. The words say it: "Spent 1,204,000 tokens on this try, past its limit of 1,000,000."
   - From that halt the person may retry afresh (an optional note) or, when the step has a session, continue it with a note. Each starts a new try with the same limit.
   - **Turn end only, for now.** ACP's live `usage_update` reports how full the context is, not what was spent, so the engine cannot stop a turn mid-way on tokens. When a harness reports cumulative per-turn tokens live (`Progress.tokens`), a later change may stop the turn at work; it is out of scope here.
   - Nothing reaches the agent's prompt. The limit is the engine's bound, as `checkTries` is.

3. **A loop's token budget (S1).**
   - A loop connection may say `maxTokens`, in the same range. It counts what the steps it runs over spend, from the first start of its target: its target, the steps it resets, its source, and everything inside them (nested workflows and copies).
   - It is kept like the loop's count (`scope|loop key`): each copy has its own, and an inner loop's budget starts again on each pass of an outer one, as its count does.
   - When the loop would send the work back, the engine checks both bounds. If the tries (`maxAttempts`) or the budget are spent, the loop is exhausted, as today: it goes to `onExhausted`, or halts (`kind: "loop"`), and the words say which bound ended it. `sendsBack` reads both, so a gate never asks for a note that would go nowhere.
   - Retry on a loop halt gives one more try, as today, and that try is not checked against the budget (the person chose to spend more).
   - A loop with a budget may allow up to 100 tries (`PLAN_LIMITS.loopMax`, which the plan already accepts). Without one, the bound stays 20. C2 says this in words.
   - **A loop that ends by a condition** is what a loop already is: its check passes or its gate decides. No condition field is added. Any condition a script can test is a Script · pass/fail, the one block that decides.

4. **A version run as trials (S3).**
   - One start may ask for **N trials** (2 to 10): `StartRequest.trials`. The Gateway proves the start once, mints a trial set id, and starts N runs from the same version, repository, base, bindings and inputs, each on its own branch with its own dress. Each run's idempotency key is the request's key with `#i`, so a retry with the same key answers the same set.
   - If any run of the set is refused before it starts (a dress conflict, a missing secret), none is started: they share one base and one set of picks.
   - `RunStarted` carries `trial {set, index, of}` (additive). The runs list and the run page name it ("Trial 2 of 5").
   - The version's page shows each set: how many ended done, how many ended otherwise, how many still run, and what they spent (least, median, most, by item 1).
   - **Record as a result** is a person's click, enabled once every run of the set has ended. It fills `RecordResult {trials: N, successes: <runs done>, cost: {tokens}}` with `link` to the set, and the person may change the successes before recording it. A run stopped by a person counts as a trial that did not succeed unless they change it. The engine never records a result itself (ADR-0064).
   - Trials use N runs' worth of a machine's slots. The machine's own limits (ADR-0060) apply, so they wait their turn like any runs.

5. **Bounds.** `limits.maxTokens` and a loop's `maxTokens` are each 1,000 to 100,000,000. A trial set holds 2 to 10 runs. A loop has at most 100 tries with a budget, 20 without.

6. **Slices.** Four pull requests, in order: (A) token accounting and the step limit; (B) the loop budget; (C) trials in the Gateway and the engine; (D) the trial set on the version page and Record as a result.

## Consequences

- A step that runs away is stopped by FlowBench, whatever harness runs it, and the person sees why and decides.
- A loop can try many times cheaply and still have an end.
- A person can back a result with several runs in one start, and see the spread before recording it.
- Engine changes:
  - `Halted` gains `budget {spent, limit}` (engine/1, additive). It stays a step halt (`kind: step`), so a reader that knows no budget still reads it, and its ways on are a step halt's.
  - The plan's agent step gains `maxTokens?`, and its loop gains `maxTokens?` (engine/1).
  - `RunStarted` gains `trial?` (engine/1). `StartRequest` gains `trials?`, and its answer `trials {set, runs}` (gateway/1).
- Validation:
  - C2 reads a loop's budget.
  - A new check refuses a `maxTokens` outside its range.
- The engine's simulator gains loops past 20 tries with budgets, and invariants: a loop never goes back once its budget is spent; a step never takes a turn on a try past its limit.
- Docs: engine-spec (loops, halts, `HaltKind`, invariants), engine-service-spec (GW5 trials), harness-format, domains.md.
- Nothing changes for a workflow that sets none of these. Its plan and pin stay byte for byte the same.

## Alternatives considered

- **A cap in money.** ACP's `usage_update` may carry a cost, but not every harness sends it, and prices change. Tokens are what every harness reports for a turn.
- **Stop a turn mid-way on its context size** (`usage.used`). That is how full the context is, which drops after compaction; it is not what was spent.
- **Let the harness enforce the token cap** (Claude Code has no such setting; Codex and Pi differ). The engine bounds every harness the same way, as it does `checkTries`.
- **A loop condition field** (`until: "<expression>"`). It would add a second way to decide, outside Script · pass/fail and Gate, which are the only blocks that decide.
- **Trials as one run with N copies inside.** Copies share one branch and one run's state. Separate runs keep each trial independent and reuse everything a run already has: history, review, restart and compare.
- **Recording a result automatically when a trial set ends.** "Done" is not always "succeeded". ADR-0064 keeps a result a person's statement.
