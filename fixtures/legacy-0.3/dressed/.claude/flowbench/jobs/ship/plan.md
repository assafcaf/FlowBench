# Job: Plan

Workflow "Spec to tested change", step `plan` (state key `ship.plan`). You run as the `planner` agent.
In paths below, `<run>` is the run id from your prompt.

## Inputs

- spec (spec: what must change: behaviours, each with a confirmed example): `.work/runs/<run>/spec.md`

## Task

Write the plan for the approved spec, then the task list. Use the write-plan skill.

## Write these

- plan (plan: how the spec will be built): `.work/runs/<run>/plan.md`.
- tasks (task-list: one line per task: `- T<n>: <what> (owns: <paths>)`, and no other lines): `.work/runs/<run>/tasks.md`.
  Write each item as one line that matches the regular expression `^- T[0-9]+:`; no other line may match it.

Create missing folders. Write only these files and the code your task asks for.

## Done when

- Every behaviour of the spec maps to at least one task (judged afterwards by "Approve change", a person at a gate).

## Rules for this job

- Before you report, prove rule no-main-push: `bash .claude/flowbench/bin/fb.sh script <run> ship.plan.no-main-push no-main-branch` must end with `SCRIPT OK ship.plan.no-main-push`. If it fails, fix the cause and run it again.

## If something is unclear

You cannot ask the user. Take the smallest safe reading, say which in your output, and carry on; report BLOCKED only when you cannot do the job at all.
If your prompt has a line `Retry <k>/<max> · loop <loop>`, an earlier try was sent back. First run `bash .claude/flowbench/bin/fb.sh feedback <run> <loop>`: it prints why (a reviewer's words, or a failed check's report). Fix what it names and keep what already worked.

## Report

End your reply with exactly one of these lines, and nothing after it:
- `REPORT plan DONE`: every file above is written and the done-when holds as far as you can tell.
- `REPORT plan BLOCKED <one sentence: what stops you>`
