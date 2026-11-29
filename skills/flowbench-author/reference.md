# FlowBench workflow reference (flowbench.workflow/v1)

The contract is `packages/schema/src/types.ts`; the JSON Schema is `get_schema` (MCP) or
`packages/schema/workflow.schema.json`. Rules and messages: `docs/04-architecture.md` §3.

## File

```json
{ "format": "flowbench.workflow/v1",
  "harness": { "name": "review-loop", "version": "0.1.0", "description": "…", "namespace": "" },
  "params": [{ "name": "test_command", "description": "…", "scope": "target", "value": "npm test" }],
  "library": { "agents": [], "skills": [], "rules": [], "artifacts": [], "scripts": [] },
  "workflows": [{ "id": "main", "name": "…", "description": "", "steps": [], "connections": [],
                  "layout": { "positions": { "start": { "x": 0, "y": 0 } } } }],
  "root": "main" }
```

- `root` is the workflow whose Triggers become slash commands. Other workflows are nested and run
  from a `workflow` block.
- `params` are used as `{{name}}` in text. `compile` = baked in; `target` = per repo, read at run
  time with `fb.sh config <name>`.
- `layout` is canvas only (not hashed). Never move positions you did not mean to.

## Library (primitives, referenced by name)

| Kind | Fields (required in bold) |
|---|---|
| agent | **name, description, system** (role prompt, Markdown), model (`sonnet`, `opus`, `haiku`, `inherit`, `claude-…`), effort, tools, disallowedTools, permissions {allow, ask, deny}, skills, rules, hooks [{event, matcher, script}], limits {maxTurns}, workspace (shared, worktree, readonly), memory, files |
| skill | **name, description, instructions** (SKILL.md body), invocation (auto, manual, both), allowedTools, context (inline, fork), files |
| rule | **name, text, appliesTo** (`"*"` or agent names), check (script) |
| artifact | **name, description, format** (markdown, json, code, diff, file, link), path (`.work/runs/{run}/…`, vars {run} {step} {item} {attempt}), template, validator (script), items (regex for list items) |
| script | **name, description, runtime** (bash, python3, node), **body**; exit code is the verdict |

## Blocks (`steps[]`)

All: **id** (slug, unique in the workflow), **kind**, **name**, description, inputs, outputs
(`[{name, artifact, required?}]`), reads (artifact types for context only).

| kind | Is | Own fields | Ports |
|---|---|---|---|
| trigger | where a flow starts; root = slash command | **on** (manual, called, schedule, event), command, argumentHint | outputs only |
| agent | Agent step: a Library agent doing a task | **agent, task**, doneWhen [{text, judgedBy}], limits, canAskHuman, peers, rules, skills | authored |
| script | runs a Library script, no session | **script**, args (`{{in.p}}` `{{out.p}}`), writes, timeoutSeconds | authored |
| check | Script · pass/fail: exit 0 → `pass`, else `fail` | **script**, args, timeoutSeconds | fixed: `in` → `pass` (same type), `fail` (`report` if the Library has it) |
| gate | a human decision in the session | **question**, decisions (default approve, reject), approvers | inputs authored; each decision is an output |
| workflow | a nested workflow as one block | **workflow** (id) | = the nested `called` Trigger's outputs and End inputs |
| end | where a flow finishes | result (success, failure, cancelled), deliver | inputs only |

`doneWhen.judgedBy` names a check or gate that comes **after** the step.

## Connections (`connections[]`)

`{id, kind, from: {step, port}, to: {step, port}}`

| kind | Means | Extra fields |
|---|---|---|
| handoff | passes an artifact; the receiver starts when all its handoffs are in | when |
| dispatch | starts new instances of the receiver and waits | forEach (source output listing items), fanOut (1–16), join (all, first) |
| message | a note to a running step; never starts it | |
| after | order only; **no ports** | |
| loop | go back; from a check `fail` or a gate decision | **maxAttempts** (1–20), onExhausted (step; default: halt, ask the human) |

## Checks you will meet most

| Rule | Means | Fix |
|---|---|---|
| S0 | not the schema (unknown key, bad slug, wrong type) | use the field names above |
| F1 | a name that is not in the Library / workflow | add it, or pick an existing one |
| C12 | a required input has no incoming handoff, dispatch or loop | connect it, or `required: false` |
| C13 | the two ends carry different artifact types, or a port is missing | match types |
| C14 (warning) | an output goes nowhere | connect it or remove it |
| C22 | a gate decision is not connected | connect it (often a loop back) |
| C26 | no Trigger or no End | add one |
| C27 | a step can never start | connect it from an earlier step |
| C1 / F7 | a loop starts at a step that cannot decide | start it at a check `fail` or a gate decision |
| C2 | a loop without maxAttempts 1–20 | set it |
| F6 | a cycle that is not a loop | make the back edge a loop |
| F8 | a check with `pass` or `fail` unconnected | connect both |
