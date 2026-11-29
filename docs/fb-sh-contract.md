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
