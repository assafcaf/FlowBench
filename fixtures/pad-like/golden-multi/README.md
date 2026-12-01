# ship 0.1.0

From a request to a reviewed, tested change: spec, plan, parallel owners, a test loop and two human gates.

A harness compiled by FlowBench: the workflow, its agents, skills, rules and scripts. `payload/` is what lands in a repository: `payload/claude/` becomes its `.claude/`. Do not edit the files here; change the workflow (`harness.json`) and compile again.

## Install into a repository

Needs Node 20 or later, bash and git. From this folder:

```sh
./install.sh /path/to/repo             # show the plan: what it would write; changes nothing
./install.sh /path/to/repo --apply     # dress the repository
./uninstall.sh /path/to/repo           # show what taking it off would do
./uninstall.sh /path/to/repo --apply   # take it off again
```

Then commit the new files in that repository (a run refuses to start while harness files are uncommitted) and check the harness with `bash .flowbench/bin/fb.sh preflight`.
A run is started from FlowBench (Run in the app, or `flowbench run <repo> <command>` in a terminal), whose engine walks it step by step: each agent step is its own session, told only what the workflow says.
Each run works on its own branch `flowbench/<run id>`; nothing is pushed: the run ends by printing the commands to push it and open a pull request.
Files you edited are merged on upgrade, never silently overwritten.

## Targets

- Claude Code: each agent step is a Claude Code session as its agent (`.claude/agents/`, `.claude/skills/`, `.claude/settings.json`).
- Codex CLI: the agents' roles (`.flowbench/agents/`), `.agents/skills/`, `.codex/rules/flowbench.rules` and `.codex/hooks.json`.
- Pi: the agents' roles (`.flowbench/agents/`), `.agents/skills/` and the `.pi/extensions/flowbench-guard.ts` extension.

## Commands

- `ship <request or path to a ticket file>`: runs "Spec to tested change".

## Workflows

- **Spec to tested change**: Ship → Write spec → Approve spec → Plan → Build → Summarize change → Approve change → Done.
- **Build**: Start build → Write tests → Implement → Tests pass? → Build done.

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
