# Review round 1 (independent, of the compiled pad-like harness)

Method: compiled fixtures/pad-like, dressed a throwaway repo, played the orchestrator by hand (reject → attempt, approve, 30 parallel log/post/script calls, failing check loop to EXHAUSTED → halt → RESUME, timeout, worktree). fb.sh concurrency held (no lost lines).

## Critical
1. Owners' code never reaches the tested checkout. owner.md `isolation: worktree`; each implement-<n> commits on its own worktree branch; nothing integrates them; "Tests pass?" and diff-stat run in main checkout. Fix: an integrate step after the Implement join (merge/cherry-pick each worktree branch onto the run branch in the main checkout; halt on conflict); record branch names in run state.
2. Owners can't write outputs: told to write `.work/` in main checkout, but Claude Code blocks Edit/Write to the main checkout from a worktree subagent (code.claude.com/docs/en/worktrees). Fix: `fb.sh put <run> <relpath> < file` (fb.sh resolves main checkout), drop the `git worktree list` instruction.
3. Dressed but uncommitted repo: worktrees only read-through .claude/skills|agents|commands, not .claude/flowbench/, and baseRef head = last commit, so tests just written aren't in owners' worktrees. Fix: preflight FAILS when harness files untracked/dirty (`git ls-files --error-unmatch`); orchestrator commits tests/inputs before dispatching owners; Write tests in a stage before Implement.
4. Interrupted after failure resumes as success: run_cmd always sets `done` (fb.sh ~398), gate always `done` (~303). Fix: `failed` on VERDICT FAIL/SCRIPT FAILED, `rejected` on non-advancing gate; resume rule in *-run SKILL.md must say what to do with failed/rejected/blocked.
5. `fb.sh script|check -- <anything>` is allowlisted → bypasses deny rules (verified git push ran). Fix: fb.sh takes a manifest script name (`fb.sh script <run> <key> <script-name> [args]`) and refuses others; check likewise.

## High
6. Gate reject comment deleted by the following attempt (clear_key). Fix: `loops/<loop>.feedback` written on attempt, never cleared; `fb.sh feedback <run> <loop>`.
7. `<attempt>` definition contradicts the Retry line (build-run SKILL ~32 vs ~89). Fix: fb.sh prints concrete paths (`fb.sh path <run> <step> <port>`) / attempt prints feedback path.
8. Exhausted loop unrecoverable; resume gives one free extra pass. Fix: `fb.sh reset-loop`, `fb.sh abandon`; on blocked step ask user retry/reset/abandon.
9. SendMessage round-trips fragile: reused instance names across retries; background resumes. Fix: names unique per attempt (implement-1-a2); "wait for its next REPORT"; no messages to write-tests after it reported.
10. Write tests and Implement share a stage but one feeds the other. Fix: separate stages (with commit between, see 3) or mark message best-effort.
11. no-main-push makes agents switch branches mid-run; scripts hard-code `main`. Fix: run-start/entry skill creates/checks out `flowbench/<run>` once; preflight warns on default branch; scripts read default branch from origin/HEAD or config.env.
12. Deliver needs push but push is denied. Fix: push → ask, or Deliver prints branch + `gh pr create` command for the user.
13. fb.sh timeout kills only direct child. Fix: process group + kill -TERM -- -pid; fallbacks.
14. fb.sh leaks LC_ALL=C into user commands. Fix: only for fb.sh internals.
15. Hook checks wrong checkout's branch (process cwd vs hook input .cwd). Fix: read .cwd from stdin JSON, `git -C "$cwd"`.
16. Plan bullets can become tasks. Fix: count only `^- T[0-9]+:` lines; write-plan says plan vs tasks explicitly.
17. Harness README install instructions are a dry run only; unknown flags accepted. Fix: show `--apply`; reject unknown flags.
18. `.claude/flowbench.base/` contains nested .claude-like skills/agents copies that Claude Code may lazily load as duplicate skills; also committed. Fix: store base copies as e.g. `.claude/flowbench/base/...` with a non-.md extension or gitignore them.
19. Orchestrator skills can be model-invoked without run id. Fix: body starts "If you were not given a run id, stop."
20. Smaller fb.sh: resume ordering lexical (-10 < -2); `halted` reason not printed by state; spec-lint assumes python3; spec-lint passes the unfilled template.

Valid per docs: subagent frontmatter fields, skill frontmatter, settings.json shape, nested workflow via Skill tool, skill sizes.
