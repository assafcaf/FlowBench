# ADR-0049: A run's files live inside its checkout, so an agent sees one folder

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06), after real-agent runs on assaf's machine (runs (e)).
- **Supersedes:** the `files/` folder of ADR-0022 and item 2 of ADR-0035 (the link from the checkout to it). ADR-0038 (prompts as written) stays.

## Context

A run's files live in `<data>/runs/<run>/files`, reached from the checkout by a link and given to the agent as an extra allowed folder. Real agents saw that outside folder and its `runs/<run>` path, joined the workflow's `.work/runs/<run>/x.md` onto it, wrote to the wrong place, and the step halted "ended without writing x". The prompt was right; the agent's view of the disk was not. Two roots for one set of files is the flaw.

## Decision

- A run's files are a real folder at `<run checkout>/.work/runs/<run>/`. `.work/` is excluded by a self-ignoring `.work/.gitignore` holding `*`, written in the checkout and in every worktree when absent, so no commit takes it. (A linked worktree has no exclude file of its own; git reads only the clone's.)
- Each per-instance worktree gets a link `.work/runs/<run>` to the checkout's folder (a junction on Windows). A worktree agent sees the same relative path, which names the same files.
- An agent in the checkout gets no extra allowed folder. A worktree agent gets exactly one, `<run checkout>/.work/runs/<run>`, where its link resolves (its harness checks the resolved path), never the whole checkout.
- `RunStarted` records the layout version. Runs started on the old layout keep reading it; new runs use this one.

## Consequences

- An agent's working folder is the only one it needs to know.
- Proven by rerunning, with real agents on assaf's machine, the QA scenario that failed; a test checks that no agent session is given an extra folder for run files.

## Alternatives considered

- **Keep files outside and tell the agent where they are**: words of the platform's own in the prompt (against the no-injection rule).
- **Absolute paths in prompts**: machine paths in every prompt (rejected in ADR-0038).
