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

- `root` is the main workflow. Each workflow has one Trigger: a manual one is a slash command (any
  workflow), a `called` one runs only from a `workflow` block.
- `params` are used as `{{name}}` in text. `compile` = baked in; `target` = per repo: the engine
  gives each agent step the values its text names; a script reads one with `fb.sh config <name>`.
- `layout` is canvas only (not hashed). Never move positions you did not mean to.

## Library (primitives, referenced by name)

| Kind | Fields (required in bold) |
|---|---|
| agent | **name, description, system** (role prompt, Markdown), model (`sonnet`, `opus`, `haiku`, `inherit`, `claude-…`), effort, tools, disallowedTools, permissions {allow, ask, deny}, skills, rules, plugins, hooks [{event, matcher, script}], limits {maxTurns}, workspace (shared, worktree, readonly), memory, files |
| skill | **name, description, instructions** (SKILL.md body), invocation (auto, manual, both), allowedTools, context (inline, fork), files |
| rule | **name, text, appliesTo** (`"*"` or agent names), check (script) |
| artifact | **name, description, format** (markdown, json, code, diff, file, link), path (`.work/runs/{run}/…`, vars {run} {step} {item} {attempt}), template, validator (script), items (regex for list items) |
| script | **name, description, runtime** (bash, python3, node), **body** (the whole script, never a wrapper around a file in another repository: the harness ships only the body); exit code is the verdict |
| plugin | **name, description, servers** [{**name, transport** (http, sse, stdio), url, headers (http/sse); command, args, env (stdio)}], docs (setup link). An agent lists it in `plugins`; its tools are `mcp__<server>__*`. **Never put a credential in it**: a token, key or password is written `${NAME}` (e.g. `"Authorization": "Bearer ${GITHUB_TOKEN}"`) and set where Claude Code runs; a remote server with OAuth needs nothing (sign in with `/mcp`). Jira: `{"name":"atlassian","transport":"http","url":"https://mcp.atlassian.com/v2/mcp"}`. `provides` (e.g. `["tracker"]`): the needs it can fill |

## Blocks (`steps[]`)

All: **id** (slug, unique in the workflow), **kind**, **name**, description, inputs, outputs
(`[{name, artifact, required?}]`), reads (artifact types for context only).

| kind | Is | Own fields | Ports |
|---|---|---|---|
| trigger | where a flow starts; manual = a slash command people run (any workflow; the main one must be), called = only as a block | **on** (manual, called, schedule, event), command, argumentHint | outputs only |
| agent | Agent step: a Library agent doing a task | **agent, task**, doneWhen [{text, judgedBy}], limits, canAskHuman, peers, rules, skills, needs (`["tracker"]`: a kind of tool each repo picks a plugin for; keep the task vendor-neutral), session (`"keep"`: a try a loop sends back goes on in its last session; default `"fresh"`; not for a worktree agent) | authored |
| script | runs a Library script, no session | **script**, args (`{{in.p}}` `{{out.p}}`), writes, timeoutSeconds | authored |
| check | Script · pass/fail: exit 0 → `pass`, else `fail` | **script**, args, timeoutSeconds | fixed: `in` → `pass` (same type), `fail` (`report` if the Library has it) |
| gate | a human decision in the session | **question**, decisions (default approve, reject), approvers | inputs authored; each decision is an output |
| workflow | a nested workflow as one block | **workflow** (id) | = the nested workflow's one Trigger's outputs and End inputs (the block enters there; a manual Trigger means people can also run it alone) |
| end | where a flow finishes | result (success, failure, cancelled), deliver | inputs only |

`doneWhen.judgedBy` names a check or gate that comes **after** the step. You may name it before
you add it (F1 until it exists); F12 says "not connected after it yet" until the wires are in.

## Connections (`connections[]`)

`{id, kind, from: {step, port}, to: {step, port}}`

| kind | Means | Extra fields |
|---|---|---|
| handoff | passes an artifact; the receiver starts when all its handoffs are in | when |
| dispatch | starts new instances of the receiver and waits | forEach (source output listing items), fanOut (1–16), join (all, first) |
| message | a note to a running step; never starts it | |
| after | order only; **no ports** | |
| loop | go back; from a check `fail` or a gate decision | **maxAttempts** (1–20), onExhausted (step; default: halt, ask the human) |

## Loops

- A loop starts at a check's `fail` port or a gate decision (usually `reject`) and needs
  `maxAttempts` (1–20). `onExhausted` names a step to go to when tries run out; default the run
  halts and asks the human.
- **Point it at the existing work input** of the step that should redo the work
  (`tests.fail` → `code.request`). The target port is only where the step re-enters; the step is
  started again with its usual inputs plus the feedback. Types need not match (C13 skips loops).
- **Feedback:** a gate's loop carries the reviewer's words. A check's loop carries its failure
  report: put `"{{out.fail}}"` in the check's `args` and the script gets the path to write the
  report to (with a `report` artifact type in the Library, `fail` carries it). Without that, the
  last lines of the script's output are the feedback. The engine gives it to the retried step
  with its prompt; no extra input is needed.

```json
{ "id": "tests", "kind": "check", "name": "Tests pass?", "script": "run-tests", "args": ["{{out.fail}}"] }
{ "id": "c4", "kind": "loop", "from": { "step": "tests", "port": "fail" }, "to": { "step": "code", "port": "request" }, "maxAttempts": 3 }
```

## Dispatch and fan-out

- `dispatch` starts new instances of the receiver. Without `forEach`: exactly one. With
  `forEach`: one per item of the source's **output port named by `forEach`** (usually the same as
  `from.port`); items are list lines or JSON array elements (artifact `items` narrows them).
- `fanOut` = instances at once (1–16, default 1 = one after another); `join` = `all` (default)
  or `first`.
- **Paths:** every instance writes to its artifact's `path`. Put `{item}` in the path of what the
  receiver outputs (`.work/runs/{run}/diff-{item}.md`), or the last instance wins (F18 warns).
  Parallel coders that edit the repo want `workspace: "worktree"` on their agent.

```json
{ "name": "diff", "description": "One fix", "format": "diff", "path": ".work/runs/{run}/diff-{item}.md" }
{ "id": "c3", "kind": "dispatch", "from": { "step": "triage", "port": "bugs" }, "to": { "step": "fix", "port": "bug" }, "forEach": "bugs", "fanOut": 3 }
```

## Params

`{{name}}` in text must be a param. Two scopes, pick one: `compile` (needs `value`; baked in, also
in script bodies) or `target` (per repository). In text an agent reads (agent system, skills, rules,
task, done-when) write a target param as `{{name}}`: the engine gives the step its value. Never tell
an agent to run fb.sh (error F26): agents get no run kit. A script body reads a target param with
`bash .flowbench/bin/fb.sh config <name>`, never as `{{name}}`.

## What a script may ask of its run

A script gets its arguments exactly as written; a run path (`.work/runs/<run>/…`) names the run's
file from wherever the step works. Through `bash .flowbench/bin/fb.sh` it may ask `config <name>`,
`default-branch` (where the work will land), `base` (the commit where this run's work starts;
`base --branch` the branch it came from, empty when the run started from a commit: a past
run's work, or a run that continues another, which starts from that run's last commit), `path <run> <relpath>` (where a run file is) and `put <run> <relpath>` (write
stdin there). Diff or rebase a run's own work against `base`, not `default-branch`: a run may
start from another branch or from a past run. `.work/runs/<run>/run.env` holds the run's `run`,
`repo`, `branch`, `base`, `base_commit` and `base_branch`. The
engine runs everything else (steps, gates, loops, commits): `fb.sh` refuses those calls.
An agent never runs `fb.sh` (error F26, ADR-0042): it reads and writes run files by the paths its
step names, the engine runs a rule's `check` and the validators after its turn, and a setting
reaches it as `{{name}}` filled in. Write a rule as intent only ("never commit to the default
branch") and put its proof in `check`. An agent must be able to do what it is told (error F27):
a command written as code needs Bash, outputs and questions need Write (or Bash).

## MCP results

- Every edit: `{ok, file, did, notes?, valid, errors, warnings, resolved, diagnosticsShown, diagnostics}`.
  `diagnostics` holds only the lines the edit made new or changed (`"new"`), or every line with
  `allDiagnostics: true` (`"all"`). A refusal: `{ok: false, error, validNames?}`; nothing written.
- `compile_preview`: `{hash, sourceHash, files: [{path, target?, bytes, policy}], content?}`.
  `hash` equals `flowbench compile --json`'s; `target` is where a payload file lands in a dressed
  repo; pass `content: ["payload/flowbench/jobs/main/code.md"]` for file texts (keyed by path).
- `explain_rule {id}` → `{id, level, summary, why, fix}`; `get_schema {part?}` → field meanings.

## Checks you will meet most

| Rule | Means | Fix |
|---|---|---|
| S0 | not the schema (unknown key, bad slug, wrong type) | use the field names above |
| F1 | a name that is not in the Library / workflow | add it, or pick an existing one |
| C12 | a required input has no incoming handoff, dispatch or loop | connect it, or `required: false` |
| C13 | the two ends carry different artifact types, or a port is missing | match types |
| C14 (warning) | an output goes nowhere | connect it or remove it |
| C22 | a gate decision is not connected | approve: forward or to the End; reject: a loop back |
| F21 | a step before a gate or check also reaches the step after it another way | remove that connection, or route it through the gate or check |
| C26 | no Trigger or no End; or more than one Trigger in a workflow | add one; for each extra Trigger make its own workflow (add_workflow, Trigger on manual: the command stays) and move the steps only it reaches there |
| C27 | a step can never start | connect it from an earlier step |
| C1 / F7 | a loop starts at a step that cannot decide | start it at a check `fail` or a gate decision |
| C2 | a loop without maxAttempts 1–20 | set it |
| F6 | a cycle that is not a loop | make the back edge a loop |
| F8 | a check with `pass` or `fail` unconnected | connect both |
| F18 (warning) | a step run per item writes to a path without `{item}` | add `{item}` to the artifact path |
| F19 (warning) | a script body only runs a file the harness does not carry | paste that file's content into the body |
| F20 (warning) | a sub-workflow (called Trigger) that no workflow uses | use it as a block, make its Trigger started by people (manual), or delete it |
