# Change 1 (retry 1, design-2) · Studio launch server

Builds item 1 of design-2's tasks: run a workflow from the workflow. The server compiles the saved version, checks the repo, dresses it, commits, preflights and starts the run. Interfaces follow design-2 §4.1 and §4.2 verbatim.

## What changed (packages/studio)

- **`src/runs/launch.ts` (new)** has `createLauncher(runs)` with `plan(body)` and `launch(body)`.
  - **Plan** (`POST /runs/launch/plan`, body `{project, workflow, version, doc, folder}`) writes nothing. It answers `{ok:true, plan}`, even when a stage fails. A malformed body gets 400.
  - **The six stages:**
    1. **Compile** runs `validate`, requires the `claude` target, then `compile(doc, {kit: KIT, compilerVersion: '0.1.0', targets: resolveTargets(doc)…})`.
    2. **Check** requires: the folder is in readDirs, the folder is not busy, a git repo, a branch, and no other harness in the lock. It fails on any dirty path, with one exception: if the lock has this hash and every dirty path is lock-owned, those paths go to Commit.
    3. **Dress** is skipped if the lock has this hash and `planIsNoop`. Otherwise it calls `planDress(tree, snap, {set: target param defaults})`, never with force or allowDirty. A conflict or a blocker fails it, with `link:'dress'`.
    4. **Commit** uses the message `Dress with <name> <version> (#<hash8>)`.
    5. **Preflight.**
    6. **Start.** It fails here, in words, when the chosen agent is not Claude Code.
  - **Stage states in a plan:** Compile and Check are `done`. Dress and Commit are `skip` or `todo`. Preflight and Start are `todo`. Every stage after a failed one is `todo` with empty text.
  - **Token:** sha256 over tree hash, folder, HEAD, dirty paths, the dress steps' actions, and ok. The plan is kept 10 min under it.
  - **Launch** (`POST /runs/launch`, body `{token, inputs, command?}`):
    - It plans again. An unknown or expired token gets 409. A changed token gets 409 "The repo changed since you looked. Look again." with the new `plan`.
    - It checks the command and the inputs before writing anything.
    - It holds the folder, then runs `applyPlan`. It commits with `git add -A -- <paths>` and `git commit -- <paths>`, taking only the candidate paths that git shows as changed.
    - It runs `fb.sh preflight`, which must end in `PREFLIGHT OK`, then `start()` with `{preflighted, held, project, version, harnessHash}`, so preflight runs once.
    - It sends `{type:'launch', token, step}` on the stream for every stage change, in stage order.
    - It answers `{ok:true, rid}`, or `{ok:false, error, steps}` with status 200 when a stage fails. A git identity error gets the fix "Set `git user.name` and `user.email`…".
- **`src/runs/git.ts` (new)** has `gitInfo` (repo, branch, HEAD, dirty) and `commitPaths`.
- **`types.ts`:**
  - `StepRow.outputs` is new.
  - `RunSummary` gains `project?`, `workflowId`, `version?` and `harnessHash?`.
  - `RunRecord` gains `project?`, `version?` and `harnessHash?`.
  - `FolderInfo` moved here from manager.ts and gains `recent?`, `git` and `harness.hash`.
  - New types: `LaunchStage`, `StageState`, `LaunchStep`, `LaunchPlan`, and the `launch` RunEvent.
- **`manager.ts`:**
  - `folders(project?)` lists recent repos first, then adds git info and the lock hash.
  - `list(project?)` returns that project's runs plus the runs with no project.
  - `start(…, launch?)` takes `LaunchMeta`.
  - New on the manager: `known`, `hold`, `isBusy`, `broadcast`, `recents`, `agent`, `fb`, and the `lockHarness` helper.
  - The summary carries `project`, `workflowId`, `version` and `harnessHash`.
- **`derive.ts`:** `stepRows(…, runId)` fills `outputs` from the manifest output paths, with `{run}` replaced.
- **`config.ts`:**
  - `recent(project)` and `addRecent(project, path)` keep `runs.recent[project]` in config.json, newest first, at most 5.
  - `save` now keeps the `runs` key.
- **`routes.ts`:** adds `?project=` on `GET /runs` and `GET /runs/folders`, plus the two launch POSTs. Those POSTs pass `crossSite`, and a 409 can carry `plan`.
- **`http.ts`:** wires the launcher; `HandlerOptions.launcher` is optional. **`index.ts`:** new exports.
- **`package.json`:** adds `@flowbench/core` and `@flowbench/kit`. `package-lock.json` changes only by the two studio dependency lines.
- **`docs/04-architecture.md` §11.4:** new `launch.ts` and `git.ts` rows, plus a paragraph on project scope and recents.

## Readings taken (smallest safe)

- **`plan.files`:** these are the dress's own file steps (create, update, merge, delete). `commit.paths` also lists the dress's base copies (`.flowbench/base/…`) and `.flowbench/lock.json`, because without them preflight and run-start would see a dirty tree. The dialog can show `files` and fold the rest.
- **Recovery after a failed commit:** "lock-owned" means the lock's files, its merges, `.gitignore` when the lock added lines, base copies and the lock itself.
- **Stage failure on launch:** answered with HTTP 200 and `{ok:false, error, steps}`. Only a token mismatch or an expired plan gets 409.

## Tests

- **`test/launch.test.ts` (new, 8 tests):** temp git repos with the real compiler, kit, dresser and `fb.sh preflight`, a fake run-start, and an in-process ACP agent.
  - A clean plan gives six stages, `new`, the files and the commit message, and nothing is written.
  - A dirty file, a non-git folder, a detached HEAD, a folder outside readDirs and an invalid doc each fail their stage with its fix, and git status is unchanged.
  - Bad bodies throw.
  - The launch commit holds exactly `commit.paths`, with the message. Preflight runs once. `launch` events arrive in stage order.
  - The summary has `project`, `workflowId`, `version` and `harnessHash`. `list('p1')` and `list('p2')` filter. `outputs` is filled.
  - Recents are written and survive `configStore.save`. `folders('p1')` lists the recent repo first.
  - A re-plan after a launch gives `same` and skips Dress and Commit. A changed doc gives `update`.
  - A changed repo makes the token stale: launch answers 409 with the new plan.
  - A conflict fails Dress with `link:'dress'`, and nothing is written or committed.
  - A commit refused by a pre-commit hook stops at Commit. The next plan then offers to commit (check "harness files to commit", dress skip, commit todo).
  - HTTP routes: 403 cross-site, 400 for a malformed body, plan, launch, `?project=` on runs and folders, and 409 for a used token.
- **`test/runs.test.ts`:** the folders expectation gains `git: {repo:false, dirty:0}`.
- **Results:** studio tests 52 passed and 1 skipped. Root `npm test` 831 passed and 6 skipped. `npm run typecheck` and `eslint .` are clean.
- **Smoke test:** I ran the real middleware against a throwaway repo, `/tmp/fbsmoke/repo`, with `examples/dogfood/mini.workflow.json`. The run stopped before run-start, so no agent turn ran.
  - The plan's hash `f88ef1df…` equals `flowbench compile --json` for that file.
  - Launch dressed the repo, committed "Dress with mini 0.1.0 (#f88ef1df)" (20 paths) and reached PREFLIGHT OK.
  - A second plan skipped both Dress and Commit.
