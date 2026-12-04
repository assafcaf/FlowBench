# ADR-0040: Agents get repository settings from the engine, never from fb.sh

- **Status:** Accepted
- **Date:** 2026-12-04
- **Decided by:** the coordinator, on assaf's standing delegation (2026-12-02), after the demo run of "spec to deployed tracked" in Docker (2026-12-03), where the plan and test-design steps each needed a retry because their agents went looking for `fb.sh` or a shell. It meets the core principles: the platform owns the engine, no words of the platform's own reach an agent, and the rule holds for every workflow.
- **Supersedes:** the part of ADR-0035 that had agents read a repository value with `bash .flowbench/bin/fb.sh config <name>`.

## Context

A target param (a repository setting, such as `test_command`) named as `{{name}}` in an agent's system text or a skill made the compiler append a line of its own to that file: "`name` differs per repository (…): print it with `bash .flowbench/bin/fb.sh config name`." That line is the platform's word in the agent's definition, and it sends the agent to a run kit it may not be able to reach: an agent whose tools hold no Bash cannot run it at all, so it searches for the file or a shell and ends its turn without its output. The authoring reference, the MCP field help and the C4 message taught authors to write the same command into agent text.

A setting named in a step's task already worked differently: the brief keeps it as `{param:name}` and the engine fills in its value. But the app's launcher passed the engine only the settings the person had just typed in the Run dialog, not those `.flowbench/config.env` already held, so a step whose task named a set value halted with "not set for this repository".

## Decision

1. **The compiler writes no command into an agent's definition.** A target param in an agent's system text, a rule or a skill stays its name (`` `test_command` ``) in that file.
2. **The brief carries the value.** An agent step whose agent, the agent's rules or the skills of the agent or the step name settings gets a `Repository settings:` section in its brief, one line per setting, `- name: {param:name}` (an optional one says it may be empty), and declares them in `brief.params`. The engine fills them in as it does in the task, and halts the step before a required one is missing.
3. **A run starts with every setting the workflow uses, as config.env holds it**, plus those the person just gave. A continued run keeps its old values under the current ones.
4. **Warning F26**: text an agent reads (its system text, rules, skills, a step's task and done-when) that tells it to run `fb.sh`. Scripts still read settings with `bash .flowbench/bin/fb.sh config <name>` (ADR-0035's run kit), so nothing changes for them.

## Consequences

- An agent never needs Bash, a file of the harness or the run kit to know a setting's value.
- Agent and skill files are the same for every repository; only the brief differs, and the run's log records the values the engine filled in.
- A workflow already published with `fb.sh` in agent text shows F26 until its author rewrites the text as `{{name}}`. The platform does not rewrite it: the workflow is the author's.

## Alternatives considered

- **Give every agent that names a setting the Bash tool and the fb.sh allow rule**: adds tools the definition did not give, and keeps the platform's command in the prompt.
- **Fill values into the agent files at dress time**: the files would differ per repository and change when config.env changes, so every edit to a setting would need a re-dress and a commit.
- **Tell agents to read `.flowbench/config.env`**: still a platform path in the prompt, and still needs a tool the agent may not have.
