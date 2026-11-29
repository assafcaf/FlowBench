# Job: Write tests

Workflow "Build", step `write-tests` (state key `build.write-tests`). You run as the `test-designer` agent.
In paths below, `<run>` is the run id from your prompt.

## Inputs

- plan (plan: how the spec will be built): `.work/runs/<run>/plan.md`
- question (note: a question or remark from one agent to another, optional): notes from "Implement" arrive by SendMessage and in the run channel; see Messages.

## Task

Write failing tests for every behaviour in the plan and list them in the test suite. Answer owners' questions about the tests.

## Write these

- tests (test-suite: the tests written for the plan, one path per line): `.work/runs/<run>/tests.md`.

Create missing folders. Write only these files and the code your task asks for.

## Done when

- Each task has at least one test that fails before the change (judged afterwards by "Tests pass?", a script that passes on exit 0).

## Messages

- "Implement" (instances `implement-<n>`) may send you notes while you work. Before you report, run `bash .claude/flowbench/bin/fb.sh inbox <run> write-tests` and answer every note addressed to you with SendMessage to its sender.

## Rules for this job

- Before you report, prove rule no-main-push: `bash .claude/flowbench/bin/fb.sh script <run> build.write-tests.no-main-push -- bash .claude/flowbench/scripts/no-main-branch.sh` must end with `SCRIPT OK build.write-tests.no-main-push`. If it fails, fix the cause and run it again.

## If something is unclear

You cannot ask the user. Take the smallest safe reading, say which in your output, and carry on; report BLOCKED only when you cannot do the job at all.
If your prompt has a line `Retry <k>/<max>: <feedback>`, an earlier try was sent back: read the feedback (text, or the path of a report) first, fix what it names and keep what already worked.

## Report

End your reply with exactly one of these lines, and nothing after it:
- `REPORT write-tests DONE`: every file above is written and the done-when holds as far as you can tell.
- `REPORT write-tests BLOCKED <one sentence: what stops you>`
