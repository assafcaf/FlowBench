# ADR-0056: The engine lays a run's harness over its checkout; the Gateway asks the Compiler for it

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06), when ADR-0048 was built; amended the same day (the harness is an overlay that never enters history, ADR-0048 item 2 as amended in #146).
- **Builds on:** ADR-0048 (a run never writes the person's repository), ADR-0014 (the dress plan), ADR-0004 (the Compiler runs in the Gateway's process), ADR-0024 (the Gateway), ADR-0055 (readers accept newer minor versions).

## Context

ADR-0048 moves the dress out of the person's repository and into the run, applied by the engine. The dress plan is the Compiler's (ADR-0014). The engine must not import the Compiler: it would couple the engine's release to the compiler core's, and a remote engine (ADR-0032) would need the core on every machine. The Gateway already runs the Compiler in-process (ADR-0004) and already reaches the engine.

Before this change the engine also worked in a worktree of the person's repository, so even a run that only read wrote `.git/worktrees/`, refs and the index lock of the person's repository.

A first version committed the dress as the run branch's first commit. Then every branch, merge or pull request a workflow made from the run carried FlowBench's harness into the person's repository by another route, and continuing a run on a new version needed a three-way merge to keep the old harness out. The harness is the platform's plumbing, not the run's work: it must never enter any history.

## Decision

1. **The engine keeps its own clone** of each repository, bare, at `<engine data>/clones/<repo>.git`. At every read and start it fetches the person's branches into its own branches and their tags, never with `--prune`, and keeps the person's `flowbench/` branches apart (under `refs/source/flowbench/`) so a fetch never moves a run's branch back. It copies their user name and e-mail, so a commit in a run is by whom it would be. (Of their remotes it copies only `origin`, without any sign-in its URL carries: since ADR-0048 amendment 5 a run may push there with the credential the person granted in the Run dialog, and with no other. The run's branch still reaches their repository only by the engine's own mirror.)
2. **The Gateway plans, the engine applies.**
   1. `POST /v1/repos/read` (engine-api/1.11): the engine fetches, then answers the lock files, the base-copy folders and the paths asked, at a branch or commit, read from git objects (never a working tree).
   2. The Gateway asks the Compiler `dress.reads`, reads those paths, then `dress.plan`, pinned to the harness hash the version was published with (finding F3).
   3. A base that holds another harness (`dress.plan` blocks, a lock is there): the Gateway asks `undress.plan`, overlays its effects on the snapshot in memory, and plans the dress again. The undress's effects and the dress's go into the one overlay.
   4. A file of the person's where the harness writes its own is a conflict: the start is refused naming it, unless the person chose `replace` for this run (the run works on the harness's version; theirs stays in every history).
   5. `StartRun.dress = {effects, hash}`, with `hash` = SHA-256 over the effects' canonical JSON.
3. **The harness is an overlay, never committed.** Before RunStarted the engine makes the run's checkout from its clone at the base, refuses effects whose hash does not match or that reach `.git`, `..`, an absolute path or through a link, and applies them. It applies them again in every worktree it makes from the checkout. Then it hides them from git:
   - a file the dress adds is named in the clone's own `info/exclude` (the engine's clone, so every worktree of it), as is `/.work/` (the run's files);
   - a tracked file the dress changes or removes (an undress of another harness included) is marked `skip-worktree` in that worktree's index.

   So no `git add -A`, the engine's (W3) or a workflow's, ever stages the harness. The run branch starts at the base, and the run's commits are counted from the base. `RunStarted.dress = {hash, effects}` records what was laid; the engine keeps the effects at `<engine data>/overlays/<hash>.json` so a checkout or worktree made later (a restart) gets the same overlay.
4. **The run branch must be under `flowbench/`.** The engine mirrors it to the person's repository (`git push --force` of `flowbench/<x>` only) at the start and after every commit, integrate and work effect. A cleared run deletes its mirror. Nothing else of the person's repository is written.
5. **Preflight is admission.** `POST /v1/check` (engine-api/1.11) answers the engine's own admission reasons for a plan on a repository with its bindings. The Gateway's `POST /v1/runs/preflight` (gateway/1.5) returns them with the planned dress: files by action, conflicts, blockers, and the harness replaced. A start runs the same checks again.
6. **The engine never commits for the workflow.** What a run leaves uncommitted is reported. The engine's `commitWork {message, key}` command, valid only after the run ended with dirty files, is the person's "Commit to the run's branch": it asks the workspace to commit and read the branch again. The overlay is never part of it.
7. **A run that continues another starts from that run's work.** Its `place.base` is the old run's branch head (`continues.commit`; the engine refuses another), and the new version's harness is laid over it like any run's. No merge is needed, because neither version's harness is in history.
8. **Runs started before this change** (RunStarted without `dress`) keep working in a worktree of the person's repository and are not mirrored.

## Consequences

- The engine has no dependency on the Compiler; the Compiler keeps nothing; the person's repository is only read, plus `flowbench/` branches.
- No branch, merge or pull request made from a run carries the harness. What a run commits is only its work.
- The harness a run used is recorded by hash (`RunStarted.dress`) and kept in the engine's data by that hash; the run page shows it from there.
- The engine's volume holds a clone per repository (the size of the repository's history, once) and each distinct harness's effects, once.
- The clone's exclude file accumulates the paths of every harness laid over it. A workflow that creates a file at such a path itself, in another run, would not see it staged by `git add -A`; it can still `git add -f` it.
- A remote engine (ADR-0032) works the same way: everything the Gateway learns about the repository comes through the engine's API.

### Known limits

A tracked file the harness changes is skip-worktree in the run's index, so git sees no change to it and keeps the harness's version out of every commit. Git commands inside a run that move between commits can still meet it:
- `git stash` says there is nothing to save, because git does not see the harness's change.
- `git checkout <branch>` or `git switch` to a commit where that file differs stops with "Your local changes to the following files would be overwritten by checkout", naming the file.

A workflow step that switches branches in its checkout gets git's own error. The engine reports it as the step's failure, in git's words. It never repairs it: it does not clear the flag, does not stash, and does not drop the harness. The person sees what happened and changes the step, for example to work in a worktree or on a new branch made from the run's HEAD.

## Alternatives considered

- **The engine runs the Compiler** (the first plan): simplest wire, but it couples the engine's release to the compiler core and puts the core on every engine machine.
- **The Gateway writes the dress into the run checkout**: the Gateway would need the engine's file system; a remote engine has none to share.
- **Commit the dress as the run branch's first commit** (the first version of this ADR): visible and diffable, but every branch or pull request a workflow makes from the run carries the harness into the person's repository, and a continue across versions must merge around two harnesses.
- **Keep the engine's worktrees in the person's repository**: every run writes the person's `.git` (worktree records, refs, locks), and a bad run can leave it half-locked.
- **Mirror every branch, or prune**: a person's deleted branch, or a fetch while a run is working, could move or drop a run's branch.
