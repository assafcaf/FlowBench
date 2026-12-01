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

1. `describe` the file, or `new_workflow` to start one: give it `description` and `input` (what the
   slash command takes, e.g. `{"name": "bug_report", "description": "The bug, in words"}`), so the
   Trigger already hands an artifact to the first step. `list_examples` / `get_example` for patterns.
2. Add the **Library first**: `add_library_entry` for artifact types, scripts, skills, rules,
   plugins (outside tools such as Jira; credentials only as `${NAME}`), then agents (an agent's
   skills, rules and plugins must exist before it). A step that must reach a tracker, docs or the
   like but should work with whichever one a repo uses `needs` the kind (`["tracker"]`) instead of
   its agent naming a plugin; Library plugins say what they `provides`.
3. Add blocks with `add_step` (`connectFrom: "code.change"` wires it in the same call), wire the
   rest with `connect` (it creates a missing port, named after the artifact it carries, and says
   so in `did`), close retries with `set_loop`. A `doneWhen` judge may be named before you add it.
4. Each edit returns `errors` / `warnings` totals, `resolved` (how many it fixed) and
   `diagnostics`: only the ones it made **new or changed** (`allDiagnostics: true` for all). Fix
   with `update_step`, `update_library_entry`, `disconnect` (by `id`), `remove_step`.
   `explain_rule` says what a rule id means and how to fix it; `get_schema` (`part: "connection"`,
   `"agent-step"`…) says what each field means.
5. `validate` until `valid: true` (warnings compile, errors do not), then `compile_preview` to
   see the files and hash, and `diff` against the previous version to see what changes.
   Refusals list what you may pick under `validNames`.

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
- **A loop goes back into the input the step already works from** (`tests.fail` → `code.request`),
  not into a new "feedback" input: the check's report or the reviewer's words travel along as
  feedback, and the types need not match. See [reference.md](reference.md#loops).
- **Fan-out:** a `dispatch` with `forEach` (the name of the source's output port that lists the
  items) runs the receiver once per item. Give every artifact that receiver writes a path with
  `{item}` (`.work/runs/{run}/diff-{item}.md`), or the instances overwrite each other (F18).
- Each workflow has exactly one Trigger and at least one End; every step must be reachable from the Trigger.
  Two slash commands (e.g. setup and run) are two workflows, each with its own manual Trigger.
- Ids and names are slugs (`spec-writer`); port names and gate decisions may also use underscores (`test_report`, `not-merged`).
- Do not invent block kinds, connection kinds or fields: the schema is strict (`get_schema`).
