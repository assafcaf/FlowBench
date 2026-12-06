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

## Alternatives considered

- **Fix the conflict path to pass the note**: fixes (h), leaves the next halt kind to forget it again.

## Notes

- **2026-12-06, a turn's stderr (#181).** A turn's result keeps the end of the agent process's stderr, and a halt after it shows that text. The capture is verified with a real child process in tests (`agent-acp/test/process.test.ts`). As of 2026-12-06 it is dormant on Claude Code, Codex and Pi: none of them writes to stderr and then finishes a turn (QA P12-1). It stays as harness-agnostic insurance, at no cost when empty.
- **2026-12-06, the silent-success case (QA P12-1).** A turn that ends `end_turn` without writing its outputs halts on the facts its log holds, and only those: how long the turn took, how many tool calls it made, what it did not write, and its reply as written. Example: "ended its turn after 4 s with no tool calls and without writing write-out.md". This is the primary signal. The engine reads no harness's own files and guesses no cause. A harness that drops its own error (pi-acp drops Pi's RPC error event) is that harness's bug.
