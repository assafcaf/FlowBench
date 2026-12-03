# ADR-0022: A run works in a folder the engine owns, never in the person's checkout

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** the independent reviewer, on assaf's standing delegation, 2026-12-03. It meets the core principles: the run never touches the person's own checkout; run paths are rewritten to the same file relative to where the agent works, adding no words of the platform's own.

## Context

The studio's runs wrote `.work/runs/<run>/` and worktrees into the person's own clone, so a run could collide with the person's edits and leave files behind (W1, W16). The platform owns the infrastructure; the workflow owns what is done in it.

## Decision

- For each run the engine makes `<DATA_DIR>/runs/<run>/` with `files/` (what the plan calls run files), `checkout/` (a git worktree of the configured clone, on the run's branch, made from its base commit) and `wt/` (per-instance worktrees).
- The clone is named by repository in `FLOWBENCH_ENGINE_REPOS`; a start for a repository the engine has no clone of is refused.
- A run path the workflow writes as `.work/runs/<run>/…` is rewritten, in prompts and script arguments, to a path relative to where the agent or script works. No absolute path enters a prompt.
- Another run's files are refused.

## Consequences

- The person's clone keeps its branch and gains nothing but the run's branch ref.
- A run folder survives an engine restart; reopening finds the checkout on its branch, or refuses one moved to another branch or commit.
- Deleting old run folders is a retention job (not built yet).

## Alternatives considered

- **Keep writing in the person's checkout**: simplest, but the run and the person share one working tree.
- **A full clone per run**: isolated, but copies the whole history each time; a worktree shares objects.
