---
name: no-main-push
applies-to: "*"
check: .flowbench/scripts/no-main-branch.sh
---
Commit only on the branch you were started on: never switch branches, never commit to the default branch, never push.
