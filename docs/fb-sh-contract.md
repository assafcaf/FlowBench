# fb.sh contract (what compiled prose relies on; from T04)

- State keys: `<wf>.<id>`, dispatched instances `<wf>.<id>.<n>`. Run state lives under the MAIN checkout (`git rev-parse --git-common-dir`), so worktree agents share one run. A run is finished when a root End step is `done`.
- `preflight [--workflow <id>]` → last line `PREFLIGHT OK` or `PREFLIGHT FAILED <n>`. With `--workflow`, the config.env check covers only the settings whose manifest `params[].workflows` name that workflow (a setting without the list counts for every workflow).
- `run-start <command> [--new]` → `RUN <id>`, or `RESUME <id>` if an unfinished run of that command exists; `--new` forces a new one.
- `state <run>` → lines `STEP <key> <status>`, `GATE <key> <decision>`, `LOOP <key> <count>`.
- `step <run> <key> start|done|skip|blocked ["note"]` → `STEP <key> <status>`.
- `log <run> "<note>"` appends to log.md.
- `halt <run> <key> "<reason>"` → `HALTED <key>`.
- `gate <run> <key> <decision> ["comment"]` records the decision, marks the step done → `GATE <key> <decision>`.
- `attempt <run> <loopkey> <max> [resetkey…]` → `ATTEMPT <k>/<max>` or `EXHAUSTED <max>/<max>` (no increment). On ATTEMPT clears for each reset key K: step status, loop count and gate decision for K and every key starting `K.`; a bare workflow id clears that whole nested workflow.
- `check <run> <key> [--timeout s] -- <cmd…>` runs cmd, records start/done, last line `VERDICT PASS <key>` or `VERDICT FAIL <key> exit=<n>`.
- `script <run> <key> [--timeout s] [--stdout <path>] -- <cmd…>` same, last line `SCRIPT OK <key>` or `SCRIPT FAILED <key> exit=<n>`.
- `post <run> <from> <to> "<line>"` appends to channel.md; `inbox <run> <name>` prints lines addressed to `<name>`.
- `config <name>` prints the value from `.flowbench/config.env`.

## v2 changes (after review round 1, docs/review/round-1.md) — both kit and compiler follow this

- Step statuses: `start | done | failed | rejected | blocked | skip`. `check` records `failed` on VERDICT FAIL; `script` records `failed` on SCRIPT FAILED; `gate` records `done` when the decision is the gate's advancing decision in manifest.json, else `rejected`. Resume rule (prose): `done`/`skip` → skip; `failed`/`rejected` → re-enter that row's retry (call `attempt`); `blocked` → ask the user: retry (`reset-loop`), or abandon (`abandon`); `start` → rerun the step.
- `check|script <run> <key> [--timeout s] [--stdout <relpath>] <script-name> [args…]`: script-name must be a script listed in manifest.json (file under `.flowbench/scripts/`); anything else → usage error, exit 2. No more `-- <any command>`. Child commands run with the caller's locale (no LC_ALL=C leak) in their own process group; timeout kills the whole group (exit=124).
- `attempt <run> <loop> <max> [--feedback "<text>" | --feedback-from <relpath>] [resetkey…]`: also stores feedback in `loops/<loop>.feedback` (never cleared by resets). `feedback <run> <loop>` prints it.
- `put <run> <relpath>` reads stdin and writes `<main checkout>/.work/runs/<run>/<relpath>` → `PUT <relpath>`. Worktree agents use this for every output (they cannot Write into the main checkout).
- `path <run> <relpath>` → prints the absolute path in the main checkout (for reading).
- `reset-loop <run> <loop>` → `RESET <loop>`; `abandon <run> "<reason>"` → `ABANDONED <run>` (run counts as finished).
- `run-start` on a new run creates and checks out branch `flowbench/<id>` in the main checkout (unless config.env `FLOWBENCH_BRANCH=off`) → extra line `BRANCH flowbench/<id>` before `RUN <id>`; on RESUME checks it out again.
- `commit <run> "<message>"` commits all changes in the main checkout, new files included (`git add -A`; `.work/` stays gitignored and is read via `fb.sh path`), so worktrees started after it see them → `COMMITTED <sha>` or `NOTHING TO COMMIT`.
- `integrate <run> <branch…>` merges each branch into the current run branch, one at a time (`git merge --no-ff`); on conflict aborts that merge → lines `INTEGRATED <branch>` / `CONFLICT <branch>`, last line `INTEGRATE OK <n>` or `INTEGRATE FAILED <branch>`. Worktree agents report their branch in `REPORT … branch=<name>`.
- `state` also prints `HALTED <key> <reason>` and `BRANCH <name>`.
- `default-branch` prints the repo default branch (origin/HEAD, else main/master that exists, else config.env `FLOWBENCH_DEFAULT_BRANCH`).
- `preflight`: FAIL when harness files are untracked or modified vs HEAD (`git ls-files`), with the fix "commit the harness first"; WARN when on the default branch.
- `preflight`: FAIL `conflict: <path> is still yours, …` for each `<path>.flowbench-new` under `.claude/` (not worktrees), `.flowbench/`, `.agents/`, `.codex/`, `.pi/`: a dress conflict nobody resolved yet (merge it into `<path>`, then delete it).
- Run ids sort numerically on resume (newest unfinished by mtime/sequence, not lexical).

## v3 changes (after review round 2, docs/review/round-2.md; kit 0.3.0) — both kit and compiler follow this

- `run-start` on a new run (2-1, 2-4):
  - refuses, exit 1 with a `fb.sh: …` message and no run folder, when the main checkout has uncommitted changes (untracked files included, ignored ones not), because `commit` uses `git add -A`. A resume does not check (the tree may hold the run's own work).
  - branches `flowbench/<id>` (`--no-track`) from the default branch, not from HEAD: config.env `FLOWBENCH_BASE`, else `default-branch`, as the local branch when it exists, else `origin/<default>`. `FLOWBENCH_BASE=HEAD` starts from the current commit. *Deviation from the review's "origin/<default> if present":* the local default comes first, because a freshly dressed harness is usually committed locally and not pushed yet.
  - refuses (exit 1) when that base's `.flowbench/` tree or `.flowbench/lock.json` differs from HEAD's: the run would start without the harness the session loaded. The message names `FLOWBENCH_BASE=HEAD`.
  - `run.env` gets `base=<ref>`; the log line says `on branch <b> from <ref>`.
  - The entry skill: when run-start prints neither `RUN` nor `RESUME`, show the user the message and stop.
- `preflight` WARNs `tree: <n> uncommitted changes (…)` on a dirty tree (2-4).
- `check|script` verify the sha256 of the caller's `.flowbench/manifest.json` and of the script file against `.flowbench/lock.json` in the MAIN checkout before running (CRs are dropped before hashing, so a CRLF checkout, e.g. Git for Windows' `core.autocrlf=true` in a worktree, still verifies; the dress also appends `<folder>/** text eol=lf` lines to `.gitattributes` so new checkouts stay LF); a mismatch, a file the lock does not list, or no lock at all → usage error, exit 2, nothing recorded (2-2). The compiled settings deny `Edit(…)` and `Write(…)` on `.flowbench/**` and `.flowbench/lock.json`.
- `next-path <run> <relpath with <attempt>> [--last]` → `NEXT .work/runs/<run>/<relpath>` with `<attempt>` (or `{attempt}`) replaced by the next number of a per-run, per-path sequence in `seq/`. No reset (`attempt`, `reset-loop`, a cleared nested workflow) touches it, so a report is never overwritten. `--last` prints the number given last (and gives 1 when none was). The orchestrator runs it as the first line of a step whose paths hold `<attempt>` and uses the printed path for the command and for `--feedback-from`; on resuming that step's `failed` status it runs it with `--last` (2-3).
- After `reset-loop`, the halt "Retry" prose re-runs the loop's `attempt` **without** `--feedback`/`--feedback-from`: `attempt` only overwrites feedback when given one, so the latest feedback is kept (2-3).
- `attempt` also writes `loops/<loop>.max` and `loops/<loop>.target` (its first reset key: the step the loop goes back to). `state` prints `RETRY <loop> <k>/<max>` for each loop with a count > 0 whose target is not `done`/`skip`; the Resume prose adds the `Retry <k>/<max> · loop <loop>` line when it runs that step (2-5). *Deviation:* the target comes from the attempt's reset keys rather than the manifest, so it works for the merge loops below too.
- Integrate conflict (2-6): the compiled `INTEGRATE FAILED <branch>` row runs `attempt $RUN <step>.merge 2 --feedback "…merge <branch> into your new worktree…" <step>[.<n>]`; on ATTEMPT it re-dispatches that item's owner (new name, Retry line), then integrates again; on EXHAUSTED it halts. The merge loop is listed under Loops. Its counter sits under the step key, so the step's own loop resetting the step gives a fresh budget. Settings allow `Bash(git merge *)` when a worktree agent exists. A worktree step that another agent dispatches still halts on a conflict.
- Check keys (2-7): a key with more than three dot parts, or a third part that is not a number (e.g. `ship.spec.spec-lint`, `build.implement.2.no-main-push`), is an agent's own check. `check|script` record it under `checks/<key>.status`, and `state` prints `CHECK <key> <status>`, not `STEP`. `attempt` reset keys clear checks under the key too.
- `state` prints `GATE <key> <decision> "<comment>"` when the gate has a comment (newlines flattened to spaces), else `GATE <key> <decision>` (2-8). `gate`'s own output line is unchanged.
- `state` line order: `STEP`, `CHECK`, `GATE`, `LOOP`, `RETRY`, `HALTED`, `BRANCH`.
- Git: fb.sh, install.sh and the dresser need git 2.23 or later (Git for Windows included) and use nothing newer: no `git switch`/`restore`, no `init -b`; branches are made with `checkout -b`. The demo sets its first branch with `git init` + `git symbolic-ref HEAD refs/heads/main`.

## v4 changes (multi-target, kit 0.4.0; docs/research/harness-targets.md)

- The runtime moved: `.flowbench/bin/fb.sh`, `.flowbench/lock.json`, `.flowbench/config.env`, `.flowbench/manifest.json`, `.flowbench/jobs/`, `.flowbench/scripts/` (was `.claude/flowbench/…`). The dresser upgrades a kit 0.3 repo on the next dress.
- `dispatch <run> <key> <agent> <job> [--each <relpath> [--match <ERE>] [--max <n>] [--first] [--item <n>]] [--line "<text>"]… [--answer "<text>"] [--timeout <s>]` runs an agent step headless on an exec target (Codex, Pi) and prints its `REPORT` line(s). Claude does not use it: it keeps native subagents.
  - Target: `run.env` `target=`, else `FLOWBENCH_TARGET`, else `pi` inside Pi (`PI_CODING_AGENT=true`), else the first dressed launcher that is not Pi's, else Pi's. The choice is written to `run.env`.
  - Launcher contract: `.flowbench/targets/<t>/launch.sh --info <agent>` prints `key=value` lines (`workspace=main|worktree`; exit 1 for an unknown agent); `launch.sh <agent> <prompt-file> <session-dir>` runs the agent in the cwd and leaves `<session-dir>/last.md` (its final message) and, when the CLI has one, `<session-dir>/session` (the id `--answer` resumes). Env: `FLOWBENCH_RUN`, `FLOWBENCH_STEP`, `FLOWBENCH_AGENT`, `FLOWBENCH_TARGET`, `FLOWBENCH_RESUME=0|1`. The launcher, the job file and the agent's role are verified against the lock first, like scripts.
  - Prompt: `Run <run>. Job: <job>[. Item <n>: <item>]`, then each `--line`. Sessions live in `.work/runs/<run>/sessions/<key>[.<n>]/`; a fresh dispatch moves an earlier folder to `<key>.try<n>`.
  - Result: the last `REPORT <instance> …` line of `last.md` (backticks and list marks stripped). None → `REPORT <instance> BLOCKED no REPORT line`; a failing CLI → `BLOCKED <target> exited <n> (<last stderr line>)`; a timeout (`--timeout`, else config `FLOWBENCH_DISPATCH_TIMEOUT`, else none) kills the process group → `BLOCKED timed out after <s>s (exit 124)`. The step is marked `start`; the prose records the rest, as with native subagents.
  - `--each`: one instance per list item (`- x`, `* x`, `1. x`, or the lines matching `--match`), keys `<key>.<n>`, instance names `<id>-<n>`; at most `--max` at once (default 1); reports print in item order; an item whose status is `done` prints `SKIPPED <key>.<n>`; `--item <n>` runs only that one; `--first` starts no more after the first `DONE`.
  - `workspace=worktree`: the instance runs in `.work/wt/<run>/<key>-<seq>` on branch `flowbench/<run>-<key>-<seq>`, which it reports as `branch=` for `integrate`.
- `preflight` reads the lock's `targets` (a v1 lock is Claude's) and prints `ok    targets: <t…>`. The `.claude/settings.json` permission check runs only when Claude is a target. Each exec target needs `.flowbench/targets/<t>/launch.sh` and its permission file (`.codex/rules/flowbench.rules`, `.pi/extensions/flowbench-guard.ts`) or it FAILs; a CLI not on PATH and the project-trust reminder are WARN lines.
- `fb.sh` reads `flowbench.lock/v1` and `v2` locks alike (it uses `files[]` and `targets[]` only).

## v5 changes (runs from the app, kit 0.5.0; run feature-20261130-072230, design §3.1)

- A run's open waits are files: `waits/<key>.wait`, one per open wait, written atomically (temp file, then rename). `key=value` lines like `run.env`, one value per line, newlines/CRs/tabs flattened to spaces:
  - `kind=gate|halt`, `question=` (gate: the question; halt: the reason; `"` stored as `'`), `answers=` (comma list; a halt's is always `retry,abandon`), `comment=` (answers that need a comment, may be empty), `show=` (repo-relative paths, comma list, may be empty), `ask=` (who is asked, words, may be empty), `since=` (UTC, the clock of `log.md`).
- `wait <run> <key> gate "<question>" --answers a,b[,…] [--comment-on a,…] [--show p,…] [--ask "<who>"]` writes `waits/<key>.wait` (`since` = now), logs `WAIT <key> gate` → `WAITING <key>`.
  - Asked again while the same wait is open (every field but `since` equal: a re-asked gate after a resume), it keeps the open wait's `since`, so `(key, since)` names the same item and an answer already given in an app still applies. A changed field, or a wait after `gate` cleared it, gets a new `since`. The same holds for a halt's wait.
  - `--answers` is required; answers and `--comment-on` items are decisions (letters, digits, `.`, `-`, `_`), and each `--comment-on` item must be one of `--answers`. `gate` is the only kind (`halt` writes its own wait). Anything else → exit 2, nothing written.
  - Each `--show` path is a file or a folder (a folder may end in `/`; neither need exist yet), repo-relative or a run relpath; no `..`, not absolute, no backslash (else exit 2). It is stored repo-relative: a path starting `.work/runs/<run>/` is kept; any other path that names a file in the run folder gets that prefix; the rest are kept as given. `--show` may be repeated (the lists are joined).
- `halt` also writes `waits/<key>.wait` with `kind=halt`, `question=<reason>`, `answers=retry,abandon` and empty `comment`/`show`/`ask`.
- `gate <run> <key> …` also removes `waits/<key>.wait`.
- `step <run> <key> start` and `reset-loop`: when they remove `halted`, they also remove the halt's wait file (the one under the halted key, only while its `kind` is `halt`).
- `abandon` removes every `waits/*.wait`.
- `state` prints `WAIT <key> <kind> "<question>"` per wait file (`<kind>` is one word, `"` in the question printed as `'`), so a line parses with `/^WAIT (\S+) (gate|halt) "(.*)"$/`. Line order: `STEP`, `CHECK`, `GATE`, `LOOP`, `RETRY`, `HALTED`, `WAIT`, `BRANCH`.
- `run-start <command> --resume <id>` resumes that run: it checks out the run's branch as a RESUME does (no dirty-tree check) → `BRANCH <b>` (when the run has one), then `RESUME <id>`. Exit 1 with a `fb.sh: …` message when the run does not exist, belongs to another command, or is finished. `--resume` without an id, or with `--new`, is a usage error (exit 2).

## v6 changes (runs side by side in one repo; kit 0.5.0, fb.sh compatible with v5 callers)

- `run-start <command> --new --worktree` (`--worktree` without `--new` first resumes the run of the worktree it is called from, never a run without a worktree) gives the run its own git worktree `.work/run-wt/<id>` (under the gitignored `.work/`, in the main checkout) on a new branch `flowbench/<id>`, made with `git worktree add -b` from a commit (no tracking). The main checkout is not touched: no checkout there and no dirty-tree check (its uncommitted changes cannot reach the run). `FLOWBENCH_BRANCH=off` does not apply (the worktree needs its branch); a folder that is not a git repo → exit 1.
  - Base: `FLOWBENCH_BASE` when it names a branch, else the main checkout's HEAD (the commit the app just dressed). When the main checkout is on a run branch (`flowbench/*`, left there by a run started without `--worktree`), the default branch instead (`default-branch` rules, local first, else `origin/<default>`), so a run never starts from another run's work. A base other than HEAD must hold HEAD's harness (`.flowbench/` and the lock), as in v3.
  - Output: `BRANCH flowbench/<id>`, `DIR <absolute path of the worktree>` (C:/… form on Git for Windows), then `RUN <id>`: the last line is still `RUN`/`RESUME`, so v5 prose and parsers keep working.
  - `run.env` gets `worktree=.work/run-wt/<id>` (relative to the main checkout) next to `branch=` and `base=` (the base's branch name, also when it was HEAD); the log line ends `in .work/run-wt/<id>`.
- **The run checkout.** A run's checkout is its worktree when `run.env` has `worktree=`, else the main checkout (every run started without `--worktree`, old runs included: unchanged behaviour). Whatever folder fb.sh is called from (main checkout, the run worktree, an item worktree):
  - `commit` stages and commits in the run checkout, so it lands on that run's branch.
  - `integrate` merges into the run checkout's current branch (`MERGE_HEAD` is looked up in its own git dir).
  - `dispatch`: a `workspace=main` agent runs in the run checkout; a `workspace=worktree` item's worktree (`.work/wt/<run>/<key>-<n>`, branch `flowbench/<run>-<key>-<n>`) is made from the run checkout's HEAD, i.e. the run branch.
  - `check`, `script` and `dispatch` verify the manifest, scripts, launcher, job and role against the lock **in the run checkout** (was: the main checkout). The run worktree is checked out from committed HEAD, so its harness matches its lock. Scripts still run in the caller's working directory.
  - When the worktree is gone (removed by hand), these exit 2 and name the fix: `run-start <command> --resume <id>`.
- Run state stays shared: `.work/runs/<id>/` in the main checkout for every run, found from any worktree through `git rev-parse --git-common-dir` as before. `state` prints the same lines (`BRANCH` from `run.env`).
- Resume:
  - `run-start <command> --resume <id>` of a run with its own worktree works from the main checkout or any worktree: it checks nothing out in the main checkout, makes the worktree again from the run branch when it is missing (`git worktree prune`, `git worktree add <wt> <branch>`), and prints `BRANCH <b>`, `DIR <path>`, `RESUME <id>`.
  - A plain `run-start <command>` (no `--new`, no `--resume`) resumes a run with its own worktree only when called from inside that worktree; inside a run worktree it considers only that run. From the main checkout it considers only runs without a worktree, as before (so the terminal's entry skill never lands in a run the app is driving).
- Two runs with their own worktrees do not share a branch, a checkout or a state folder, so they can work at once. The app (studio) always starts runs this way; the terminal entry skill keeps `run-start <command>` / `--new` (the main checkout, as in v5).
- Worktrees are not removed when a run finishes or is abandoned (the branch and its work stay); `git worktree remove .work/run-wt/<id>` cleans one up.

## v7 changes (optional settings, 2026-11-30)

- A manifest param may carry `"optional": true` (a target param the workflow marks "May be empty"). `preflight` prints `ok    config <name> (empty, optional)` when it is empty instead of failing; a set value prints `ok    config <name>` as before. Prose that uses it says it may be empty.

## v8 changes (copies keep their own files, 2026-11-30; docs/runs-copies.md)

- Copies of a dispatched nested workflow write their run files in their own folder: the compiler puts every run-folder path of that workflow (and the workflows it runs in place) under `copies/<copy>/` (`{copy}` in the manifest, `<copy>` in skills and jobs). The runner and its agents fill in the copy id from `Copy <copy>.` in their prompt.
- `gather <run> <out-relpath> <key> <relpath with {n}>` → writes one file at `<out-relpath>` from the copies' files (`{n}` = the copy number of `<key>.<n>`, from the `steps/<key>.<n>.status` files, in number order; copy 1 is always tried). Markdown and text: a `## <item>` section per copy, the item taken from the log's `STEP <key>.<n> start: <item>` line (its list marker dropped; `Item <n>` without one). `.json`: a JSON array of the copies' files. A copy without a file is left out. Logs `GATHER <key> <out-relpath> (<count>)` and prints the same. Exit 2 on a path outside the run or a template without `{n}`.
- The parent's dispatch step runs `gather` for each output when every copy is done (or after the first, `join: first`), so later steps read the merged file at the path they always had. A per-item or per-try output (`{item}`, `{attempt}`) is not merged: it stays in each copy's folder and readers get `copies/*/…` (a gate shows the `copies` folder).

## v9 changes (no protocol in the harness, 2026-12-01; docs/engine.md)

- `dispatch` is gone, with its launcher contract (`.flowbench/targets/<t>/launch.sh`), session folders and REPORT parsing: every run is walked by the platform's engine, which starts each agent itself over ACP. The compiler emits no launchers, job files or orchestrator skills, and puts no block in CLAUDE.md or AGENTS.md.
- `preflight` no longer checks an exec target's launcher; it still checks its permission file, its CLI and the trust it needs.

## In an engine run (ADR-0035)

The FlowBench engine runs the workflow itself, so in its runs `.flowbench/bin/fb.sh` reaches the **run kit** (`packages/engine-node/src/run-kit.sh`, put at `.work/engine/fb.sh` of the run checkout and of every worktree of the run, with `run.env` (`run=<id>`, `root=<run checkout>`) beside it; the entry point finds the kit of the folder it sits in, and the kit finds its run by where it sits. No `FLOWBENCH_*` variable reaches a process the workflow defines, QA P15-5). It answers only what a step's own code asks of its run:

- `config <name>` prints the value from the caller's `.flowbench/config.env` (exit 2 with the fix when it is not set).
- `default-branch` prints origin/HEAD, else `main` or `master` when it exists, else config.env `FLOWBENCH_DEFAULT_BRANCH` (exit 1 when none): **where the work will land**.
- `base` prints the commit the run started from (`base_commit` in the run's `run.env`): **where this run's work starts**. `base --branch` prints the branch whose head that was, and an empty line when the run started from a commit (a past run's work, or a run that continues another). Both exit 1 when the engine wrote no such line; anything else after `base` is a usage error (ADR-0059). A run started from another branch, or from a past run, starts from neither `default-branch` nor HEAD, so a script that diffs or rebases "its" work asks `base`.
- `path <run> <relpath>` prints `<run checkout>/.work/runs/<run>/<relpath>`; `put <run> <relpath>` writes stdin there → `PUT <relpath>`. Both take only this run (the one `run.env` beside the kit names) and a relative path with no `..`; a path may be given with its `.work/runs/<run>/` prefix.
- Anything else (`step`, `gate`, `check`, `script`, `attempt`, `feedback`, …) exits 2 saying the engine does it.

`.work/runs/<run>/` names the run's own files from the run checkout and from every worktree (a link the engine makes), so a script's arguments are passed exactly as written. `run.env` in the run's files holds `run`, `repo`, `branch`, `base` (the branch the run started from; the commit id when it started on none), `base_commit` (the full commit id the run is pinned to) and `base_branch` (the branch whose head that commit was; empty when it started from a commit). Read the last two through `fb.sh base`.
