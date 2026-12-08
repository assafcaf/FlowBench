# ADR-0051: Every halt resumes through one command, and the run log records what the agent really did

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06), after runs (h)–(k), (m) and authoring #24.

## Context

- Retry after a merge-conflict halt lost the person's note (runs (h)): each kind of halt has its own retry path, and one of them forgot the note.
- A tool call running for two minutes did not show (runs (i)); turns reported the model "default" (runs (j)); token counts left out cache reads (runs (k)). The log keeps a summary of what ACP reported instead of what it reported.
- A halt banner's "Open →" opened the wrong card (authoring #24): it points at a step by position, not by id.

## Decision

1. **One `resume` command.** Every halt (a step's halt, a merge conflict, a crash mid-turn, a sign-in failure) has an id and the actions it allows. `resume(halt, action, note)` is the only way on; the note is part of the command's event and reaches the next turn the same way for every kind. Kind-specific retry code is removed.
2. **The log keeps ACP's facts as ACP gave them.** A tool call is recorded when it starts and on every update, so the run page shows a running call with its elapsed time. Usage is stored with every field the agent reports (input, output, cache read, cache write). The model is the one the session reports after the requested model is applied; when a harness reports none, the run page shows the requested model, marked as requested.
3. **The fold is tested on real transcripts.** Recorded ACP sessions of Claude Code, Codex and Pi are test fixtures; the fold's result for each is pinned.
4. **Every link to a step names its id** (step, copy, attempt), never a position or a label.
5. **The engine checks only what the workflow declared.** "Wrote its output" means the declared file exists and was written during the step; an empty file is written (runs (m)). Whether empty is acceptable belongs to the artifact type's own structure, checked only when the type declares it.

## Consequences

- A new halt kind is a new id and its allowed actions; its retry needs no new path.
- The run page can never show less than the agent did.

## Notes

- **Loop re-entry is plan-driven (2026-12-06, QA P9).** A step a loop sends back is not a halt and has no resume. It is told what its brief's `again` says for that loop: what the loop's edge carries, by its path for the try that sent it back, and its own outputs, each with the try that last wrote it. The compiler writes that text from the plan, and the engine fills only those numbers (engine/1.11, assumption E24). Whether the session goes on or starts fresh on re-entry is the step's own setting. Until the model has that field, it starts fresh, and the engine never decides it.

## Alternatives considered

- **Fix the conflict path to pass the note**: fixes (h), leaves the next halt kind to forget it again.

## Amendment 1 (2026-12-07): an unchanged output is delivered (QA P15-1)

The engine counted an output as "not written" when its content equalled what the file held before the step, and exempted a try a loop sent back. A workflow's pass-through steps ("write the slices file out unchanged") then halted on every pass. That was the engine judging the workflow's design, the same mistake decision 5 corrected for empty files.

1. **A declared output is delivered when its file exists at the end of the turn.** Whether its content changed is a fact, never a reason to halt. The unchanged-content rule is removed, and with it the loop-rerun exemption it needed.
2. **The fact stays visible.** The step's row lists the outputs its last try left as they were (`StepRow.unchanged`): "unchanged since before this step", or "unchanged since try n" when an earlier try of a loop wrote the same content. The run page shows it next to the file. A workflow that needs a change declares it itself, with a check (a script or a pass/fail step).
3. **A step that did nothing at all** still halts only when an output is missing, and then on the turn's plain facts (no tool calls, nothing written).
4. **The question file (decision E3) keeps its rule.** It counts only when written anew, because it is an event, not an output: writing it says "I am asking now". A file left as it was after an answer or a Retry asks nothing, so the run cannot go round in circles. An output says what the step delivered; its presence is all the engine checks.

## Notes

- **2026-12-06, a turn's stderr (#181).** A turn's result keeps the end of the agent process's stderr, and a halt after it shows that text. The capture is verified with a real child process in tests (`agent-acp/test/process.test.ts`). As of 2026-12-06 it is dormant on Claude Code, Codex and Pi: none of them writes to stderr and then finishes a turn (QA P12-1). It stays as harness-agnostic insurance, at no cost when empty.
- **2026-12-06, the silent-success case (QA P12-1).** A turn that ends `end_turn` without writing its outputs halts on the facts its log holds, and only those: how long the turn took, how many tool calls it made, what it did not write, and its reply as written. Example: "ended its turn after 4 s with no tool calls and without writing write-out.md". This is the primary signal. The engine reads no harness's own files and guesses no cause. A harness that drops its own error (pi-acp drops Pi's RPC error event) is that harness's bug.

## Amendment 2 (2026-12-08): a halt with no step: the run's own end reading (FLOW-130)

Every step was through, and the engine's reading of what the run left in its checkout (the root's `work` effect, which has no instance) failed. The scheduler took the failure as an answer and ended the run "The run is finished." with no branch line and no sign of the failure (FLOW-132's `StoreDamaged` met by that reading is the live case). FLOW-126's verdict asked that a failing run-level `work` effect halt the run; #247 did the steps' half only. A halt needed a step to name it, so this one had nowhere to go.

1. **The run itself can halt.** `RunHalted {effect, why, kind, offBranch?}` names the failed run-level effect, not a step; its id is `halt<seq>`, as every halt's. It is written once per failed effect. While it stands the scheduler does nothing, and Stop and Resume leave it as it is.
2. **The same one command goes on from it.** `resumeHalt {halt, action}` finds it by its id: `retry` asks for the reading again; when the failure found the checkout on another branch, the only way is `rebranch` (amendment 3 of ADR-0049: the checkout is put back first). No agent works next, so it takes no note. `RunHaltResumed {halt, action, by?, key?}` records it; the failed effect is then a fold fact, `retried`, never halted on again.
3. **Abandon stays the run's `abandon` command**, not a way on of the halt (`HaltAction` is unchanged). It ends the run `abandoned` with the person's why, and answers the halt.
4. **Additive (ADR-0012, ADR-0055).** An older reader skips both events and folds the run as before: it ends where an older engine ended it, with no loop.

Rejected: an optional `inst` on `Halted` (strict older readers refuse it, ADR-0055); halting the End step's instance, which is done; reusing `Stopped`, which the person's Resume undoes without answering the failure.
