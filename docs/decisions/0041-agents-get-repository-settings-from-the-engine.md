# ADR-0041: Agents get repository settings from the engine, never from fb.sh

- **Status:** Accepted
- **Date:** 2026-12-04
- **Decided by:** the coordinator, on assaf's standing delegation (2026-12-02), after the demo run of "spec to deployed tracked" in Docker (2026-12-03), where the plan and test-design steps each needed a retry because their agents went looking for `fb.sh` or a shell. It meets the core principles: the platform owns the engine, no words of the platform's own reach an agent, and the rule holds for every workflow.
- **Supersedes:** the part of ADR-0035 that had agents read a repository value with `bash .flowbench/bin/fb.sh config <name>`.

## Context

A target param (a repository setting, such as `test_command`) named as `{{name}}` in an agent's system text or a skill made the compiler append a line of its own to that file: "`name` differs per repository (…): print it with `bash .flowbench/bin/fb.sh config name`." That line is the platform's word in the agent's definition, and it sends the agent to a run kit it may not be able to reach: an agent whose tools hold no Bash cannot run it at all, so it searches for the file or a shell and ends its turn without its output. The authoring reference, the MCP field help and the C4 message taught authors to write the same command into agent text.

A setting named in a step's task already worked differently: the brief keeps it as `{param:name}` and the engine fills in its value. But the app's launcher passed the engine only the settings the person had just typed in the Run dialog, not those `.flowbench/config.env` already held, so a step whose task named a set value halted with "not set for this repository".

## Decision

Pure substitution: the engine puts a value only where the workflow's own text names the setting, and adds nothing around it.

1. **The compiler writes no command and no line of its own into an agent's files.** A target param the author wrote as `{{name}}` in an agent's system text, a rule or a skill becomes `{param:name}` at that very place, and nothing else changes.
2. **The plan names those files.** An agent step's plan carries `fills`: the dressed paths, for every target, of the files its agent reads that name a setting (its definition, the rules on its agent, the skills of its agent and of the step). Its `brief.params` declares those settings, so a missing required one halts the step before its turn. The brief's text is unchanged: no setting is added to the first message.
3. **The worker fills them where the agent works, before each turn.** The turn effect carries `fill: {files, params}` (plain values only: a secret never goes to disk and stays a placeholder). The worker replaces each `{param:name}` with its value in those files in the run checkout or the worktree, and marks them skip-worktree, so no commit of the run takes them and the run's branch keeps the harness as dressed. A file a target did not emit is skipped.
4. **A run starts with every setting the workflow uses, as config.env holds it**, plus those the person just gave. A continued run keeps its old values under the current ones.
5. **F26** (an error since ADR-0042): text an agent reads (its system text, rules, skills, a step's task and done-when) that tells it to run `fb.sh`. The platform cannot substitute a command the author wrote, so it says so; the author rewrites it (a setting as `{{name}}`, a run file by the path the workflow gives it). Scripts still read settings with `bash .flowbench/bin/fb.sh config <name>` (ADR-0035's run kit), unchanged.

## Consequences

- An agent never needs Bash, a file of the harness or the run kit to know a setting's value.
- The harness as dressed is the same for every repository; the values exist only in the run's own checkout and worktrees, and the run's log records them (RunStarted params).
- Scripts get the run's own facts from `run.env` (ADR-0035 §4), never from the prompt: `base` is the commit id the run is pinned to, and `base_ref` (2026-12-04) is the branch it was taken from. Before `base_ref`, a script that compared `base` with a branch name (`case "$base" in main|origin/main`) refused every engine run, because the engine pins `base` to a commit id. Compare `base_ref`, or ask git whether the target contains `base`.
- A workflow already published with `fb.sh` in agent text shows F26 until its author rewrites the text as `{{name}}`. The platform does not rewrite it: the workflow is the author's.

## Alternatives considered

- **Give every agent that names a setting the Bash tool and the fb.sh allow rule**: adds tools the definition did not give, and keeps the platform's command in the prompt.
- **List the values in the brief under a heading of ours**: words of the platform's own in the first message (ADR-0016, ADR-0038).
- **Fill values into the agent files at dress time**: the files would differ per repository and change when config.env changes, so every edit to a setting would need a re-dress and a commit.
- **Tell agents to read `.flowbench/config.env`**: still a platform path in the prompt, and still needs a tool the agent may not have.
