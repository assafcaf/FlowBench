---
name: flowbench-author
description: Define or edit a FlowBench workflow (a flowbench.workflow/v1 workflow.json) — blocks, Library agents, skills, rules, artifact types, scripts, connections, loops and gates — then validate it and preview the compiled Claude Code harness. Use when asked to create, change, fix or review a FlowBench workflow, harness or workflow.json, or to turn a described process (steps, reviewers, approvals, retries) into one.
---

# Author a FlowBench workflow

A FlowBench workflow is **one JSON file** (`flowbench.workflow/v1`). The web app, the
`flowbench` CLI and you all read and write that same file; there is no other source of truth.
`flowbench compile` turns it into a Claude Code harness (agents, skills, job prompts, a runtime).

Concepts, every field and every rule: [reference.md](reference.md).
A complete small workflow to copy from: [example.workflow.json](example.workflow.json).

## Use the MCP tools when you have them

If tools from the `flowbench` MCP server are available (`describe`, `add_step`, `connect`, …),
use them instead of editing the JSON by hand. They pick references by name (an unknown name comes
back with the list of valid ones), keep the canvas layout and key order, write atomically, and
return the checks after every edit. Errors are expected while you build; the goal is `valid: true`.

1. `describe` the file (or `new_workflow` to start one; `list_examples` / `get_example` for patterns).
2. Add the **Library first**: `add_library_entry` for artifact types, scripts, skills, rules, then
   agents (an agent's skills and rules must exist before it).
3. Add blocks with `add_step`, wire them with `connect` (it creates missing ports, typed from the
   other end), close retries with `set_loop`.
4. Read the `diagnostics` each call returns; fix with `update_step`, `update_library_entry`,
   `disconnect`, `remove_step`.
5. `validate` until `valid: true` (warnings compile, errors do not), then `compile_preview` to
   see the files and hash, and `diff` against the previous version to see what changes.

## Without the MCP tools: edit the file, then run the CLI

```sh
flowbench validate workflow.json --json          # Diagnostic[]: rule, level, message, at
flowbench compile  workflow.json --out .work/harness
flowbench diff     before.workflow.json workflow.json
```

In this repository, run them as `npm run flowbench -- validate <file> --json` (after `npm run build`).
Loop: edit → `validate --json` → fix every `error` (read the `message`: it says what to do) →
repeat → `compile` and `diff` to preview. Keep the file formatted as `JSON.stringify(doc, null, 2)`
plus a final newline, keep existing key order and `layout.positions`, and change only what the task asks.

## Rules of thumb

- **Agent ≠ Agent step.** A Library agent (`library.agents[]`) is the reusable role: system prompt,
  model, tools. An Agent step (`kind: "agent"`) is a station in the flow: it names the agent and
  gives the **task**, ports and `doneWhen`. One agent can run many steps.
- **Every port carries an artifact type** from `library.artifacts`. Both ends of a handoff carry
  the same type.
- **Only a Script · pass/fail (`kind: "check"`) or a Gate decides pass or fail.** A loop must start
  at a check's `fail` port or a gate decision, and carries `maxAttempts` (1–20).
- Every Gate decision (default `approve`, `reject`) needs exactly one outgoing connection;
  usually `approve` hands off forward and `reject` loops back.
- Each workflow needs a Trigger and an End; every step must be reachable from the Trigger.
- Ids and names are slugs (`spec-writer`); port names use underscores (`test_report`).
- Do not invent block kinds, connection kinds or fields: the schema is strict (`get_schema`).
