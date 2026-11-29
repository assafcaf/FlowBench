---
name: write-plan
description: How to write a plan and a task list another agent can execute without asking.
user-invocable: false
---
# Writing a plan

You write two files: the plan (prose for people) and the task list (one line per task, read by a machine).

The plan:

1. Restate the goal in one sentence.
2. List the files that change and why.
3. End with the risks you see, one line each.

Never start a line of the plan with `- T` and a number: that shape is for tasks only.

The task list holds only task lines, nothing else:

- Split the work into tasks of at most 2 hours each.
- Write each task as one line: `- T<n>: <what> (owns: <paths>)`, numbered T1, T2, … in order.
