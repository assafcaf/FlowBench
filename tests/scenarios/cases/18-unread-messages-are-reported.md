---
id: S18
title: Messages along a message connection are delivered as defined, and any never read are reported
area: engine, reporting
found: iteration 5 #8 (and its "read before it existed" note)
severity: Low
old_engine: open
workflow: workflows/doc-pass-v2.json (c4: message document-module.terms → glossary; glossary also gets a handoff from list-modules)
repo: three small JS modules (arrays.js, dates.js, strings.js)
needs: a mock glossary agent that finishes quickly; mock doc-writers that send terms later
---

## What happened

- Glossary started with the module list and ended at 12:37:06, which matches the definition: no wait was defined.
- The terms messages were gathered at 12:37:29 and never read.
- Glossary had read `terms/1.md` 28 s before that file existed.
- Nothing on the run page said so.

## What should happen

- The engine follows the definition: messages never start a step.
- Each message gets a delivered or not-delivered status, and is shown as such. For example: "2 messages to Glossary not read (Glossary had finished)".
- The post-run analysis view lists "input read before it existed" and "messages nobody read".

## How to check

- Each message has `delivered: true` only when the receiver was still running at that moment.
- No message event starts a new instance.
