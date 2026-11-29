# fb.sh contract (what compiled prose relies on; from T04)

- State keys: `<wf>.<id>`, dispatched instances `<wf>.<id>.<n>`. Run state lives under the MAIN checkout (`git rev-parse --git-common-dir`), so worktree agents share one run. A run is finished when a root End step is `done`.
- `preflight` → last line `PREFLIGHT OK` or `PREFLIGHT FAILED <n>`.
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
- `config <name>` prints the value from `.claude/flowbench/config.env`.

## v2 changes (after review round 1, docs/review/round-1.md) — both kit and compiler follow this

- Step statuses: `start | done | failed | rejected | blocked | skip`. `check` records `failed` on VERDICT FAIL; `script` records `failed` on SCRIPT FAILED; `gate` records `done` when the decision is the gate's advancing decision in manifest.json, else `rejected`. Resume rule (prose): `done`/`skip` → skip; `failed`/`rejected` → re-enter that row's retry (call `attempt`); `blocked` → ask the user: retry (`reset-loop`), or abandon (`abandon`); `start` → rerun the step.
- `check|script <run> <key> [--timeout s] [--stdout <relpath>] <script-name> [args…]`: script-name must be a script listed in manifest.json (file under `.claude/flowbench/scripts/`); anything else → usage error, exit 2. No more `-- <any command>`. Child commands run with the caller's locale (no LC_ALL=C leak) in their own process group; timeout kills the whole group (exit=124).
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
- Run ids sort numerically on resume (newest unfinished by mtime/sequence, not lexical).
