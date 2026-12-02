---
id: S37
title: Building a workflow in the editor and with the Assistant
area: editor
found: iteration 4 M4, M6 and Low; iteration 5 #9; iteration 7 (paused, two notes)
severity: Medium (M6), the rest Low
old_engine: open (not checked again)
workflow: start from an empty project
repo: none needed until Run
needs: a browser; the Assistant (a real model)
---

## Points seen

- **M6:** inserting an agent between Start and Done wires its output to `request`. Every first run then asks "ended without writing request.md", the gate shows request.md, and the agent's real output is never committed.
- **M4:** the editor gives no warning when a rule given to an agent requires a tool that agent doesn't have. In ship, the `run-files` rule requires Bash for 6 agents that have none, and they each stopped to ask for a shell.
- **Assistant:**
  - It asks "Open a draft so the assistant can change the project?" only after ~40 s of planning.
  - It cannot rename a workflow.
  - It can leave Done between other blocks, with crossing edges.
  - Its thread follows you across projects, showing another project's "Changed the draft · Undo".
  - In iteration 7 it showed "Working…" for ~15 s after "Kept view only: nothing was changed."
- **Editor:**
  - Changing an output's type doesn't update connected ports.
  - A new artifact or agent ignores the typed name, and rename fields aren't focused.
  - The plugin Command is prefilled with `npx`, and Tab adds an empty env row.
  - "Connect from…" defaults to the wrong port.
  - "New workflow" changes the URL but not the page.
  - A `/step/<id>` deep link falls back to the workflow.
  - React Flow warning #008 appears when edges point at renamed ports.
- **Versions:** "Save version" gives only a toast, and an old version can only be "Open as draft". Re-running v5 meant saving it again as v7.

## What should happen

- Connections follow the port the person picked.
- Diagnostics flag rule/tool mismatches, as the editor's own warnings, not as design advice.
- The Assistant asks for draft access before planning.
- Edges never point at ports that don't exist.
- An old version can be run as it is.
