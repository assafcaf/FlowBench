# ADR-0038: Agent prompts name run files as the workflow wrote them

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** the coordinator, on assaf's standing delegation (2026-12-02). It meets the core principles: the engine executes exactly what the workflow defines, and no words or paths of the platform's own enter an agent's prompt.
- **Supersedes:** item 5 of ADR-0035, and the part of ADR-0022 that rewrote run paths in prompts.

## Context

ADR-0022 moved a run's files out of the checkout and rewrote `.work/runs/<run>/…` in every brief and every message to an agent to a path relative to where the agent works (`../files/plan.md`). ADR-0035 stopped that rewrite for scripts and made `.work/runs/<run>` a link to the run's files in the run checkout and in every worktree, but kept it for agent prompts. So the agent still read paths the workflow never wrote: a path that leaks the engine's folder layout into the prompt, differs from what the harness's own files and `fb.sh path` say, and changes with where the agent works.

## Decision

- A turn's brief and the person's words go to the agent exactly as the engine wrote them. A run path stays `.work/runs/<run>/…`, and the link (ADR-0035) makes it name the run's files from the checkout and from any worktree.
- `Workspace.atRunFiles` is removed. Nothing in the engine rewrites text that an agent or a script reads.

## Consequences

- The prompt an agent gets is the brief the compiler wrote, with the engine's own fills only (the run id and params as the plan says). The same text names the same file from every folder.
- An agent's own tools (Read, Write, Bash) follow the link, and the run's files folder stays among the agent's readable folders (W13).
- A run checkout that lacks the link cannot reach its files by the brief's paths. The worker puts the link in place before the run's first effect and in every worktree it makes, and fails the effect when it cannot.

## Alternatives considered

- **Keep the relative rewrite** (ADR-0035 item 5): it works, but it is the platform changing the workflow's words, and the path differs between the checkout and a worktree.
- **Absolute paths**: they put the engine machine's folders into every prompt and differ per machine.
