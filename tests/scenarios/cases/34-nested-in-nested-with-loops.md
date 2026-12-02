---
id: S34
title: A nested workflow inside a nested workflow inside copies, with check loops and a gate loop back to the copies
area: engine
found: iterations 5 and 6 (doc-pass, passing)
severity: n/a (keep it passing)
old_engine: passing
workflow: workflows/doc-pass-v2.json
repo: three JS modules without JSDoc (arrays.js, dates.js, strings.js)
needs: mock doc-writers; has-jsdoc check failing once in one module
---

## Workflow

- **main:** list-modules (script) → dispatch (forEach modules, fanOut 4) of `document-module`. In parallel, a glossary agent, with message c4 for terms.
- **publish-docs gate:** reject loops over c7 to document-module (max 2); approve → release-notes → Done.
- **document-module:** calls `check-docs` (add-jsdoc → has-jsdoc check, fail loops to add-jsdoc, max 2), then write-page.

## Steps a person takes

1. Start the run.
2. Reject "Publish docs?" with a comment.
3. Approve.

## What should happen

- 3 copies; the most at once ≤ 4, timed by agent turns.
- In each copy, check-docs runs to completion before write-page.
- The has-jsdoc loop stays within 2.
- The reject comment reaches every re-run document-module copy, as its feedback.
- Copy keys distinguish nested levels, for example `[2]` against `[2.1]`.
