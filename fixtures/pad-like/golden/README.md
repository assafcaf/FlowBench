# ship 0.1.0

From a request to a reviewed, tested change: spec, plan, parallel owners, a test loop and two human gates.

A Claude Code harness compiled by FlowBench. `payload/` is what lands in a repository: `payload/claude/` becomes its `.claude/`. Do not edit the files here; change the workflow (`harness.json`) and compile again.

## Install into a repository

Needs Node 20 or later, bash and git. From this folder:

```sh
./install.sh /path/to/repo --dry-run   # show the plan
./install.sh /path/to/repo             # dress the repository
./uninstall.sh /path/to/repo           # take it off again
```

Then commit the new files in that repository, start Claude Code there and check the harness with `bash .claude/flowbench/bin/fb.sh preflight`.
Files you edited are merged on upgrade, never silently overwritten.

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

Written once to `.claude/flowbench/config.env`; set them on install with `--set name=value`, or edit that file.

- `test_command` (default `npm test`): runs the target repository's tests.

## Permissions it adds

Merged into `.claude/settings.json` (your own rules are kept):

- allow `Bash(bash .claude/flowbench/bin/fb.sh *)`
- allow `Bash(bash .claude/flowbench/scripts/run-tests.sh *)`
- allow `Bash(bash .claude/flowbench/scripts/diff-stat.sh *)`
- allow `Bash(python3 .claude/flowbench/scripts/spec-lint.py *)`
- allow `Bash(bash .claude/flowbench/scripts/no-main-branch.sh *)`
- allow `Bash(git status)`
- allow `Bash(git diff *)`
- allow `Bash(git add *)`
- allow `Bash(git commit *)`
- deny `Bash(git push *)`
