# Change 2 (retry 1): Web Run flow and placement

Task: item 2 of the addendum tasks, design-2.md §1.1, §1.2, §2 and §4. It answers the gate feedback: you pick a workflow and run it against a repo, the server compiles, dresses, preflights and starts the run, and Runs sits in the project next to Library.

## What changed

- **Run on the workflow** (`runs/RunDialog.tsx` `RunButton`, used by `shell/PageHeader.tsx`):
  - With no draft, Run is the header's primary on a workflow page and replaces Compile there. Compile stays in the sidebar, and Home keeps Compile as its primary.
  - With a draft, Run is a plain button beside Save version. Its tooltip and the dialog say "Runs v4, the saved version. Your draft's 3 changes are not in it."
  - When Run is disabled, its tooltip says why (`runBlocker`), checked in this order:
    1. "Runs need the local app (npm run dev)": the list cannot be read. `probeRuns` reads it once when no stream is open.
    2. "Save a version to run it"
    3. "Add a Trigger to run it"
    4. "vN has errors. Fix them and save a version"
  - On the Runs pages the header no longer shows the version chip or the status pill: a run carries its own version.
- **Run dialog** (`RunDialog.tsx` and `launch.css`; replaces `StartDialog.tsx`, which is deleted). It is titled "Run <workflow>", with the subtitle "vN · name version · #hash8". Top to bottom:
  - **Repository.** Recent repos come first, marked "Recent". Each row shows one state as glyph + words. The two states that cannot run cannot be picked. The foot line says how to add a repo.
  - **Command picker**, only when the workflow has two or more commands.
  - **One text area per Trigger output.**
  - **What will happen.** The six stages, each as glyph + stage + its line, with the word shown only for Running, Skipped and Failed. A failed stage adds its fix, "Open Dress" for `link: 'dress'`, and its output folded under Details.
  - **The one confirm,** shown only when the run would write. It lists New, Changed, Merged and Removed + path, folds anything past 8 under "and n more", and names the branch and the commit message in mono. Per the studio's note, commit paths that are not in `files` (the lock, `.flowbench/base/*`) are folded under "Also commits n FlowBench files".
  - **The primary** reads "Dress, commit and run", "Commit and run" or "Run". After a failure it reads "Look again", which plans again.
  - **While it runs,** rows update from `launch` stream events. Only the running row pulses.
  - **The launch answer:**
    - A failure answers 200 `{ok:false, steps}`; the dialog reads that body itself.
    - A 409 carries a new plan, which the dialog shows with "The repo changed since you looked. Look again."
    - On success, the dialog goes to `#/p/<project>/runs/<rid>`.
- **Routes** (`store/route.ts`, `routes.tsx`):
  - The scoped routes are `#/p/<project>/runs[/<rid>]`, and `inProject` is now true for runs.
  - `#/runs` is rewritten to the open project's Runs.
  - An unscoped `#/runs/<rid>` opens the run's own project, found from its summary (`openRunProject`).
  - `runHref(rid, project?)` and `runsHref(project?)` take an optional project.
- **Sidebar** (`AppShell.tsx`): the first group is Home · Library · Runs. The machine-wide row is gone.
  - The badge counts that project's open items, plus open items of runs from before projects, which no other row shows (`projectOpen`).
  - In the icon rail the count is in the tooltip.
  - The project switcher shows "n need you" beside other projects (`openByProject`).
- **Runs list** (`RunsPage.tsx`) shows this project's runs.
  - It has no start button.
  - The empty state reads "No runs yet. Open a workflow and press Run." and links to the first workflow that has a command.
  - Runs with no `project` sit under the fold "Started before runs belonged to a project".
  - A workflow filter (Segmented) appears only when the list has two or more workflows.
- **Notifications** (`notify.ts`, `store.ts`): "Open" goes to the run in its own project (`openHref`). It falls back to the open project when the run has no project, or when its project is not in this browser.
- **api.ts** mirrors §4.1, checked against the studio branch's `types.ts`:
  - `RunSummary` gains `project`, `workflowId`, `version` and `harnessHash`; `StepRow.outputs`.
  - `RunFolder` (alias `FolderInfo`) gains `recent`, `git` and `harness.hash`.
  - New: `LaunchStage`, `StageState`, `LaunchStep`, `LaunchPlan`, and the `launch` RunEvent.
  - `listRuns(project?)`, `listFolders(project?)`, `planLaunch` and `launch` are added; `startRun` is removed.
  - The store keeps launch steps per token (`mergeStep`).

## Readings I took

- The workflow page's current workflow is the one that runs. A workflow that is missing from the saved version gets "Save a version to run it".
- The repo row's "Dressed with vN · will update" uses the lock's harness version (for example "0.0.9"), because the lock stores no saved-version number. The browser compiles the saved version to tell "this harness" from "will update" (display only: the server compiles its own).
- The Run button is disabled while the runs list cannot be read at all (a static build). This is what the e2e SC9 flow now asserts.
- The old `.fb-start` rules in `runs.css` are now unused. That file belongs to the graph task, so I left it.

## Tests

- `apps/web/test/runs/runs.test.ts` (45 tests) covers:
  - scoped routes and the unscoped forms;
  - per-project lists, the badge, "n need you" and the workflow filter;
  - the Run button's blockers and the draft tooltip;
  - `commandsOf`;
  - the primary label for new, update, same, uncommitted and failed;
  - the 8-file fold, `commitExtra` and folder row states and order;
  - `liveSteps`;
  - launch events in the store;
  - `openHref`, and that the notifier opens with the run's project;
  - listRuns/listFolders `?project=`, and the launch answers (409 with a plan, a stage failure with steps, ok).
- `tests/e2e/web.test.ts`, Runs screens:
  - **At 1440 and 390:** the workflow's Run is the primary → the dialog plans the recent repo → row states, six stages, confirm (8 + "and 6 more" + "Also commits 2 FlowBench files"), primary "Dress, commit and run" → a failed Commit with its fix → Look again → a new plan → `#/p/<project>/runs/<rid>`.
    - The run page checks `[data-run-graph]` once `src/runs/RunGraph.tsx` exists on the branch (from 600 px up). Until then it checks the step list.
  - **The second test:**
    - `#/runs` lands on the project's Runs, with the new empty state and its link.
    - The sidebar's first group is Home, Library, Runs. There is no other Runs row and no list primary.
    - The badge counts the run, and the row links into the project.
    - The gate card is answered.
  - **SC9:** now expects Run, not Compile, as the workflow primary (disabled with the static-build reason), and compiles from the sidebar.
- Green: `npm run typecheck`, `npm run lint` (0 errors; warnings are older), `node apps/web/scripts/check-css.mjs`, `npm test` (837 passed), `npm run e2e` (23 passed).
- Screenshots in `apps/web/screenshots/`, light and dark, 1440, which I looked at and fixed:
  - `runs-workflow-*` (header with Run), `runs-dialog-*` (confirm step), `runs-dialog-failed-*`, `runs-sidebar-*`, `runs-list-*`, `runs-empty.png`.
  - The stale `runs-start.png` and `runs-phone-list.png` are removed. The `runs-run-*` shots belong to the run page graph task.
  - Fixes after looking: the repo list collapsed to 0 height in the scrolling dialog body (now `flex: none`); "Done" repeated on every passed stage (now the glyph says it); the failed glyph sat off its line.
