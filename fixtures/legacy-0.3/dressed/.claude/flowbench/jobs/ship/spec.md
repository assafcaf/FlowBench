# Job: Write spec

Workflow "Spec to tested change", step `spec` (state key `ship.spec`). You run as the `spec-writer` agent.
In paths below, `<run>` is the run id from your prompt.

## Inputs

- request (request: the request as the person gave it): `.work/runs/<run>/request.md`

## Task

Write the spec for the request. Confirm each behaviour's example with the requester before you finish.

## Write these

- spec (spec: what must change: behaviours, each with a confirmed example): `.work/runs/<run>/spec.md`.
  Follow the template `.claude/flowbench/artifacts/spec.md`.
  Then check it: `bash .claude/flowbench/bin/fb.sh script <run> ship.spec.spec-lint spec-lint .work/runs/<run>/spec.md` must end with `SCRIPT OK ship.spec.spec-lint`; fix the file and run it again until it does.

Create missing folders. Write only these files and the code your task asks for.

## Done when

- Every behaviour has an example the requester confirmed (judged afterwards by "Approve spec", a person at a gate).

## Rules for this job

- Before you report, prove rule no-main-push: `bash .claude/flowbench/bin/fb.sh script <run> ship.spec.no-main-push no-main-branch` must end with `SCRIPT OK ship.spec.no-main-push`. If it fails, fix the cause and run it again.

## If something is unclear

If you need the user to decide or confirm something, end with `REPORT spec ASK <one question>`. You get the answer by message and carry on; ask one question at a time.
If your prompt has a line `Retry <k>/<max> · loop <loop>`, an earlier try was sent back. First run `bash .claude/flowbench/bin/fb.sh feedback <run> <loop>`: it prints why (a reviewer's words, or a failed check's report). Fix what it names and keep what already worked.

## Report

End your reply with exactly one of these lines, and nothing after it:
- `REPORT spec DONE`: every file above is written and the done-when holds as far as you can tell.
- `REPORT spec ASK <one question>`: you need the user's answer to go on.
- `REPORT spec BLOCKED <one sentence: what stops you>`
