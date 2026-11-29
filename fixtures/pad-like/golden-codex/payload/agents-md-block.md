<!-- flowbench:begin ship -->
## FlowBench harness: ship 0.1.0

From a request to a reviewed, tested change: spec, plan, parallel owners, a test loop and two human gates.

Commands (in Codex type `$<command> …`, in Pi `/<command> …`):
- `ship <request or path to a ticket file>`: runs "Spec to tested change". Write and approve a spec, plan it, build it in parallel, test it, and approve the change.

A command starts the orchestrator in this session; each agent step runs headless through `fb.sh dispatch`, which prints its REPORT line. Gates ask you here, in the chat.
A run keeps its state in `.work/runs/<id>/` (ignored by git); start the same command again to resume an unfinished run.
Check the harness with `bash .flowbench/bin/fb.sh preflight` (it must print `PREFLIGHT OK`).
`.agents/skills/` and `.flowbench/` entries of this harness are generated: change the FlowBench workflow and dress again rather than editing them.
Per-repository values live in `.flowbench/config.env`; that file is yours.
<!-- flowbench:end ship -->
