---
id: S24
title: Copies, and the agents and scripts inside them, can be told apart by their item
area: app
found: iteration 1 #6, #7 and #9, iteration 2 #6, iteration 4 (Low)
severity: Medium → Low
old_engine: copy steps and writer lanes fixed (PR #73); check and script lane titles are still paths or alike, and one title was `undefined`
workflow: workflows/copies.json (topics Red, Green, Blue), workflows/stress.json (no-todo script), workflows/feature-lab-v5.json
repo: any; one repo with spaces and unicode in its path (`u4 späce ü`)
needs: copies
---

## What went wrong

- Copy steps read "Note per topic · 1/2/3", and their lanes were three identical "writer (Write note)".
- Check lanes read `note-check (note.md check-4.md)` with no item. Elsewhere they read as absolute report paths, such as `u4 späce ü\.work\runs\…\copies\1\test-report-1-3.md`.
- The `no-todo` lane title was `null`, then `undefined`.
- Fan-out titles kept the raw list line, "- T1: Banana … (file: fruits/banana-nutri…".

## What should happen

- Every copy, and each agent and script lane inside it, is labelled with its item ("Red", "T1: Banana nutrition"), with no list markers and no file paths.
- Script lanes use the script step's name plus the item, for example "npm test passes? (copy 1)".
- No title is empty, null or undefined.
