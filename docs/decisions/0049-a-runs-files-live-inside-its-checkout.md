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

## Amendment 1 (2026-12-06): layout 3, an opaque run folder

**Principle: no absolute path an agent sees shares a segment with a plan path.**

- **Why.** Layout 2 was still not enough. The fidelity-triage rerun on assaf's machine failed: a nested-workflow fixer ran in the run checkout, `<data>/runs/<run>/checkout`, with no extra folder, and still wrote `<data>/runs/<run>/copies/N/fix.md`. The agent took the `runs/<run>` in its own working folder for the `.work/runs/<run>/` of the plan path and joined the rest onto it. Any segment the two paths share invites that join.
- **Layout 3.** A run lives in `<data>/places/<id>/`, where `<id>` is the first 12 hex digits of the SHA-256 of the run id. The folder name has no `runs` and no run id, so the checkout (`…/places/<id>/checkout`), the worktrees (`…/places/<id>/wt/…`) and the run's files (`…/checkout/.work/runs/<run>`) share no segment with `.work/runs/<run>/…` before the `.work`. `RunStarted.layout` is 3 for new runs; runs started on layout 2 or none keep their folders (`<data>/runs/<run>/`). `layout` is must-understand (ADR-0055 item 1): a reader that meets a layout it does not know refuses the run ("This run was started by a newer engine (layout N): update FlowBench.") and never looks for it in the folder of a layout it does know.
- **Proven before every turn.** Before an agent turn, the engine checks that the agent's working folder and every allowed folder lie inside the run's checkout or worktrees (`proveAgentFolders`). If one does not, that is a platform fault: the turn is not run and the step halts naming the folder.
- **Operators still find a run.** The engine's run summary names the run's folder (`folder`, `engine-api/1.10`). The Gateway passes it on, and the run page's details show it. When a restarted engine picks a run up, it logs `Run <run> goes on in <folder>`.
- **Proven by tests.**
  - The fidelity UI scenarios cover a single step (split), a worktree instance (release) and a nested copy (triage). Each checks that no folder any agent session was given carries `runs` or the run id before `.work/runs/` (`expectNoSharedSegment`).
  - `workspace.test.ts` checks the layout-3 name.
  - `agent.test.ts` checks the assertion.
- **Not taken: copy in, collect out** (run agents in a scratch folder and copy files back). It adds a second copy of the run's files and a step that can lose work. An opaque name removes the cause.
- **Contract bumps (ADR-0055).** `engine/1.3` (layout 3, `layout` must-understand), `worker/1.3`, `engine-api/1.10` (`folder`), `gateway/1.8` (it embeds the summary).

## Alternatives considered

- **Keep files outside and tell the agent where they are**: words of the platform's own in the prompt (against the no-injection rule).
- **Absolute paths in prompts**: machine paths in every prompt (rejected in ADR-0038).
