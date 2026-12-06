# ADR-0056: The engine applies a dress's effects; the Gateway asks the Compiler for them

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06), when ADR-0048 was built.
- **Builds on:** ADR-0048 (a run never writes the person's repository), ADR-0014 (the dress plan), ADR-0004 (the Compiler runs in the Gateway's process), ADR-0024 (the Gateway), ADR-0055 (readers accept newer minor versions).

## Context

ADR-0048 moves the dress from the person's repository to the run's own branch, laid down by the engine. The dress plan is the Compiler's (ADR-0014). The engine must not import the Compiler: it would couple the engine's release to the compiler core's, and a remote engine (ADR-0032) would need the core on every machine. The Gateway already runs the Compiler in-process (ADR-0004) and already reaches the engine.

Before this change the engine also worked in a worktree of the person's repository, so even a run that only read wrote `.git/worktrees/`, refs and the index lock of the person's repository.

## Decision

1. **The engine keeps its own clone** of each repository, bare, at `<engine data>/clones/<repo>.git`. At every read and start it fetches the person's branches into its own branches and their tags, never with `--prune`, and keeps the person's `flowbench/` branches apart (under `refs/source/flowbench/`) so a fetch never moves a run's branch back. It copies the person's remotes (fetch and push addresses) and their user name and e-mail, so a workflow script that pushes to `origin` or names the base branch works as it did.
2. **The Gateway plans, the engine applies.**
   1. `POST /v1/repos/read` (engine-api/1.7): the engine fetches, then answers the lock files, the base-copy folders and the paths asked, at a branch or commit, read from git objects (never a working tree).
   2. The Gateway asks the Compiler `dress.reads`, reads those paths, then `dress.plan`, pinned to the harness hash the version was published with (finding F3).
   3. A base that holds another harness (`dress.plan` blocks, a lock is there): the Gateway asks `undress.plan`, overlays its effects on the snapshot in memory, and plans the dress again. Both go into the one first commit, whose message names the harness taken off.
   4. A file of the person's where the harness writes its own is a conflict: the start is refused naming it, unless the person chose `replace` for this run (the harness's version on the run branch; theirs stays on their branch).
   5. `StartRun.dress = {effects, hash, message}`, with `hash` = SHA-256 over the effects' canonical JSON.
3. **The engine lays the dress down before RunStarted.** It makes the run's checkout from its clone at the base, refuses effects whose hash does not match or that reach `.git`, `..`, an absolute path or through a link, applies them, and commits them as the run branch's first commit. A run continued on a new version gets the old run's work merged after the dress: only what it did since its own first commit (a three-way merge on that commit), so the old harness never meets the new one. `RunStarted.place.start` names that commit (a caller may not set it) and `RunStarted.dress = {hash, effects}` records what was laid down. Commits and dirty files of a run are counted from `start`.
4. **The run branch must be under `flowbench/`.** The engine mirrors it to the person's repository (`git push --force` of `flowbench/<x>` only) after the laydown and after every commit, integrate and work effect. A cleared run deletes its mirror. Nothing else of the person's repository is written.
5. **Preflight is admission.** `POST /v1/check` (engine-api/1.7) answers the engine's own admission reasons for a plan on a repository with its bindings, and the Gateway's `POST /v1/runs/preflight` (gateway/1.5) returns them with the planned dress (files by action, conflicts, blockers, the harness replaced). A start runs the same checks again.
6. **The engine never commits for the workflow.** What a run leaves uncommitted is reported. The engine's `commitWork {message, key}` command, valid only after the run ended with dirty files, is the person's "Commit to the run's branch": it asks the workspace to commit and read the branch again.
7. **Runs started before this change** (no `place.start`) keep working in a worktree of the person's repository and are not mirrored.

## Consequences

- The engine has no dependency on the Compiler; the Compiler keeps nothing; the person's repository is only read, plus `flowbench/` branches.
- Every run's harness is the first commit of its branch: visible and diffable.
- The engine's volume holds a clone per repository (the size of the repository's history, once).
- A remote engine (ADR-0032) works the same way: everything the Gateway learns about the repository comes through the engine's API.
- Pushing to the person's repository from the engine's clone needs the clone's identity and remotes to stay in step; they are copied at every fetch.

## Alternatives considered

- **The engine runs the Compiler** (the first plan): simplest wire, but it couples the engine's release to the compiler core and puts the core on every engine machine.
- **The Gateway writes the dress into the run checkout**: the Gateway would need the engine's file system; a remote engine has none to share.
- **Keep the engine's worktrees in the person's repository**: every run writes the person's `.git` (worktree records, refs, locks), and a bad run can leave it half-locked.
- **Mirror every branch, or prune**: a person's deleted branch, or a fetch while a run is working, could move or drop a run's branch.
