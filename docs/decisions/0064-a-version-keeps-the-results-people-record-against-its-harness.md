# ADR-0064: A version keeps the results people record against its harness

- **Status:** Accepted
- **Date:** 2026-12-23
- **Decided by:** the coordinator on assaf's delegation of 2026-12-02, after an independent reviewer agent briefed as tech lead approved it in two rounds (FLOW-166, PR #266, 2026-12-23).
- **Builds on:**
  - ADR-0013: the Registry keeps projects, drafts and frozen versions in its own database.
  - ADR-0058: a published version freezes its build, content-addressed by its pin (the hash of its intent files).
  - ADR-0055: readers accept newer minors; a new event type in an open union is additive.
  - ADR-0050 amendment 1: open tabs hear Registry changes on the live stream's `registry` topic.

## Context

People compare harness versions by what they achieve, not by what changed in their files. Today a version holds its document, plan and build, and a run holds its token counts. Nothing holds an outcome: how often a task succeeded over how many trials, and at what cost.

Many of those trials do not run on FlowBench's engine. A team may install a compiled harness in a repository and run it with Claude Code or Codex, or run it under an evaluation harness of its own. Their results still belong to the version they ran, and they need one place to land.

How leading products do it:

| Product | Pattern taken | Anti-pattern avoided |
|---|---|---|
| MLflow | Metrics are logged against a run that names the exact model version it used | |
| LangSmith, Braintrust | An experiment's scores belong to one prompt or app version; versions are compared side by side | Results keyed by a movable label ("production") silently mix two versions when the label moves |
| promptfoo | Results per test case, each with pass or fail, then rolled up per prompt | A single blended score hides which task got worse |

## Decision

1. **The Registry keeps results, per project and harness pin.** A result is one record: a task (free text), a number of trials, how many succeeded, and optionally its cost (tokens, US dollars), a note and a link to where its evidence lives. It is kept under the version's pin, not its number. Two versions that compile to the same harness (same pin) share their results, because they are the same harness.
2. **Results are recorded against a version, and say what ran.** `result.record` names the project and version, and may say what ran (`ran`):
   - `build`: the version's own build, ran on the engine or from its kit. Its hash must be the pin, or the result is refused, so a result is never filed under a build it did not come from.
   - `installed`: a harness compiled at install time in a repository. Its hash is the lock file's (`harness.lock.json`), which the Registry cannot recompute, so it is kept as said, with the compiler that made it. The summary counts how many results ran an installed harness, so a reader sees how much evidence the Registry could not check. A result that says nothing of what ran is counted with the checked ones; tools should say.
   A version that never compiled has no pin and refuses results. A version whose kept plan later becomes unreadable keeps its pin, so it keeps its results and takes new ones.
3. **What the pin leaves out goes in `context`.** The pin hashes the version's intent files, including the model, effort, tools and permissions each agent step names. It leaves out what a run brings: the runner and its version, the default model when a step names none, the platform plumbing and kit version, repository settings, the commit and the inputs. A result may carry up to 20 `context` pairs for those, and `result.summary` splits each task by one key (`by`), so two runs of one harness under different models are told apart, not blended.
4. **Recording a result is not a change to the design.** It does not move the project's revision, so a person editing the draft is never refused because a result came in. It writes no event yet.
   - `RegistryEvent` was a closed union, so `check:standard` (A8) counts a new type as breaking. This minor marks the union open and makes every reader tolerant (`readRegistryEvents`: the Registry's own store, the Gateway's feed and door, the web app). A later minor adds `ResultRecorded`, with the web app that listens for it (FLOW-167).
5. **A wrong result is withdrawn, not deleted.** `result.withdraw` marks a result with who, when and why. It stays listed, marked, and no summary counts it. A withdrawal is final: a corrected result is recorded again. Every command needs an idempotency key, so a retried call records once.
6. **The roll-up is the Registry's.** `result.summary` gives, per task, the records, trials, successes, the success rate and its 95% Wilson interval, and the cost totals with the trials they cover. The interval function lives in contracts, so every client computes the same numbers. `result.list` gives the records themselves, newest first, a page at a time.
7. **Bounds (R5, G21).** A task's name is at most 200 characters. One record has 1 to 1,000,000 trials. One pin holds at most 100,000 records and 1,000 tasks. A context has at most 20 keys. Reaching a bound is a refusal that names it.
8. **Contract: registry/1, additive.** Two queries and two commands; one event type comes in a later minor. The Gateway passes every Registry type through its door; its feed now reads events tolerantly. The MCP tools gain `record_result`, `withdraw_result` and `get_results`, so an agent or a script outside FlowBench records through the Gateway with the person's token.

## Consequences

- Any FlowBench user who compares harnesses gets results on a version, whether the harness ran on the engine or anywhere else.
- Results never change how a run goes. Only people and their tools read them; the engine, compiler and scheduler never do.
- Comparing versions by results (FLOW-167) becomes a read of two summaries.
- The Registry now keeps something that is not design. It is still small, versioned data about a frozen version, and it needs no new service, process or deployment change.
- A results store keyed by pin survives the one-time rebuild of ADR-0058 only for versions whose pin did not change. A version rebuilt under a new pin starts with no results. Results are new, so no store holds any yet.

## Alternatives considered

- **A Results service of its own.** Cleaner ownership, but a new process, database, image and Gateway port for a few tables that are always read with a version. Rejected for now. The store contract keeps the move open.
- **Key results by version number.** Simpler, but two versions with the same harness would split their evidence, and a republished version (ADR-0058) would lose it.
- **Bump the project's revision on each result.** It keeps one write path, but every result recorded during an evaluation would make the editor's next save stale. Rejected.
- **Let the engine record results from its runs.** Useful later (FLOW-172, repeat a version N times), but most comparisons today run outside the engine. The command serves both.

## Amendment 1 (2026-12-23): results have events, and a version's page compares them

Decided with FLOW-167, after an independent reviewer agent briefed as tech lead reviewed it (three rounds).

1. **Two events.** Recording a result writes `ResultRecorded`; a first withdrawal writes `ResultWithdrawn`. Each names the version, its pin and the result, and carries the project's revision unmoved, in the same transaction as the write. A retried key or a repeated withdrawal writes none. An open tab reads that project's results again and nothing of its design. A tab from before this minor reads them as an unknown type: it reads the list and the open project again, until it reloads.
2. **A version's page shows its results**, per task: the rate on its 95% interval, the trials and the cost per trial.
3. **Compared with another version, a task is called better or worse only when the two 95% intervals do not overlap.** Otherwise it says the two may not differ. The all-tasks row is shown but not called: it pools different tasks, weighted by their trials. Two versions with one harness show their shared results once. The page says that rates pool every context the results name. Splitting by one context key stays a Registry query (`by`), not yet on the page.
