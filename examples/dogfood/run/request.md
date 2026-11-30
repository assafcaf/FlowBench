# Run workflows inside the FlowBench app

Let a person start a run of a dressed workflow from inside the FlowBench web app and follow it to the end there.

- **Start a run** from the app: pick a dressed repository (one of the folders the local server may use), a workflow command, and its input. The app's local server (packages/studio) drives the coding agent over the Agent Client Protocol, as the Assistant panel already does (reuse `acp.ts`, `agents.ts`, config).
- **Live tracking**: per-step state (from the run's own `fb.sh state`: start, done, failed, rejected, blocked, skip, gates, loops/retries, halts), the agent's transcript as a log, the run's artifacts (files under `.work/runs/<id>/`), timings.
- **Human in the loop**: when the run needs a person (a Gate decision, an agent's question, a halt asking retry/abandon, a tool permission the harness does not allow), the app raises a "needs you" item with everything needed to answer, and notifies (in-app, and an OS notification when the tab is hidden). Answering it continues the run.
- **Run history and persistence**: runs survive a page reload and a server restart (marked interrupted, resumable); a list of past runs with outcome and duration.
- **Control**: cancel (stop the agent, run stays resumable), resume, abandon, retry a halted step.
- Keep the existing protections (local-only server, read dirs). Minimal, Apple-like UI; plain words.
- Note any limit of the FlowBench compiler or runtime this work runs into.
