# Review 3 · run feature-20261130-072230 · after "Approve change" sent it back (loop main.c13)

Scope: the fix commits `84dfcaa..HEAD`, read against design-2.md and what the person said at the gate: "select a workflow, then run it against a repo; the compiler dresses it, preflights and starts the run for me. Runs should sit at the top of the panel, next to Library and the workflows". They also asked for the run page to show the workflow graph, with done and running blocks marked.

Re-run here: `vitest` on `packages/studio/test/launch.test.ts` and `apps/web/test/runs`, 194 tests, all green. The orchestrator reports that typecheck, lint, the unit tests, 161 goldens and 23 e2e tests pass.

## Does it do what the person asked?

**1. Pick a workflow → Run → pick a repo → the stages → land on the run.** Yes.
- **The Run button.** It is the workflow header's one primary (`RunButton`; Compile stays on Home). With a draft open, Run is a plain button beside Save version, and it says the draft is not in it. When it is disabled, the reason is in words (`runBlocker`).
- **The dialog.**
  - It is titled "Run <workflow>" and names `vN · harness version · #hash`.
  - Repository rows show glyph + word, recent repos first, and the two unusable states cannot be picked.
  - The plan lists the six stages: Compile, Check, Dress, Commit, Preflight, Start.
  - The confirm lists 8 files with their action words, folds the rest under "and n more", and names the branch and the commit message.
  - The primary says what pressing it does: "Dress, commit and run", "Commit and run" or "Run".
  - A failure stops at its stage and shows the fix, and the primary becomes Look again.
  - Success goes to `#/p/<project>/runs/<rid>`.
- **E2e coverage.** The e2e test runs this flow at 1440 px and 390 px. That includes a failed Commit, then Look again, then a new token, then the run page.

**2. Runs sits in the project's top group.** Yes.
- The sidebar's first group is Home · Library · Runs, directly above the Workflows tree (the e2e test asserts it; screenshot `1440-runs-list`).
- The machine-wide row is gone.
- The badge counts only this project's open items.
- The project switcher says "n need you" for other projects.

**3. The run page leads with the workflow graph.** Yes. `RunGraph` draws the version the run pinned (`versionOf(useVersions(), run.version)`) under the needs-you card.
- Each block shows its state as a corner glyph, the state token on the tile, and the word in `<title>`, `aria-label` and the detail panel.
- One pulse: `pulseOf` picks the first running block in stage order, and nested graphs pass `pulse={null}`.
- The summary line is glyph + word, for example "✓ 3 done · ✉ Write docs needs you · ↻ Build running · ○ 3 not started".
- Nested blocks show "1 of 4 steps" and fan-out blocks "2 of 4". Selecting a nested block opens its own graph.
- Below 600 px the page shows the step list instead.
- The tabs are Transcript · Files, and the header has a `vN` token.

## Correctness at the seams

The seams hold. No blocker or major defect was found.

**Launch on the server (`packages/studio/src/runs/launch.ts`):**
- **What gets compiled.** The server compiles the doc itself (`compile` with `KIT` and `COMPILER_VERSION` 0.1.0, the same call as the web and CLI) and refuses a doc without the Claude Code target.
- **The plan token.** It hashes the tree hash, the folder, HEAD, the dirty paths, the dress actions and `ok`. Launch re-analyses the body it kept in memory, never one the client sends again, so a swapped doc cannot slip in. A mismatch answers 409 with the new plan; an expired token answers 409 without one.
- **Exact commit paths.** The candidates are the files `applyPlan` writes, the base copies and the lock (when it changed), plus owned dirty paths in the "same hash" recovery case. The commit takes the intersection with `git status`, through `git add -A -- <paths>` and `git commit -- <paths>`. Nothing else is staged. The test checks the commit's file list.
- **Refusing a dirty repo.** Any dirty path fails Check, unless the hash is the same and every dirty path is one the lock owns. Non-git folders, a detached HEAD, a busy folder and another harness each fail with their fix.
- **Nothing written on a failed plan.** `plan` only reads (`readTarget`, `planDress`, `git status`). The test checks that `git status` is unchanged for a dirty repo, a non-git folder, a detached HEAD and a conflict.
- **Local-only, JSON-only, cross-site.** The new POSTs go through the same `runsRoute`, behind `isLocal`, and `crossSite()` requires `application/json` and refuses a cross-site `Sec-Fetch-Site` with 403. The route test covers this.
- **Path safety of the folder.** `known()` resolves the real path and requires it inside a `FLOWBENCH_READ_DIRS` entry. Recent repos are filtered through `known()` too. The project id and the workflow slug are checked with a regex.
- **Holding the folder.** `hold()` keeps the folder through dress, commit and preflight, and `start(…, {held, preflighted})` takes it over without running preflight twice.
- **Recent repos.** `configStore.save` keeps `runs`, and `addRecent` is written only after a successful start.

**The web↔server contract.** `apps/web/src/runs/api.ts` mirrors `types.ts` field for field: RunSummary, StepRow (`waiting`, `outputs`), LaunchStep, LaunchPlan, RunEvent `launch`, and FolderInfo/RunFolder. `launch()` reads the failure body `200 {ok:false, error, steps}` and the 409 `{plan}` without throwing.

**Route migration.**
- `#/runs` is rewritten to `#/p/<open project>/runs` (e2e).
- `#/runs/<rid>` looks up the run's project from the store or `getRun` and moves there (`openRunProject`).
- Runs from before projects show under the fold "Started before runs belonged to a project".
- The notification's Open link carries the run's project (unit test).

**Mapping keys to blocks (`graph.ts`, §4.3).**
- Main keys, `.<n>` items and nested gathering (recursive through `nestedIds`, cycle-safe) all follow §4.3.
- Progress uses the larger of the items seen and `fanOut`, and a nested block counts its steps without the Trigger.
- The order of precedence is as specified.
- Each rule has a unit test in `graph.test.ts` (13 tests).

## Findings, most severe first

- MEDIUM (test gap) · The e2e test barely checks the graph. `tests/e2e/web.test.ts:587` only waits for `[data-run-graph]`. It asserts no block's glyph or word, no `is-pulse` count of 1, and no summary line. It is also still guarded by `HAS_GRAPH = existsSync(…RunGraph.tsx)`, a scaffold from the parallel build. That guard is now always true, so it weakens nothing today, but it should go. Add assertions for each block's `aria-label` word, exactly one `.is-pulse`, and the `.x-sum` text. The mapping itself is well unit-tested, so this is not a blocker.
- MINOR (evidence) · The `apps/web/screenshots/runs-graph-*.png` shots were taken on the task-3 branch before integration. Their sidebar shows the old out-of-project chrome (a "ship" back row and Runs only), and the crumbs have no project. No screenshot shows the integrated run page, with the graph inside the project chrome. Take the graph shots again on HEAD. The same goes for the phone shot, whose crumb reads "⁞/".
- MINOR · Some launch failures blame the wrong stage. Two cases end in `phase='failed'` with no `steps`:
  - an expired plan (409 without a plan, after a dialog left open more than 10 minutes);
  - a 400 for a missing input.

  `liveSteps` then turns the first non-skipped row into a failure, and that row is Compile. The dialog shows "Compile ✗ Failed · v1 compiles". The note and Look again still recover. When the answer has no steps, keep the plan's rows (or re-plan right away on 409).
- MINOR · With no repository picked (no recent repo), the disabled primary reads "Look again" rather than "Run" (`label = … || !plan ? 'Look again'`).
- MINOR · Done and not-started stage rows in the dialog show a glyph without a word on screen (the word is only in `aria-label`). The rule says state is glyph + word. The block tiles meet the rule through the summary line and the detail, but these rows do not.
- MINOR (cleanup) · `runs.css:110-119` still holds about ten dead `.fb-start …` rules. `StartDialog.tsx` was deleted, and the dialog's styles live in `launch.css` under `.fb-launch`.
- MINOR (existing behaviour, now easier to hit) · "Busy" means a turn is in flight. A run paused on a gate leaves the folder free, so a second launch in the same repo passes Check. It then dresses, commits and runs `run-start` on whatever branch is checked out, possibly the paused run's `run/…` branch. Either count a folder with an unfinished run of the same repo as busy, or say which run is paused there.
- NOTE · `folderState` says "Dressed with 0.0.9 · will update" (the harness version string), not "with v3". This is fine; it reads clearly.
- NOTE · Review 2's minors that this change did not touch are still open: Stop while a permission waits, `mergeItems` keeping stale question text, and the stream path untested under `vite preview`.

Readings taken: a "real blocker" is a defect on the person's main path (workflow → Run → repo → stages → run page with graph) or a hole at the launch seam (writes, commit scope, CSRF, path safety). I found neither. Every item above is test depth, evidence or polish, which the human gate can weigh.

VERDICT: PASS
