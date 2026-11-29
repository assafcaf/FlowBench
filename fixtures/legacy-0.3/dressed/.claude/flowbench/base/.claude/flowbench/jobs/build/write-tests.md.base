# Job: Write tests

Workflow "Build", step `write-tests` (state key `build.write-tests`). You run as the `test-designer` agent.
In paths below, `<run>` is the run id from your prompt.

## Inputs

- plan (plan: how the spec will be built): `.work/runs/<run>/plan.md`

## Task

Write failing tests for every behaviour in the plan and list them in the test suite. If the owners need to know something the tests do not say (how to run them, a fixture they share), leave them a note.

## Write these

- tests (test-suite: the tests written for the plan, one path per line): `.work/runs/<run>/tests.md`.
- note (note: a question or remark from one agent to another): `.work/runs/<run>/notes/write-tests-1.md`. Only when you have a note to send; see Messages.

Create missing folders. Write only these files and the code your task asks for.

## Done when

- Each task has at least one test that fails before the change (judged afterwards by "Tests pass?", a script that passes on exit 0).

## Messages

- To "Implement" (it starts after you finish): write your note to `.work/runs/<run>/notes/write-tests-1.md`, then run `bash .claude/flowbench/bin/fb.sh post <run> write-tests implement ".work/runs/<run>/notes/write-tests-1.md"`. "Implement" reads it when it starts (every instance does); no answer comes back.

## Rules for this job

- Before you report, prove rule no-main-push: `bash .claude/flowbench/bin/fb.sh script <run> build.write-tests.no-main-push no-main-branch` must end with `SCRIPT OK build.write-tests.no-main-push`. If it fails, fix the cause and run it again.

## If something is unclear

You cannot ask the user. Take the smallest safe reading, say which in your output, and carry on; report BLOCKED only when you cannot do the job at all.
If your prompt has a line `Retry <k>/<max> · loop <loop>`, an earlier try was sent back. First run `bash .claude/flowbench/bin/fb.sh feedback <run> <loop>`: it prints why (a reviewer's words, or a failed check's report). Fix what it names and keep what already worked.

## Report

End your reply with exactly one of these lines, and nothing after it:
- `REPORT write-tests DONE`: every file above is written and the done-when holds as far as you can tell.
- `REPORT write-tests BLOCKED <one sentence: what stops you>`
