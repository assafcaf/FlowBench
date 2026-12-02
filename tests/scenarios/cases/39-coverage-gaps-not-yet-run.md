---
id: S39
title: Shapes no stress run has covered yet (planned for iteration 7, which was paused)
area: engine
found: iteration 7 plan
severity: n/a (coverage gap)
old_engine: never run
workflow: to be built; suggested shapes below (each must be a valid flowbench.workflow/v1)
repo: stress/u7-lib (strings/arrays/numbers modules), stress/u7-svc (inventory service), stress/u7-long (text utilities with 6 planned functions)
needs: mock executor for breadth; a few real-model runs
---

## Shapes and what should happen

1. **Copies that start copies (two levels).** A surveyor lists modules. Each is dispatched (fanOut 2) to "Module pass", where a planner lists functions, each dispatched (fanOut 2) to "Function pass" (implementer → npm test check, fail loops max 2).
   - At every moment, copies of each dispatch ≤ its fanOut, timed by agent turns.
   - The total of agents at once may reach 2 × 2. That is correct when the definition allows it; the counts are per dispatch.
2. **Gate inside a loop inside a copy.** A per-copy gate whose reject loops back within the copy.
   - Each copy's gate is its own decision.
   - Answers route only within that copy.
   - Budgets are per copy.
3. **Check pass/fail route that jumps back several steps.** A loop target that is not the step just before the check.
   - The steps in between run again, in order.
   - Budgets count per loop connection.
4. **"First done wins" (`join: first`).** Three racing copies.
   - The parent continues right after the first copy is done.
   - The other copies are stopped (no new turns start after that moment), and are shown as cancelled, not failed.
5. **Messages between agents** (a message connection and `peers`).
   - Delivered only to running instances.
   - Never start a step.
   - Unread ones are reported (S18).
6. **A long run with Stop/Resume twice, then Continue on a newer version mid-run.**
   - Nothing that finished runs again.
   - The continuation runs the new version, with carried items marked (S14).
   - The old run stops asking (S29).
7. **Crash recovery.** Kill the engine process mid-copy and start it again.
   - The run resumes from its record.
   - No turn is duplicated or lost.
   - Decisions answered before the crash stay answered.
8. **Two clients answering at once** (two tabs, app + CLI, app + MCP). Exactly one answer wins (S04).
9. **Many runs at once** (10+) on a mock executor. API budgets as in S08; no run's state leaks into another.
