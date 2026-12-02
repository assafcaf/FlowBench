---
id: S38
title: Every input and button has a unique, meaningful accessible name
area: app (accessibility)
found: iteration 5 #9, iteration 6 Low 7
severity: Low
old_engine: open
workflow: any
repo: any
needs: an accessibility-tree read of each screen (run page, cards, Run dialog, Abandon dialog, Inbox)
---

## What went wrong

- The question card's "Your reply" textarea has an empty `aria-label`. So do the Run dialog's inputs, the reject comment box and the Abandon dialog's "Why".
- The reject comment box is hidden behind "Add a note" until Reject is pressed.
- There are two "Send" buttons on the run page.
- A graph-node button "Approve spec · you decide" sits next to the real Approve. A script, or a screen-reader user, clicking the first "Approve" hits the graph node.

## What should happen

- Every form control has a label.
- Every action button's accessible name is unique on its screen and says what it does ("Approve: on to Plan").
- Graph nodes are not named like actions.
