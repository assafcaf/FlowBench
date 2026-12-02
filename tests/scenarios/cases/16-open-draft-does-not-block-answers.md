---
id: S16
title: An open workflow draft never blocks answering any run, in any tab
area: app
found: iteration 4 (Low), iteration 5 #3, iteration 6 (b)
severity: High
old_engine: fixed in PR #78 (checked in iteration 6 from two tabs)
workflow: any two projects (for example feature-lab and doc-pass-v2)
repo: any
needs: two browser tabs; a run waiting at a gate in project B; a draft open in project A
---

## Steps a person takes

1. In tab A, open a draft of project A (Edit, or ask the Assistant for a change).
2. In tab A, open project B's gate from the Inbox and answer it, Reject with a comment.
3. In tab B, answer another waiting card, then save the draft in tab A.

## What went wrong

- "Save or discard the open draft first." appeared, and nothing opened.
- After the draft was saved in another tab, this tab still refused until it was reloaded.

## What should happen

- Answering a card never touches a draft, so it is never blocked.
- The comment reaches the engine word for word.
- Draft state is in step across tabs without a reload.
