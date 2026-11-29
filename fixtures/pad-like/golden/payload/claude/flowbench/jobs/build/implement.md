# Job: Implement

Workflow "Build", step `implement` (state key `build.implement`). You run as the `owner` agent, one instance per item: you are `implement-<n>`, where `<n>` is the item number in your prompt.
In paths below, `<run>` is the run id from your prompt.

## Inputs

- tasks (task-list: one line per task: `- T<n>: <what> (owns: <paths>)`): your item is the `Item <n>:` line of your prompt, one entry of `.work/runs/<run>/tasks.md`. Work on that item only.

## Task

Implement the one task you were given. Run the tests (`test_command`) before you report.

`test_command` differs per repository (runs the target repository's tests): print it with `bash .claude/flowbench/bin/fb.sh config test_command`.

## Write these

- change (diff: the code change of one task): `.work/runs/<run>/changes/<n>.diff`.
- question (note: a question or remark from one agent to another): `.work/runs/<run>/notes/implement-<n>.md`. Only when you need to send a note; see Messages.

Create missing folders. Write only these files and the code your task asks for.

## Done when

- The task's tests pass (judged afterwards by "Tests pass?", a script that passes on exit 0).

## Messages

- To "Write tests" (agent instance `write-tests`): write your note to `.work/runs/<run>/notes/implement-<n>.md`, run `bash .claude/flowbench/bin/fb.sh post <run> implement-<n> write-tests ".work/runs/<run>/notes/implement-<n>.md"`, then send it with SendMessage to `write-tests`. If no answer comes (it may have finished), carry on with your best reading and say so in your output.

## Rules for this job

- Before you report, prove rule no-main-push: `bash .claude/flowbench/bin/fb.sh script <run> build.implement.<n>.no-main-push -- bash .claude/flowbench/scripts/no-main-branch.sh` must end with `SCRIPT OK build.implement.<n>.no-main-push`. If it fails, fix the cause and run it again.

## If something is unclear

You cannot ask the user. Take the smallest safe reading, say which in your output, and carry on; report BLOCKED only when you cannot do the job at all.
If your prompt has a line `Retry <k>/<max>: <feedback>`, an earlier try was sent back: read the feedback (text, or the path of a report) first, fix what it names and keep what already worked.

## Report

End your reply with exactly one of these lines, and nothing after it:
- `REPORT implement-<n> DONE`: every file above is written and the done-when holds as far as you can tell.
- `REPORT implement-<n> BLOCKED <one sentence: what stops you>`
