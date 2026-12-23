# ADR-0064: A version keeps the results people record against its harness

- **Status:** Proposed
- **Date:** 2026-12-23
- **Decided by:** proposed by the "Implement the robot agent harness spec" thread (FLOW-166), for the tech lead's review in assaf's name.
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
2. **Results are recorded against a version, and checked against its pin.** `result.record` names the project and version. It may also name the pin the caller ran (`harness`). When it does, a different pin is refused, so a result is never filed under a harness it did not come from. A version with no build (it does not compile) has nothing to run and refuses results.
3. **Recording a result is not a change to the design.** It does not move the project's revision, so a person editing the draft is never refused because a result came in. It writes one event, `ResultRecorded`, on the Registry's stream, carrying the project's current revision. A tab that knows it reloads the version's results. A tab that does not know it skips it (ADR-0055).
   - It lands in two minors. `RegistryEvent` was a closed union, so `check:standard` (A8) counts a new type as breaking, although every reader already reads it with `readEvent`, which skips an unknown type. The first minor marks the union open and adds the commands. The next adds `ResultRecorded`, with the web app that listens for it (FLOW-167).
4. **Results are append-only.** A result is never changed or removed. A wrong one is answered by a later one; withdrawal is a follow-up, if people need it.
5. **The roll-up is the Registry's.** `result.summary` gives, per task, the records, trials, successes, the success rate and its 95% Wilson interval, and the cost totals with the trials they cover. The interval function lives in contracts, so every client computes the same numbers. `result.list` gives the records themselves, newest first, a page at a time.
6. **Bounds (R5).** A task's name is at most 200 characters. One record has 1 to 1,000,000 trials. One pin holds at most 100,000 records and 1,000 tasks. Reaching a bound is a refusal that names it.
7. **Contract: registry/1, additive.** Two queries, one command and, in the next minor, one event type. The Gateway already passes every Registry type through its door, so it needs no change. The MCP tools gain `record_result` and `get_results`, so an agent or a script outside FlowBench records through the Gateway with the person's token.

## Consequences

- Any FlowBench user who compares harnesses gets results on a version, whether the harness ran on the engine or anywhere else.
- Comparing versions by results (FLOW-167) becomes a read of two summaries.
- The Registry now keeps something that is not design. It is still small, versioned data about a frozen version, and it needs no new service, process or deployment change.
- A results store keyed by pin survives the one-time rebuild of ADR-0058 only for versions whose pin did not change. A version rebuilt under a new pin starts with no results. Results are new, so no store holds any yet.

## Alternatives considered

- **A Results service of its own.** Cleaner ownership, but a new process, database, image and Gateway port for a few tables that are always read with a version. Rejected for now. The store contract keeps the move open.
- **Key results by version number.** Simpler, but two versions with the same harness would split their evidence, and a republished version (ADR-0058) would lose it.
- **Bump the project's revision on each result.** It keeps one write path, but every result recorded during an evaluation would make the editor's next save stale. Rejected.
- **Let the engine record results from its runs.** Useful later (FLOW-172, repeat a version N times), but most comparisons today run outside the engine. The command serves both.
