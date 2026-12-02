---
id: S17
title: The closing notice tells the truth about the branch - commits, uncommitted files, or nothing
area: reporting
found: iteration 4 M6, iteration 5 #4
severity: Medium
old_engine: fixed in PR #78 (iteration 6: "Nothing was committed … 8 changed files are left uncommitted")
workflow: workflows/doc-pass-v2.json (no commit step; agents work in the shared run worktree) and workflows/ship-v2.json (commits and merges)
repo: any
needs: one run whose agents change files with no commit step; one that commits
---

## What went wrong

doc-pass ended "Done … Its work is on the branch", but the branch was still at the dress commit. Every change was uncommitted in the run worktree.

## What should happen

| Branch state at the end | The notice says |
|---|---|
| Commits | how many, and the branch name |
| Only uncommitted changes | how many files, and where |
| Nothing | nothing changed |

## How to check

- Compare `run-ended.notice` and `commits` with ground truth from git, `RunFacts.commits` and `RunFacts.uncommitted`.
