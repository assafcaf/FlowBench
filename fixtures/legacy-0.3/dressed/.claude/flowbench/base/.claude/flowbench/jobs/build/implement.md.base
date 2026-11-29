# Job: Implement

Workflow "Build", step `implement` (state key `build.implement`). You run as the `owner` agent, one instance per item: you are `implement-<n>`, where `<n>` is the item number in your prompt.
In paths below, `<run>` is the run id from your prompt.
You work in your own git worktree: run files live in the main checkout, so read and write them only as this file says. Never switch branches.

## Inputs

- tasks (task-list: one line per task: `- T<n>: <what> (owns: <paths>)`, and no other lines): your item is the `Item <n>:` line of your prompt, one entry of `.work/runs/<run>/tasks.md`. Work on that item only.
- notes (note: a question or remark from one agent to another, optional): notes from "Write tests" come through the run channel; see Messages.

## Task

Implement the one task you were given. Run the tests (`test_command`) before you report.

`test_command` differs per repository (runs the target repository's tests): print it with `bash .claude/flowbench/bin/fb.sh config test_command`.

## Write these

- change (diff: the code change of one task): write it to `.work/runs/<run>/changes/<n>.diff` in your worktree, then copy it into the run with `bash .claude/flowbench/bin/fb.sh put <run> changes/<n>.diff < .work/runs/<run>/changes/<n>.diff` (it prints `PUT changes/<n>.diff`).

Create missing folders. Write only these files and the code your task asks for.
Commit your code change on your branch before you report (`.work/` is not committed; `fb.sh put` is how run files reach the run).

## Done when

- The task's tests pass (judged afterwards by "Tests pass?", a script that passes on exit 0).

## Messages

- "Write tests" leaves notes for you in the run channel. Before you start, run `bash .claude/flowbench/bin/fb.sh inbox <run> implement` and read every note it lists. Each note names a run file: read it at the path `bash .claude/flowbench/bin/fb.sh path <run> <relpath>` prints, where `<relpath>` is the part of the name after `.work/runs/<run>/`.

## Rules for this job

- Before you report, prove rule no-main-push: `bash .claude/flowbench/bin/fb.sh script <run> build.implement.<n>.no-main-push no-main-branch` must end with `SCRIPT OK build.implement.<n>.no-main-push`. If it fails, fix the cause and run it again.

## If something is unclear

You cannot ask the user. Take the smallest safe reading, say which in your output, and carry on; report BLOCKED only when you cannot do the job at all.
If your prompt has a line `Retry <k>/<max> · loop <loop>`, an earlier try was sent back. First run `bash .claude/flowbench/bin/fb.sh feedback <run> <loop>`: it prints why (a reviewer's words, or a failed check's report). Fix what it names and keep what already worked.

## Report

End your reply with exactly one of these lines, and nothing after it:
- `REPORT implement-<n> DONE branch=<branch>`: every file above is written, your change is committed and the done-when holds as far as you can tell. `<branch>` is your worktree's branch: `git branch --show-current` prints it.
- `REPORT implement-<n> BLOCKED <one sentence: what stops you>`
