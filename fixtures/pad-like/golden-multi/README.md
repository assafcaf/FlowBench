# ship 0.1.0

From a request to a reviewed, tested change: spec, plan, parallel owners, a test loop and two human gates.

A Claude Code harness compiled by FlowBench. `payload/` is what lands in a repository: `payload/claude/` becomes its `.claude/`. Do not edit the files here; change the workflow (`harness.json`) and compile again.

## Install into a repository

Needs Node 20 or later, bash and git. From this folder:

```sh
./install.sh /path/to/repo             # show the plan: what it would write; changes nothing
./install.sh /path/to/repo --apply     # dress the repository
./uninstall.sh /path/to/repo           # show what taking it off would do
./uninstall.sh /path/to/repo --apply   # take it off again
```

Then commit the new files in that repository (a run refuses to start while harness files are uncommitted), start Claude Code there and check the harness with `bash .flowbench/bin/fb.sh preflight`.
Each run works on its own branch `flowbench/<run id>`; nothing is pushed: the run ends by printing the commands to push it and open a pull request.
Files you edited are merged on upgrade, never silently overwritten.

## Targets

- Claude Code: `/<command>`; agents run as native subagents (`.claude/agents/`, `.claude/skills/`, `.claude/settings.json`, `CLAUDE.md`).
- Codex CLI: `$<command>`; each agent step runs headless through `fb.sh dispatch` and `.flowbench/targets/codex/launch.sh` (`codex exec`), with `.agents/skills/`, `.codex/rules/flowbench.rules` and `AGENTS.md`.
- Pi: `/<command>`; each agent step runs headless through `fb.sh dispatch` and `.flowbench/targets/pi/launch.sh` (`pi -p`), with `.agents/skills/`, `.pi/prompts/`, the `.pi/extensions/flowbench-guard.ts` extension and `AGENTS.md`.

## Commands

- `/ship <request or path to a ticket file>`: runs "Spec to tested change".

## Workflows

- **Spec to tested change** (`ship-run`): Ship → Write spec → Approve spec → Plan → Build → Summarize change → Approve change → Done.
- **Build** (`build-run`): Start build → Write tests → Implement → Tests pass? → Build done.

## Agents

- `spec-writer` (opus): Turns a request into a spec of behaviours, each with a confirmed example. Use at the start of a change.
- `planner` (sonnet): Turns an approved spec into a plan and a list of independent tasks with owned paths.
- `test-designer` (sonnet): Writes failing tests that pin down each planned behaviour before it is built.
- `owner` (sonnet): Implements exactly one task, inside the files the task owns, until its tests pass.

## Per-repository values

Written once to `.flowbench/config.env`; set them on install with `--set name=value`, or edit that file.

- `test_command` (default `npm test`): runs the target repository's tests.

## Permissions it adds

Merged into `.claude/settings.json` (your own rules are kept):

- allow `Bash(bash .flowbench/bin/fb.sh *)`
- allow `Bash(git branch --show-current)`
- allow `Bash(git merge *)`
- allow `Bash(git status)`
- allow `Bash(git diff *)`
- allow `Bash(git add *)`
- allow `Bash(git commit *)`
- deny `Edit(.flowbench/**)`
- deny `Write(.flowbench/**)`
- deny `Bash(git push *)`
