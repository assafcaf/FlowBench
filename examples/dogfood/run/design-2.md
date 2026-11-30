# Design addendum 2: run a workflow from the workflow, inside its project

Run `feature-20261130-072230` · step Design (after "Approve change" sent it back) · architect.
This adds to `design.md`; everything not named here stays as built and reviewed: the wait files, the needs-you cards, the stream, notifications, and Stop / Resume / Abandon. Research cites use `research.md` letters, for example (A, "n8n executions").

## 0 · What the person asked

> "Select a workflow, then run it against a repo; the compiler dresses it, preflights and starts the run for me. Runs sit at the top of the panel, next to Library and the workflows, not as a separate object."
> "Since we start a run from the workflow, the run also shows the workflow like on the home page, with done and running blocks marked."

Three changes:
1. **Run** moves onto the workflow. One dialog compiles the saved version, dresses the repo, commits, preflights and starts the run.
2. **Runs** becomes a project place (`#/p/<project>/runs`), next to Library.
3. **The run page leads with the workflow graph**, with each block showing its run state.

## 1 · "Run this workflow"

### 1.1 Where the button lives: the workflow page header

The **Run** button goes in the workflow page's header, in the slot that holds the one primary action. It is the only entry point:
- **No draft open:** Run is the primary and replaces Compile on that page. Compile stays one click away in the sidebar. Home keeps Compile as its primary.
- **Draft open:** Save version stays the primary. Run is a plain button whose tooltip and dialog say "Runs v4, the saved version. Your draft's 3 changes are not in it."
- **Disabled, with the reason in words:**
  - the workflow has no Trigger with a command: "Add a Trigger to run it";
  - the saved version has errors: "v4 has errors. Fix them and save a version";
  - the app is a static build: "Runs need the local app (npm run dev)".

Why here, and not on the sidebar row:
- A run belongs to one workflow and one pinned version. n8n lists and filters executions by workflow, and a GitHub Actions run keeps the commit it started on (A, "n8n executions", "GitHub re-run").
- GitHub Actions also puts "Run workflow" on the workflow's own page. That pattern comes from GitHub's docs, not from research.md.
- Sidebar rows are for navigation, and in the icon rail they become a flyout. A Run action there would make a second place and break one primary per view (rule minimal-ui).

**Always the saved version, never the draft.** The dialog names the version. Running something other than what you saved is anti-pattern C9 ("a retry that silently uses a newer definition"). n8n asks the same question with "currently saved workflow" (A).

### 1.2 The dialog, top to bottom

The dialog is titled **Run Feature**, with the subtitle "v4 · feature 0.1.0 · #ef3671c8".

1. **Repository.** A picker over the folders the server may use. This project's recent repos come first, marked "Recent". Each row shows one state, as glyph + word:

   | State | Can you pick it? |
   |---|---|
   | ✓ Dressed with this harness | Yes |
   | ↻ Dressed with v3 · will update | Yes |
   | + Not dressed · will dress | Yes |
   | ✗ Not a git repository · fix: run `git init` there | No |
   | ✗ Dressed with another harness "x" · fix: remove it on Dress | No |

   Uncommitted changes are not a row state. They show at the Check stage, with the files named.
2. **Command picker.** Shown only when the workflow has two or more commands. This is unchanged.
3. **Inputs.** One text area per Trigger output. This is unchanged.
4. **What will happen.** As soon as a repo is picked, the server dry-runs everything and writes nothing (`POST /runs/launch/plan`). The dialog lists six stages, each as glyph + word + one line:

   | Stage | Line when it passes | When it fails: the line, then the fix |
   |---|---|---|
   | Compile | "v4 compiles (#ef3671c8)" | "v4 has errors" · Fix them, save a version, then Run |
   | Check | "WorkoutTracker · on main · clean" | "3 uncommitted changes (a.ts, b.ts, c.md)" · Commit or stash them (`git stash -u`), then Run again. Also covers: not a git repository; no branch checked out ("Check out a branch first"); "Another run is working in WorkoutTracker" |
   | Dress | "Already dressed with this harness · skipped", or "Writes 14 files" | "2 files conflict with yours" · Resolve them on Dress, then Run again (links the project's Dress page) |
   | Commit | "Skipped", or "On main: Dress with feature 0.1.0 (#ef3671c8)" | git's message · e.g. Set `git user.name` and `user.email`, then Run again |
   | Preflight | "PREFLIGHT OK" | "The harness check failed" · the output folded under Details |
   | Start | "Run R-… started" | the run-start message |

5. **The one confirm, shown only when the run would write to the repo.** It appears before anything is written, under the stages:
   - "Writes these files in **WorkoutTracker** and commits them on **main**:"
   - Every file to write, as an action word plus its path: New, Changed, Merged, Removed. After 8 files the rest are folded under "and 6 more".
   - The commit message in mono: `Dress with feature 0.1.0 (#ef3671c8)`.

   The primary button's label says what will happen:
   - **Dress, commit and run** when there are files to dress;
   - **Commit and run** when the files are written but not yet committed;
   - **Run** when nothing will be written.

   Pressing it is the confirm. There is no second dialog.
6. **While it runs.** The same six stage rows move ○ → ● Running → ✓ Done, or ⊘ Skipped, live from the stream. Only the running row pulses.
   - On success, the dialog goes to `#/p/<project>/runs/<rid>`.
   - On a failure, it stops at the failed stage, which shows its fix. The primary becomes **Look again**, which plans again.
   - Stages that already passed stay passed. For example, if Commit fails, the next plan sees "same hash, uncommitted" and offers Commit and run.

Patterns this follows:
- The plan line follows the Dress page's own dry run, and the stages follow Copilot's "the agent's tools and tests in the session log" (A).
- No spinner appears without a stage name (C6).
- The confirm states what will be written, because a bare "Approve?" is anti-pattern C1.

### 1.3 What runs where

**The browser** sends the saved version and nothing it computed itself:
- the project's newest kept version: `versions[0].doc` and `versions[0].n`;
- the project id and workflow id;
- the folder;
- later, the inputs.

**The server** (`packages/studio`, which gains the dependencies `@flowbench/core` and `@flowbench/kit`) does every other step. It compiles the doc itself, so what it writes is what it compiled:
1. **Compile.** `validate` must show no errors. Then `compile(doc, {kit: KIT, compilerVersion: '0.1.0', targets: resolveTargets(doc).map(t => t.id)})`, which is the call the CLI and the Compile page make, so the hash is the same.
   - The targets must include `claude`. If not: "Running from the app needs the Claude Code target. Add it in Project settings."
2. **Check.** The folder must be in readDirs (as `known()` checks today), the folder must not be busy, and `readTarget(folder, tree)` (kit) must show a git repo with a branch.
   - Any dirty path fails the stage, with one exception: when `lock.harness.hash === tree.hash` and every dirty path is a file the lock owns, or the lock itself, those paths go to Commit.
   - If `lock.harness.name` differs from the tree's name, the stage fails.
3. **Dress.** When `lock.harness.hash === tree.hash` and `planIsNoop`, this stage is **skip**.
   - Otherwise it runs `planDress(tree, snapshot, {set: <param defaults>})`, never with `force` or `allowDirty`.
   - Blockers or `summary.conflict > 0` fail the stage. Nothing is written.
4. **Commit.** It commits the paths `applyPlan` touched or removed, plus the lock: `git add -A -- <paths>`, then `git commit -m "<message>" -- <paths>`.
   - The message is `Dress with <name> <version> (#<hash 8>)`. This is `commitCommand` in `apps/web/src/export/commands.ts`, and the server copies the wording.
   - Nothing else in the repo is staged.
5. **Preflight.** `fb.sh preflight` must end with `PREFLIGHT OK`.
6. **Start.** The existing `start()` (design.md §3.5 steps 3–5), with the run's project, workflow, version and hash stored on the record. Preflight is not run twice.

**The plan token.** The plan is held in memory for 10 minutes under `token = sha256(tree.hash, folder, HEAD sha, dirty paths, the plan's step actions)`. Launch plans again and compares the token. On a mismatch it answers 409 "The repo changed since you looked. Look again." with the new plan, so you never confirm one list of files and get another (C1).

### 1.4 Which folders can be picked

- **The only allowlist is still `FLOWBENCH_READ_DIRS`.** There is no "add a folder by path" in the app. A browser-reachable endpoint that widens where an agent may write is the one place where a CSRF or rebinding slip becomes code execution. The person sets the list when they start the app. The picker's foot says how, in one line: "Add a repo: start the app with FLOWBENCH_READ_DIRS including it."
- **Recent repos per project** live in `<FlowBench>/.flowbench/config.json` as `runs.recent[<projectId>] = [path, …]`, newest first, at most 5. A path is written after a launch succeeds, and only when it is in readDirs. A recent path no longer in readDirs is ignored.
- `configStore.save` must keep the `runs` key; today it rewrites the whole file.

## 2 · Runs is a place in the project

**Sidebar.** The first group becomes **Home · Library · Runs**, sitting directly above the Workflows tree, so Runs sits next to Library and the workflows.
- The machine-wide Runs row is removed.
- The open-items badge moves to the project's Runs row and counts that project's open items only. Pattern: Linear's badge counts what needs you (B).
- In the icon rail, Runs is an icon with its count in the tooltip.

**Routes:**
- The scoped routes are `#/p/<project>/runs` and `#/p/<project>/runs/<rid>`.
- `inProject` becomes true for them, so they show the project chrome. `isEditable` stays false.
- Old unscoped links: `#/runs` means the open project's Runs. `#/runs/<rid>` opens the run's own project, found from the summary's `project`, and the hash is rewritten.

**List.** `GET /runs?project=<id>` returns only that project's runs. It keeps the needs-you-first order and the row shape. The list drops its "Start a run" button. Its empty state reads "No runs yet. Open a workflow and press Run.", with a link to the first workflow that has a command. A workflow filter appears only when runs of two or more workflows exist (A, "n8n filters by workflow").

**Runs from before this change** have no `project` field. They appear in every project's list under one fold, "Started before runs belonged to a project", and stay reachable by link.

**Notifications from anywhere.** The stream stays app-wide, so toasts and OS notifications still fire on any page and in any project.
- "Open" goes to `#/p/<run's project>/runs/<rid>`.
- The project switcher shows "n need you" beside any other project that has open items. This way an item in another project is not only a toast that fades (B, "inbox badge"; C4: still one notification per item).

## 3 · The run page leads with its workflow

**The hero is the graph.** It shows the workflow drawn as the project home draws it: `MiniGraph`, the version's saved layout, wider (`labels`, the page width × 200 px). It is drawn from the version the run started with: `versionOf(useVersions(), run.version).doc`, workflow `run.workflowId`.

Each block wears its run state in three ways, so colour is never the only signal (rule minimal-ui):
1. a **state glyph** in a badge on the tile's top-right corner;
2. the **tile style**: the state token on its border and fill;
3. the **state word** in the tile's `<title>`, in its `aria-label`, and in the selected-block detail.

| Block state | Glyph | Tile style |
|---|---|---|
| Not started | none | the plain tile, quiet |
| Running | `running` | the run's **one pulse** (the first running block in stage order) |
| Needs you | `message` | a static ring, no pulse |
| Done | `check` | done tone |
| Failed / Rejected | `error` | failed tone |
| Blocked | `blocked` | needs tone |
| Skipped | `idle` | quiet, struck |

- Nested workflow blocks and fan-out blocks add a small count under the name: "2 of 4" items, or "3 of 5 steps".
- Under the graph, one summary line in glyph + word: "✓ 4 done · ● Implement running · ○ 3 not started".

**Selecting a block.** A click, or Enter (the tiles become buttons), selects a block. The panel under the graph then shows that block's facts:
- its glyph + word;
- its duration or "running 3 min", and "try 2 of 3";
- the gate decision and comment;
- its output files, which open the file viewer;
- for fan-out, one row per item, each with glyph + word and its duration;
- for a nested workflow, its own smaller graph with states, where clicking selects inside it.

The default selection is the block that needs you, else the running block, else the last finished one. The needs-you card stays pinned above the graph and is unchanged.

**One home per fact.** The Steps tab goes away, so the tabs are **Transcript · Files**.
- Below 600 px the graph is replaced by the existing step list (the same rows, which open the same detail). Each width shows exactly one form.
- If the run's version is no longer kept in this browser, the step list shows, with the note "v2 is no longer kept here, so its steps show as a list."
- The header gains the version token "v4", which links to `#/p/<project>/versions/4`.

## 4 · Interfaces (pinned for parallel work)

### 4.1 Server types (`packages/studio/src/runs/types.ts`; mirrored verbatim in `apps/web/src/runs/api.ts`)

```ts
// RunSummary gains (set by launch; absent on older records):
project?: string;            // the app's project id
workflowId: string;          // manifest = doc workflow id (already on the record; now on the summary)
version?: number;            // the saved version n that was compiled
harnessHash?: string;        // tree.hash

// StepRow gains:
outputs?: string[];          // repo-relative paths of the step's manifest outputs, {run} replaced

// FolderInfo (GET /runs/folders) gains:
recent?: true;               // in runs.recent[project]
git: { repo: boolean; branch?: string; dirty: number };
harness?: { name: string; version: string; hash?: string };   // hash from .flowbench/lock.json

export type LaunchStage = 'compile' | 'check' | 'dress' | 'commit' | 'preflight' | 'start';
export type StageState = 'todo' | 'running' | 'done' | 'skip' | 'failed';
export interface LaunchStep { stage: LaunchStage; state: StageState; text: string; fix?: string; output?: string; link?: 'dress' }
export interface LaunchPlan {
  token: string;
  folder: string; folderName: string; branch?: string;
  harness: { name: string; version: string; hash: string };
  command: string; workflowName: string;
  inputs: Array<{ port: string; artifact?: string; path: string; label: string }>;
  dress: 'same' | 'update' | 'new';
  files: Array<{ path: string; action: 'create' | 'update' | 'merge' | 'delete' }>;  // what will be written; nothing else
  commit?: { message: string; branch: string; paths: string[] };                    // absent: nothing to commit
  steps: LaunchStep[];     // the six, in order; one 'failed' = cannot run
  ok: boolean;             // no failed step
}
// RunEvent gains:
| { type: 'launch'; token: string; step: LaunchStep }
```

### 4.2 Endpoints (under BASE; local-only; POSTs pass `crossSite`)

| Method and path | Body or query | Answer |
|---|---|---|
| `GET /runs/folders` | `?project=<id>` | `{ok, folders: FolderInfo[]}`, recent first |
| `GET /runs` | `?project=<id>` (optional) | that project's runs, plus the runs with no project |
| `POST /runs/launch/plan` | `{project, workflow, version, doc, folder}` | `{ok:true, plan}`, also when a step fails (`plan.ok:false`); 400 only for a malformed body. Writes nothing. |
| `POST /runs/launch` | `{token, inputs, command?}` | `{ok, rid}`, or `{ok:false, error, steps}`; 409 with `plan` when the token no longer matches. Progress arrives as `launch` events. |
| `POST /runs` | unchanged | still works; the web stops calling it |

### 4.3 From `fb.sh` keys to graph blocks (`apps/web/src/runs/graph.ts`, pure)

```ts
export type BlockState = 'idle' | 'running' | 'needs-you' | 'done' | 'failed' | 'rejected' | 'blocked' | 'skipped';
export interface BlockRun { state: BlockState; rows: StepRow[]; progress?: { done: number; total: number; of: 'items' | 'steps' } }
export function blockStates(doc: WorkflowFile, workflowId: Slug, run: Pick<RunView, 'steps' | 'items'>): Map<Slug, BlockRun>;
```

How a key maps to a block:
- **`<wf>.<step>`** is block `<step>` of workflow `<wf>`. The workflow id is the same in the doc, the manifest and `fb.sh`; the run's root is `run.workflowId`.
- **`<wf>.<step>.<n>`** is item `n` of block `<step>` (fan-out or for-each). Progress is the done items out of the larger of: the items seen, or the dispatch connection's `fanOut`.
- **A block of kind `workflow`** whose `workflow` is `<sub>` gathers every row whose key starts with `<sub>.`. Its progress is done steps out of the sub-workflow's steps, not counting its Trigger.
- **The root Trigger** reads done once the run has started, as the Steps rows already do.

The first state that holds wins:
1. needs-you (an open item whose key is on the block or inside it);
2. failed;
3. rejected;
4. blocked;
5. running;
6. done (its own row is done, every item is done, or the nested End is done);
7. skipped;
8. idle.

`MiniGraph` gains three optional props. Without them it draws exactly as today:

```ts
states?: Map<Slug, { state: BlockState; word: string; badge?: string }>;
selected?: Slug;
onPick?: (id: Slug) => void;
```

## 5 · Tests

- **Studio:**
  - **Plan stages:** plan on a clean temp repo gives the six stages: dress `new`, a file list, and the commit message.
  - **Same hash, then a changed doc:** a second plan after a launch says dress skip and commit skip. A changed doc says `update`.
  - **Failures, and nothing written:** a dirty file, a non-git folder, a detached HEAD and a conflict each fail their stage with the fix text, and nothing is written (`git status` is unchanged).
  - **The commit:** the commit contains exactly `commit.paths`, with that message.
  - **Token mismatch:** the token changes after a file edit, and launch answers 409.
  - **Recents:** `runs.recent` is written after success, and `configStore.save` keeps it.
  - **Project scope:** `GET /runs?project=` filters. `launch` events arrive in stage order.
  - **Unchanged:** `acp.test.ts` and `runs.test.ts` stay green.
- **Web:**
  - **Routes and placement:** route parse and format for the scoped runs routes, plus the unscoped redirects. The badge counts per project. The Run button's three states (primary, draft-secondary, disabled reason).
  - **Dialog view model:** the primary's label for new, update, same and uncommitted, and the "and n more" fold.
  - **Graph mapping:** `blockStates` over main, item and nested keys, the precedence order, and progress counts. The `notifyPlan` "Open" link carries the project.
  - **End to end:** e2e at 1440 and 390 for the workflow's Run → dialog and a run page with the graph.
- Then `npm test`, typecheck, lint, and screenshots: light, dark, and phone.

## 6 · Limits this runs into

1. **The browser holds the versions.** Projects live in localStorage, so the server cannot re-read version n. The run stores the hash and the version number. Its graph needs that version to still be kept in the browser that looks, otherwise the step list shows.
2. **A sub-workflow used by two blocks shares its `fb.sh` keys** (`<sub>.<step>`), so both blocks show the same state. The compiler would need per-use key prefixes to tell them apart.
3. **Per-repo params** use their defaults on a first dress; a re-dress keeps the repo's `config.env`. Choosing values stays on the Dress page.
4. **The harness commit lands on the repo's current branch.** The run then branches from it, as `run-start` does today. The Dress page's "new branch first" route is still there for people who want a pull request.

