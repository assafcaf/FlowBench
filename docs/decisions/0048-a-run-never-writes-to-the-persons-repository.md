# ADR-0048: A run never writes to the person's repository; the engine lays the harness down on the run's own branch

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decided by:** the tech-lead thread, in assaf's name (2026-12-06), after the install and QA findings.
- **Amends:** ADR-0033 and ADR-0031 (the Run dialog dresses and commits before starting). ADR-0014's dress plan is reused as it is.

## Context

Pressing Run today dresses the person's repository, commits the harness onto their branch, and only then asks the engine to start. That one choice produces a family of bugs:

- a run that cannot start (no sign-in, missing server) has already committed files into the person's repository (install #1);
- the dialog offers fixes that change the person's repository: init, stash, switch branch, and a one-click undress of another project's harness (QA #1, QA #2);
- file-mode and line-ending noise on a Windows mount forces commits before a run (install #6);
- an empty workflow still offers "Dress, commit and run" (QA #7);
- two projects fight over one repository's dressed files.

The platform owns the infrastructure; the person owns their repository. Writing to it is a side effect nobody asked for when they pressed Run.

## Decision

1. **A run is a pinned version, a repository and a base commit.** Nothing else about the person's working tree matters: uncommitted changes are not part of a run, and the dialog says so ("Runs from main @ 3f2a1c0; your uncommitted changes are not included").
2. **The engine dresses the run, not the repository, and the harness never enters the run's history.** After it makes the run's checkout from the base commit, it applies the compiler's dress plan (ADR-0014), with the engine target (ADR-0047), as an overlay: in the checkout and in every worktree it makes, new harness files are excluded through the engine's own clone's exclude file, and tracked files the dress changes or removes are marked skip-worktree. So no commit, by the engine or by the workflow, can take the harness: a branch, merge or pull request the workflow makes from the run carries only the run's work, never FlowBench's files. The dress is recorded in `RunStarted` (its effects and hash), and the run page shows it.
3. **Preflight proves the run before anything is written anywhere**: the version compiles against this machine (ADR-0046), a dry dress plan of the base commit has no conflict with the repository's own files, and the start facts bind. The dialog's stages are Check → Start; Dress and Commit leave the dialog.
4. **The dialog changes nothing in the repository.** No init, stash, switch, undress. A folder that is not a usable repository says why and how to fix it outside the app. A worktree or submodule whose main repository is outside the folder is its own state ("can't run here"), never offered init.
5. **Installing a harness into a repository** (for people who run Claude Code by hand) is a separate, explicit action on the project: it makes a branch with the dressed files for the person to merge, and removing one lists the files and asks first.
6. **A run's results come back as its branch**: the engine mirrors the run branch into the person's repository as a ref under `flowbench/`. What the workflow leaves uncommitted at the end is reported on the run page as a fact with a "Commit to the run's branch" action for the person; the engine never commits on the workflow's behalf (runs (l)).
7. **A version with no steps is not runnable**: the validator reports it as an error for publish and run (a fresh draft in the editor still shows it as a neutral to-do).

## Consequences

- The whole "Dressed with another harness" class disappears: each run's harness lives on its own branch.
- The harness a run used is visible on the run page, from its `RunStarted`, and never in the repository's history.
- Repository scans need only branches and commits, not `git status`, so the dialog lists repositories at once (QA #6).
- Old runs that started from a dressed base keep working: the dress plan of an already-dressed base is empty.

## Alternatives considered

- **Keep dressing the person's branch, but only after preflight**: removes the half-written start, keeps every other bug in the list.
- **Commit the harness as the run branch's first commit**: simple and diffable, but every branch, merge or pull request the workflow makes from the run then carries FlowBench's files into the person's repository.

## Amendments

- **2026-12-06, the run's branch is the one ref a run adds (tech lead, after QA P8-1).** Item 6's mirror is not a write this ADR forbids: the person's working tree, their branches and their history are never touched, and the run's own `flowbench/` branch is added to their repository as a ref after every commit, integrate and work effect. A push the repository refuses halts the step with git's reason; it is never skipped in silence. Slice 1 of part 2 (the Run dialog's stages Compile → Check → Start through the Gateway's preflight) removes the last path that dressed and committed on the person's branch.
- **2026-12-06, "Commit to the run's branch" (tech lead, after QA P10-1).** An ended run that left work uncommitted shows the files (the engine's last `work` reading names them, engine/1.7) and a "Commit to the run's branch" button with a one-line message, prefilled from the last step that worked and editable. It is the person's `commitWork` through the Gateway, with that person as `by` in the log. The workspace commits the run's files in its checkout and mirrors the branch as after any git move; a turn is never running then (the command is refused before the run ends). The harness overlay is never staged: its new files are in the clone's `info/exclude` and its changed tracked files are skip-worktree, so neither `git status` nor `git add -A` sees them (`engine-server/test/laydown.test.ts`).
- **2026-12-06, the commit is a fact, its author the person (tech lead, after QA P11-1 and the PC check of #189).** A person's commit of an ended run's work never reopens the run: the engine asks a worker for it directly and records one `WorkCommitted` (engine/1.9) after `RunEnded`, carrying the checkout read again. The run's status has one derivation, `runStatus` in the engine core, which the engine API and the run view both use, and a run with a `RunEnded` anywhere in its log stays finished for the store too. As GitHub commits from its web page, the author is the person and the committer is `FlowBench <noreply@flowbench.invalid>`. The author is the one the source repository's own git settings name (`user.name` and `user.email`, read only), or else the one the person gives once on the run page; an address is never made up. The page draws the commit from its event over the run's stream, and prefills the message with the run's title.
- **2026-12-06, runnability is per entry (tech lead, after QA P13-1).** A run executes one entry, a started workflow, so the compiler judges each one: a started workflow with no step, beside another that has steps, is a warning (F34) and is left out of the plan's entries, and the version stays runnable at the others; with no started workflow that has steps the version is not runnable (F31). Whether a published version runs, and at which workflows, is the Registry's verdict from the compiler at publish: the web reads its problems and entries and never re-derives them (assumption K9).
- **2026-12-07, amendment 3: a run's commits never leave but by the engine's own mirror (tech lead, after QA P15-6).** In the grill run an agent found the person's GitHub repository through a tool server's token and ran `git push https://github.com/…` from the run's clone. It failed only because git in the engine had no credentials. That is now a guarantee by construction.
  - **The engine's clone can push nowhere.** It has no remotes: the person's repository is fetched by its path, and a clone made before loses its remotes on its next sync. It has `push.default=nothing` and an empty `credential.helper`, which clears every helper of a wider scope. It has `url.flowbench-no-push://.pushInsteadOf` with an empty prefix, which matches every push URL (https, http, ssh, git, scp-style `host:path` with or without a user, a local path) and rewrites it to a scheme git has no helper for. The run's checkout and its attempt worktrees share these settings.
  - **Agents and scripts run with `GIT_TERMINAL_PROMPT=0`,** so git never asks for a credential.
  - **The only way a run's commits leave is the mirror.** It is a fetch run in the person's repository from the clone's path, with no tags, no pruning, no `FETCH_HEAD` and no garbage collection, so it never pushes from the clone and bypasses those rewrites.
  - **What happens when an agent tries.** `git push <anything>` fails with git's own words ("'remote-flowbench-no-push' is not a git command"). The attempt is a fact in the log through the tool call already recorded. Nothing more: the engine does not police the agent's reasoning.
  - **This replaces ADR-0056 item 1's copy of the person's remotes.** A workflow script that pushes to `origin` no longer reaches it from a run. Publishing a run's work is the person's act, or the workflow's own through a tool server.
  - **Proven** in `engine-node/test/clone.test.ts`:
    - one test per URL form;
    - pushes by remote name, by path and from a worktree;
    - a clone made before loses its remotes;
    - the mirror still works and moves nothing else.
- **2026-12-07, amendment 4: Install harness (tech lead, part 2b).** A person who wants a version's harness in their repository, for Claude Code used directly, installs it; FlowBench still writes nothing to their working tree or to any branch of theirs.
  - **What is installed is the installable harness** (compiler-spec §2): its tool servers in `.mcp.json`, its own name and hash, never compared with the version's pin. The pin only proves the version (`install.reads`, `install.plan`).
  - **One commit of the person's on `flowbench/install-<project>-<workflow>-v<n>`,** by ids, made in the engine's clone and shown in their repository by the same mirror as a run's branch. The person is the author (as given, else their repository's git settings); FlowBench is the committer. They merge the branch when they want it.
  - **Again is nothing.** The install plans from the branch's head once it exists, so the same harness makes no commit (`made: false`); a branch that moved since it was read is a conflict.
  - **Bug n.** The lock names whose installed harness it is (`installed: {project, workflow, version}`). Another project's installed harness with the same name blocks the install instead of being taken for this one; another harness is never taken off by an install.
  - **Proven** in `compiler/test/install.test.ts`, `engine-node/test/install.test.ts`, `engine-server/test/laydown.test.ts` and `stack/test/install.test.ts`.
  - **Once merged, it is the person's.** An installed harness committed on a branch of theirs is their content from then on. A later run on that branch treats it like any other committed harness: the run's overlay replaces it in the run's checkout, out of git's sight, and never edits that commit.
