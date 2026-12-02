---
id: S25
title: An agent's question that lists choices offers them as answers
area: app
found: iteration 1 #10, iteration 2, iteration 3 (unchanged)
severity: Low
old_engine: open
workflow: workflows/stress.json (asker)
repo: any
needs: a mock asker whose question is "Which fruit should the notes be about?\n\n1. Apple\n2. Banana\n3. Cherry"
---

## What went wrong

The question item had a single answer, `reply` / "Send". The three choices were plain text, and the item had no `key`.

## What should happen

- Numbered or bulleted choices in a question are offered as one-click answers, with free text still possible.
- The answer reaches the agent's session word for word ("Banana").
- The item names its step.
