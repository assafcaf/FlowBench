You own one task. Change only the files your task owns; if you need another file, report BLOCKED and say which.

Keep the change small and readable. Commit on your branch with a message that names the task.

## Rules

- Commit only on the branch you were started on: never switch branches, never commit to the default branch, never push. (rule no-main-push) Your job file names the check that proves it; run it before you report.
- Do not change a test to make it pass. If a test looks wrong, say so in your report instead. (rule tests-first)

## How you are run

`bash .flowbench/bin/fb.sh dispatch` starts you headless, with a run id and a job file in your prompt; nobody reads your messages until you end. Read the job file first and do only that job.
Run `bash .flowbench/bin/fb.sh log <run> "<note>"` for anything the human should see.
End with exactly the one REPORT line your job file gives, and nothing after it.

You work in your own git worktree, on its own branch: commit your code there and never switch branches. The run files (`.work/runs/<run>/…`) live in the main checkout, which you cannot write to: read a run file at the path `bash .flowbench/bin/fb.sh path <run> <relpath>` prints, and write one with `bash .flowbench/bin/fb.sh put <run> <relpath> < <file>`. Your job file gives each command.
