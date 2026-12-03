# ADR-0036: A run's start inputs are written where its trigger says, before any step

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** the coordinator, on assaf's standing delegation (2026-12-02), after the first agent of a real run had to ask for the request it was started with. It meets the core principles: what the person typed reaches the workflow as the workflow defines it (the trigger's output port and its artifact path), the same rule holds for every workflow, and the engine adds nothing to any agent call. Confirmed by the independent reviewer, 2026-12-03.

## Context

A run is started with inputs by the trigger's output port (`StartRun.inputs`, e.g. `{ "request": "…" }`). The engine kept them in `RunStarted` and wrote them nowhere: the run plan's trigger said nothing about where its outputs live, so the first step's brief named `.work/runs/<run>/request.md` and the file was not there.

## Decision

- The compiler writes, for each trigger people start a run with (not one only a block calls), `inputs: [{ port, path }]` in the run plan: each output port with the path of its artifact (a template, `{run}` filled by the engine). The field is optional in `flowbench.runplan/v1`, so a plan compiled before it still runs, writing nothing.
- At the start of the root workflow, before any step, the engine makes each such trigger an instance and asks the workspace worker to write each input it was given, exactly as given, to its path (`files` effect). Then the trigger is done and the first stage runs.
- An input the plan names no file for is kept in the log only. A trigger given no input does nothing. Files that cannot be written halt the trigger with the worker's words; Retry writes them again.

## Consequences

- The first agent finds its request where its brief says.
- A version published before this change has a plan without `inputs`: it runs as before. Publishing it again (a new version) gives it the field.

## Alternatives considered

- **The engine guesses the path (`.work/runs/<run>/<port>.md`)**: it would invent a file name the workflow never defined, and be wrong for any artifact with its own path.
- **Put the input in the first agent's prompt**: it reaches only agents, not a script that reads the file, and adds words the workflow did not write.
- **The app writes the file into the person's checkout before the start**: the run works in the engine's own checkout (ADR-0022), and a start through the Gateway from any client would still have no file.
