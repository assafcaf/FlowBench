---
name: ship
description: Write and approve a spec, plan it, build it in parallel, test it, and approve the change. Starts the FlowBench workflow "Spec to tested change".
argument-hint: <request or path to a ticket file>
disable-model-invocation: true
---
# ship

Starts a run of "Spec to tested change": write and approve a spec, plan it, build it in parallel, test it, and approve the change.

`fb.sh` below is short for `bash .flowbench/bin/fb.sh`; run it exactly as written.

1. Check the harness: `fb.sh preflight --workflow ship`. If its last line is `PREFLIGHT FAILED <n>`, show the user its output and stop (harness files must be committed before a run). Show the user any `WARN` line and go on.
2. Start the run: `fb.sh run-start ship`. Its last line is one of these (a line `BRANCH <name>` before it names the run's own branch, which it has checked out):
   - `RUN <id>`: a new run. Go to step 3.
   - `RESUME <id>`: an unfinished run of ship exists. Ask the user whether to resume it or start a new one. To resume, skip step 3. For a new one, run `fb.sh run-start ship --new` and use the id on its `RUN <id>` line.
   - neither (it printed a `fb.sh: …` message instead): show the user the message and stop. A new run starts on a new branch from the default branch and needs a clean working tree, so the message says what to commit or stash first.
3. Write the input of the run, from what the user typed after the ship command. If that is the path of an existing file, use the file's content; if it is empty, ask the user for it first.
   - request (the request as the person gave it): write it to `.work/runs/<id>/request.md`.
4. Open the skill `ship-run` (`.agents/skills/ship-run/SKILL.md`) with the arguments `<id>`, and follow it until the run ends or halts. Never do a step's work yourself, and never switch branches during the run.
