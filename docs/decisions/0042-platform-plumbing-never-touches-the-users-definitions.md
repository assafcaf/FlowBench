# ADR-0042: Platform plumbing never touches the user's definitions

- **Status:** Accepted
- **Date:** 2026-12-04
- **Decided by:** assaf (2026-12-04: "we need to understand what is the separation between the platform plumbing and the user's desire and make sure they NEVER crash"; "we must deterministically verify this … and make a compilation error"), worked out by the coordinator on his standing delegation.
- **Builds on:** ADR-0035 (the run kit), ADR-0038 (prompts pass as written), ADR-0041 (settings filled in by the engine).

## Context

In a run of "spec to deployed tracked" on WorkoutTracker (2026-12-04), six agents whose tools are Read, Grep, Glob and Write, with no Bash by design, each stopped. Two rules that reach every agent told them to run the platform's own run kit: one proved the branch with `bash .flowbench/bin/fb.sh script … no-main-branch` and waited for `SCRIPT OK`, and the other said to open run files only through `fb.sh path` and `fb.sh put`. The rules were the user's, in the user's Library. But they did not state what the user wanted. They spelled out how the old local app's protocol proved it, and that protocol is the platform's. Nothing at compile time compared what an agent is told with what it can do, so the mismatch showed up only mid-run.

At the same time, the compiler added permissions of its own to every harness, which nobody had asked for: `Bash(bash .flowbench/bin/fb.sh *)`, `Bash(git branch --show-current)` and `Bash(git merge *)`. These were left over from the dressed-repo engine.

The same mistake ran both ways. The platform's plumbing leaked into the user's text, and the platform's needs widened the user's permissions.

## Decision

**Two layers that never mix.**

- **The user owns intent:** agents and their tools and permissions, rules as worded, skills, steps, connections, gates, plugins and settings. What an agent is told is only this.
- **The platform owns plumbing:** where run files live, settings values, running scripts and checks, commits, branches and merges, state, and the run kit. The engine does all of it itself. It does so without a grant from the user's definitions and without words in an agent's prompt.

**Each plumbing need, its owner, and how it stays clear of the user's definitions:**

| Need | Owner | How |
|---|---|---|
| Repository settings (target params) | engine | `{param:name}` stays where the author wrote `{{name}}`. The worker fills the value into the agent's own files before the turn, and those files are kept out of the run's commits (ADR-0041). |
| Run files (`.work/runs/<run>/…`) | engine | A link in the run checkout and in every worktree of the run, the engine's own and any the workflow makes inside the run's folders (linked before and after each agent turn; run files written there before the link are moved in, never overwriting), plus the run's files folder as a read directory (ADR-0035, ADR-0038). The agent uses the path its step names, with its own Read and Write. It needs no fb.sh and no Bash. |
| Proving a rule (a check script) | engine | The rule's `check` field. The engine runs it after the turn and sends its output back. The agent is never told to run it. |
| Output validators | engine | Run after the turn (`brief.checks`). |
| Commits, worktrees, merging branches | engine | `commit`, `worktree`, `save` and `integrate` effects. A merge conflict halts and names the branch for the person. Agents need no git. |
| Asking the person | workflow | The step's own `canAskHuman`: the agent writes the question file the brief names, with its own Write. |
| Tools a step's design implies (SendMessage for messages and peers, Skill for extra skills, a need's MCP tools) | compiler | Added to a tool list only as the consequence of the user's own connections, recorded as a compiler origin. Never added against a tool the agent denies (F27). |
| Keeping agents off the harness files the engine runs | compiler | The one rule of the platform's own: deny `Edit`/`Write` on `.flowbench/**`. It narrows, never widens, and no workflow asks an agent to edit its harness. |

**The platform grants itself nothing.** The compiler no longer adds `fb.sh`, `git branch` or `git merge` allow rules. Every allow rule in a harness is one an agent of the workflow declares.

**Deterministic compile checks for a crossing.** Both are errors, so a version with one publishes as not runnable (decision 2026-12-02) and never starts a run that would stop on it:

- **F26: plumbing in the user's text.** Text an agent reads (its system text, rules, skills, a step's task and done-when) that names the run kit (`fb.sh`, `.flowbench/bin/`, `SCRIPT OK`). The fix is intent in the text and the proof in the rule's `check` field.
- **F27: the user's text against the user's tools.** A command written as code (an inline span whose first word is a command or a `.sh` script, or a fenced shell block) for an agent with no Bash. A sentence that forbids the command ("never run `git push`") demands nothing. Outputs or a question for the person with no way to write a file: Write or Edit outside a read-only workspace, or Bash. Extra skills when the agent denies Skill, and peers when it denies SendMessage.

**When plumbing cannot happen without crossing a declaration**, the compiler says so as a warning with the consequence. It never overrides in silence. No such case is left after this decision: every need in the table is met without a grant.

**At run time** the engine halts only on the workflow's own logic: a failed check, an exhausted loop, a gate, a conflict. A failure of the platform's own plumbing is a named platform fault, never a question for the person.

## Consequences

- The project imported from the old local app ("spec to deployed tracked") fails F26 on its `no-main-push` and `run-files` rules until they say intent only: "never commit to the default branch", with `check: no-main-branch`; "read and write run files by the paths your step names". The platform does not rewrite the user's rules. The editor and the Assistant show the error and its fix.
- `examples/pad-like` already follows the model: its `no-main-push` is intent plus a `check`. `examples/dogfood/feature.workflow.json` had a read-only researcher with no way to write its report (F27). It now has Write.
- Harnesses lose three allow rules. A workflow whose agents still run fb.sh by hand gets F26, and before that fix it would have been asked for permission rather than allowed in silence.

## Alternatives considered

- **Warn instead of erroring**: the run would still stop mid-way, which is what assaf asked to end.
- **Give agents Bash when their rules need it**: overrides the user's tool list for the platform's sake.
- **Rewrite imported rules automatically**: edits the user's definitions silently. The compile error points at them instead.
