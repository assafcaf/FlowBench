# Review round 2 (verification of round-1 fixes by a full simulated run)

Result: 18/20 round-1 findings FIXED, #5 and #7 PARTLY. Simulated end to end on a dressed node repo with real worktrees, a clean and a conflicting integrate, interruptions after FAIL and reject, EXHAUSTED → halt → reset-loop.

New problems:
1. High, fb.sh run-start (~376): `git checkout -b flowbench/<id>` branches from current HEAD; run 2 carried run 1's unmerged work. Fix: branch from the default branch (origin/<default> if present, else local default), refuse when the tree is dirty.
2. High, fb.sh check/script (~655-683): manifest and script read from the caller's writable checkout; an agent can edit a script and run it via the allowlisted fb.sh (bypasses deny). Fix: verify sha256 of manifest + script against `.claude/flowbench.lock.json` in the main checkout (refuse on mismatch with a clear message); compiled settings deny Edit/Write on `.claude/flowbench/**` (and the lock).
3. Medium, build-run SKILL + reset-loop: attempt number resets so `--feedback-from reports/run-tests-1.md` picks the first failure; report files overwritten after reset and on outer loop passes. Fix: a per-run sequence that never resets; fb.sh prints the next report path (e.g. `fb.sh next-path <run> <relpath-template>`), and after a reset reuse stored feedback.
4. Medium, fb.sh commit `git add -A` sweeps unrelated user changes (.env, WIP) onto the run branch. Fix: run-start refuses (or asks) on a dirty tree; preflight warns on dirty tree.
5. Medium, Resume prose: dying after `ATTEMPT k` but before re-dispatch loses the Retry line. Fix: `state` prints `RETRY <loop> <k>/<max>` when a loop count > 0 and its step isn't done; Resume prose adds the Retry line + feedback.
6. Medium, integrate conflict can only halt for a hand merge. Fix: re-dispatch the conflicting item to its owner with "merge the run branch into yours and resolve" feedback, through a loop with a limit; halt when exhausted.
7. Low-medium: rule/lint sub-keys appear as `STEP … failed` and confuse the resume table. Fix: separate `CHECK <key> <status>` namespace in state.
8. Low: `state` doesn't print gate comments. Fix: print `GATE <key> <decision> "<comment>"`.
