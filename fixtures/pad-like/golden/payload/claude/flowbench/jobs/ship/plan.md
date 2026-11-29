# Job: Plan

Workflow "Spec to tested change", step `plan` (state key `ship.plan`). You run as the `planner` agent.
In paths below, `<run>` is the run id from your prompt.

## Inputs

- spec (spec: what must change: behaviours, each with a confirmed example): `.work/runs/<run>/spec.md`

## Task

Write the plan for the approved spec, then the task list. Use the write-plan skill.

## Write these

- plan (plan: how the spec will be built): `.work/runs/<run>/plan.md`.
- tasks (task-list: one line per task: `- T<n>: <what> (owns: <paths>)`): `.work/runs/<run>/tasks.md`.

Create missing folders. Write only these files and the code your task asks for.

## Done when

- Every behaviour of the spec maps to at least one task (judged afterwards by "Approve change", a person at a gate).

## Rules for this job

- Before you report, prove rule no-main-push: `bash .claude/flowbench/bin/fb.sh script <run> ship.plan.no-main-push -- bash .claude/flowbench/scripts/no-main-branch.sh` must end with `SCRIPT OK ship.plan.no-main-push`. If it fails, fix the cause and run it again.

## If something is unclear

You cannot ask the user. Take the smallest safe reading, say which in your output, and carry on; report BLOCKED only when you cannot do the job at all.
If your prompt has a line `Retry <k>/<max>: <feedback>`, an earlier try was sent back: read the feedback (text, or the path of a report) first, fix what it names and keep what already worked.

## Report

End your reply with exactly one of these lines, and nothing after it:
- `REPORT plan DONE`: every file above is written and the done-when holds as far as you can tell.
- `REPORT plan BLOCKED <one sentence: what stops you>`
