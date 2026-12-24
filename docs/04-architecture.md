# 04 · Architecture

How flowbench-compiler is built. Goal and decisions: `01-goal.md`. Screens: `03-product-design.md`.
Target shell: `research/pad-target-shape.md`. The frozen contract is
`packages/schema/src/types.ts`; this doc explains it and never contradicts it.

## 1 · Packages

npm workspaces, TypeScript strict, ESM, Node >= 20.

| Path · package | Depends on | Holds / exposes |
|---|---|---|
| `packages/schema` · @flowbench/schema | zod | `types.ts` (frozen), `runs.ts` (the runs API shapes), `zod.ts`, generated `workflow.schema.json`; `parseWorkflow(json) → {ok, value} \| {ok:false, diagnostics}` (S0) |
| `packages/core` · @flowbench/core | schema, @noble/hashes, node-diff3, yaml | **pure** (no fs, process, Date, randomness): `src/{graph,validate,compile,dress,edit,search,text}`; `validate`, `compile`, `planDress`, `planUndress`, `diffTrees`, `diagnosticLine`; `src/edit`: the edit model the app and MCP share (names, Library rename/usages, blocks, `newWorkflow`, `splitWorkflow`) |
| `packages/kit` · @flowbench/kit | schema, core | `files/**` (fb.sh, install.sh, uninstall.sh, README parts) + esbuild `bin/dress.mjs` → `KIT: KitFiles` (`src/kit.generated.ts`); `@flowbench/kit/node`: the node fs adapter around core's dress planner (also bundled into dress.mjs), the bash finder and the run engine install |
| `packages/cli` · @flowbench/cli | schema, core, kit | bin `flowbench validate\|compile\|dress\|undress\|diff`; reads and writes workflow files and harness folders (`loadTree`, `writeTree`); core, schema and web stay off disk, kit (`/node`), mcp and studio use node fs for their own jobs |
| `packages/mcp` · @flowbench/mcp | schema, core, kit, cli (`loadTree` only), @modelcontextprotocol/sdk, zod | stdio MCP server (bin `flowbench-mcp`, esbuild → `dist/server.js`): tools that read, edit, validate, compile-preview and diff a workflow file (§11) |
| `packages/studio` · @flowbench/studio | schema, core, kit, mcp, @agentclientprotocol/sdk, @agentclientprotocol/claude-agent-acp, @modelcontextprotocol/sdk, zod | the agent panel's server (§11.3): an ACP client, a connect middleware the web app's Vite dev server loads; the runs server (`src/runs`) |
| `apps/web` · @flowbench/web | schema, core, kit, @xyflow/react, zustand, fflate | the app; core runs in the browser |
| `examples/` | — | `pad-like/workflow.json`: the example the app opens with and the MCP `example` tool returns (equal to the fixture for now, tested); `demo/`, `dogfood/` |
| `fixtures/` | — | test inputs only: `pad-like/{workflow.json, workflow.v2.json, golden/}`, `invalid/<rule>-*.json`, `mock/pad-export.json` |
| `tests/e2e/` | cli, kit | dress e2e on throwaway git repos; Playwright for the web app |

Core takes the kit as an argument (`CompileOptions.kit`), so core never imports kit and the
build order is linear: schema → core → kit → cli → mcp; web.

## 2 · Input format (`flowbench.workflow/v1`)

Field by field in `types.ts` (§1). Summary:

| Key | Holds |
|---|---|
| `harness` | `name` (slug, lock key), `version` (semver), `description`, `namespace` (prefix for emitted agents/skills, default "") |
| `params[]` | `{name, description, scope: compile\|target, value}`; used as `{{name}}` in text |
| `library.agents[]` | `name, description, system` (role md), `model, effort, tools, disallowedTools, permissions{allow,ask,deny}, skills, rules, hooks, limits.maxTurns, workspace, memory, files` |
| `library.skills[]` | `name, description, instructions, invocation, allowedTools, context, files` |
| `library.rules[]` | `name, text, appliesTo (agents \| "*"), check (script)` |
| `library.artifacts[]` | `name, description, format, path` (template with `{run} {step} {item} {attempt}`), `template, validator` |
| `library.scripts[]` | `name, description, runtime (bash\|python3\|node), body` |
| `workflows[]` | `id, name, description, steps[], connections[], layout` |
| step (all) | `id, kind, name, description, inputs[{name, artifact, required}], outputs[], reads[]` |
| `trigger` | `on (manual\|called\|schedule\|event), command, argumentHint` |
| `agent` | `agent, task, doneWhen[{text, judgedBy}], limits, canAskHuman, peers, rules, skills` |
| `script` / `check` | `script, args ({{in.p}} {{out.p}}), writes, timeoutSeconds`; check ports fixed `in → pass, fail` |
| `gate` | `question, decisions (default approve, reject), approvers` |
| `workflow` / `end` | `workflow` (id) / `result, deliver` |
| connection | `id, kind, from{step,port}, to{step,port}, when`; loop: `maxAttempts, maxTokens, onExhausted`; dispatch: `forEach, fanOut, join` |

```json
{ "format": "flowbench.workflow/v1", "root": "ship",
  "harness": {"name": "ship", "version": "0.1.0", "description": "Ticket to reviewed PR"},
  "params": [{"name": "test_command", "scope": "target", "value": "npm test", "description": "Runs the tests"}],
  "library": {"skills": [], "rules": [], "scripts": [],
    "agents": [{"name": "planner", "description": "Turns a ticket into a plan", "model": "sonnet",
                "system": "You plan changes. ...", "tools": ["Read", "Grep", "Glob", "Write"]}],
    "artifacts": [{"name": "ticket", "format": "markdown", "description": "The request"},
                  {"name": "plan", "format": "markdown", "description": "Steps to build"}]},
  "workflows": [{"id": "ship", "name": "Ship a ticket", "description": "", "steps": [
    {"id": "start", "kind": "trigger", "name": "Ship", "on": "manual", "argumentHint": "<ticket>",
     "outputs": [{"name": "ticket", "artifact": "ticket"}]},
    {"id": "plan", "kind": "agent", "name": "Plan", "agent": "planner", "task": "Write the plan.",
     "inputs": [{"name": "ticket", "artifact": "ticket"}], "outputs": [{"name": "plan", "artifact": "plan"}],
     "doneWhen": [{"text": "Every criterion has a step", "judgedBy": "approve"}]},
    {"id": "approve", "kind": "gate", "name": "Approve plan", "question": "Build this plan?",
     "inputs": [{"name": "plan", "artifact": "plan"}]},
    {"id": "done", "kind": "end", "name": "Done", "inputs": [{"name": "plan", "artifact": "plan"}]}],
   "connections": [
    {"id": "c1", "kind": "handoff", "from": {"step": "start", "port": "ticket"}, "to": {"step": "plan", "port": "ticket"}},
    {"id": "c2", "kind": "handoff", "from": {"step": "plan", "port": "plan"}, "to": {"step": "approve", "port": "plan"}},
    {"id": "c3", "kind": "handoff", "from": {"step": "approve", "port": "approve"}, "to": {"step": "done", "port": "plan"}},
    {"id": "c4", "kind": "loop", "from": {"step": "approve", "port": "reject"}, "to": {"step": "plan", "port": "ticket"},
     "maxAttempts": 3}]}]}
```

`zod.ts` mirrors `types.ts` (`satisfies z.ZodType<WorkflowFile>` + an `expectTypeOf` equality test);
`npm run schema` writes `workflow.schema.json` with `z.toJSONSchema` (draft 2020-12) [R3].

## 3 · Validation rules

`validate(file) → Diagnostic[]` (sorted: errors first, then workflow, step order). `C` = compiler
model rule, `F` = new here. `S0` = schema (zod path + message). All are errors unless marked W.
Messages name steps by name in quotes; the table shows the template.

| Id | Rule | Message template |
|---|---|---|
| S0 | File matches `flowbench.workflow/v1` | `The file is not a FlowBench workflow: <path> <zod message>.` |
| F1 | Every reference resolves (agent, skill, rule, artifact, script, workflow, port, peer, judgedBy, onExhausted, param) | `Step "Plan" uses agent "planer", which is not in the Library. Pick one of: "planner", or add the agent to the Library.` |
| C16/F2 | Ids/names unique: steps and connections per workflow, workflows, Library names per kind | `Two steps in "Ship a ticket" have the id "plan". Give one a new id.` |
| F3 | No two emitted files share a target path (after the name prefix, `harness.namespace`) | `Skill "ship" and the command of Trigger "Ship" both become .claude/skills/ship/. Rename one, or set a name prefix.` |
| F4 W | Emitted name shadows a Claude Code built-in (general-purpose, Explore, Plan; init, review…) | `Agent "Plan" has the name of a built-in agent; set a name prefix or rename it.` |
| C26 | exactly 1 Trigger and ≥ 1 End per workflow, whether it is the main one, started or used as a block (several ways in = several workflows; fix `split-workflow`, core `splitWorkflow`); the main workflow can be started (manual/schedule/event); a block enters at its workflow's Trigger (`called` = only as a block, manual = people can also start it alone) | `Workflow "Build" has no End. Add an End block and connect it.` · `"PAD line" has 2 Triggers; a workflow starts at one. Move each extra Trigger, with the steps only it reaches, into its own workflow.` |
| C25 | Trigger has no inputs; End has no outputs; check/gate ports are not authored | `Trigger "Ship" has an input. Triggers only start a flow; remove the input.` |
| C12 | Every required input has an incoming handoff, dispatch or loop | `Input "plan" of "Review" is not connected. Connect it, or mark it optional.` |
| C13 | Both ends carry the same artifact type; `after` has no ports, others need both | `"Plan" sends a plan into "tests" of "Write tests", which takes a test-list. Connect matching types.` |
| C14 W | An output nobody reads (no outgoing connection, not an End input) | `Output "notes" of "Plan" goes nowhere. Connect it or remove it.` |
| C27 | Every step reachable from a Trigger over starting connections (handoff, dispatch, after, loop; a loop also reaches its `onExhausted` step) | `"Review" can never start: nothing hands off to it. Connect it from an earlier step.` |
| F5 W | Every step reaches an End | `Nothing after "Notify" leads to an End; the run would stop there.` |
| F6 | No cycle of non-loop connections | `Plan → Review → Plan form a cycle that is not a loop. Make the connection back a loop with a number of tries.` |
| C2 | A loop has `maxAttempts` 1–20, or 1–100 with a token budget (`maxTokens`, ADR-0069) | `The loop from "Approve plan" back to "Plan" has no limit on tries. Set how many tries are allowed.` |
| C1/F7 | A loop starts at a check `fail` port or a gate decision (only these decide pass/fail) | `The loop from "Build" starts at a step that cannot decide pass or fail. Start it at a Script · pass/fail "fail" or a Gate decision.` |
| F8 | A check has both `pass` and `fail` connected | `"Tests pass?" has no connection on "fail". Connect it to a retry loop, a Gate or an End.` |
| C22 | Every gate decision has exactly one outgoing connection | `Decision "reject" of "Approve plan" is not connected. Connect it (usually a loop back).` (the first decision: "usually a handoff to the next step or an End") |
| F21 | Nothing before a Gate or a Script · pass/fail reaches the steps after its first decision (approve, pass) without going through it, over starting connections (a loop back is not a way around; an End only collects, so it is not guarded) | `"Plan" reaches "Build" without going through Gate "Approve plan". Route it through the gate, or remove the connection.` (a longer way: `… reaches "Build" through "Sketch" without …`) |
| C21 | `forEach/fanOut/join` only on dispatch; `maxAttempts/maxTokens/onExhausted` only on loop | `Connection c3 is a handoff but sets fanOut. Only dispatch connections fan out.` |
| F35 | An agent step that keeps its session between tries (`session: keep`, ADR-0063) does not run an agent that works in a worktree: each try gets its own | `"Plan" keeps its session between tries, but its agent works in a worktree, and each try gets a new one. Start each try fresh, or give the agent a shared workspace.` |
| F36 W | An agent step that keeps its session is gone back over by a loop of its own workflow (between where the loop goes back to and where it starts) | `"Plan" keeps its session between tries, but no loop goes back to it, so it has only one try. Connect a loop back to it, or start each try fresh.` |
| F37 | A token limit (`limits.maxTokens` on an agent or an agent step, or a loop's `maxTokens`, ADR-0069) is a whole number from 1,000 to 100,000,000 | `"Implement" may spend 500 tokens a try. Set a limit between 1,000 and 100,000,000 tokens, or none.` |
| F9 | `forEach` names an output of the dispatch source; `fanOut` 1–16 | `Dispatch to "Implement" loops over "tasks", which "Plan" does not output.` |
| F10 | Dispatch depth ≤ 3 from the main session (Claude Code nesting limit [R6]); an agent that dispatches must not disallow `Agent` | `"Implement" would run 4 levels below the main session; Claude Code allows 3. Dispatch it from a higher step.` |
| C18/C19 | Peers exist, are agent steps in the same workflow, and have no connection with that step | `"Backend" and "Frontend" are peers and also connected. Keep one.` |
| C29 | A workflow cannot contain itself, directly or deeper | `Workflow "Build" contains itself through "Fix". Remove that block.` |
| F11 | *Retired (ADR-0052).* A Workflow block's ports are derived from the workflow it runs, so they cannot differ from it. | — |
| C24 | Script outputs: each `writes` key is an output port | `"Lint" writes "log", which is not one of its outputs.` |
| F12 | `doneWhen.judgedBy` is a check or gate downstream of the step | `"Plan" is judged by "Lint", which runs before it. Pick a check or gate that comes after.` (not wired yet: "…which is not connected after it yet. Connect …") |
| C4 | Every `{{name}}` is a declared param; compile params have a value; target params not used in script bodies (they read `fb.sh config`) | `Task of "Plan" uses {{tracker}}, which is not a param. Add it under Params: scope "compile" with a value (baked into the harness), or scope "target" (set per repository; the engine gives an agent its value, and a script reads it with fb.sh config tracker).` |
| F13 | Artifact `path` relative, no `..`, not under `.claude/`; `{run}` present if under `.work/runs/`; no variable but `{run}`, `{step}`, `{item}`, `{attempt}` | `Artifact "plan" has path "/tmp/plan.md". Use a repo-relative path such as .work/runs/{run}/plan.md.` |
| F14 | Agent model is an alias or `claude-…` id | `Agent "planner" uses model "gpt-5". Pick sonnet, opus, haiku, inherit or a claude- model id.` |
| F15 W | Tool names known or `mcp__…`; hook events known | `Agent "planner" lists tool "Grepp", which Claude Code does not have.` |
| F16 W | `schedule`/`event` triggers compile as slash commands people start | `Trigger "Nightly" runs on a schedule; this version makes it started by people instead, as the slash command /nightly.` |
| F17 W | A message's receiver can be running when it is sent (same or later stage, or a peer) | `"Review" may not be running when "Build" messages it; the note waits in the channel.` |
| F18 W | A step dispatched once per item (`forEach`) writes each output to a path with `{item}` | `"Fix" runs once per item of "bugs" (dispatch c4), but every instance writes its output "diff" to .work/runs/{run}/diff.md, so they overwrite each other. Give artifact "diff" a path with {item}, such as .work/runs/{run}/diff-{item}.md.` |
| F19 W | A library script carries its own logic, not only a call to a file the harness does not ship | `Script "profile-proof" only runs .pad/scripts/profile-proof.sh, a file the harness does not carry, so it fails in every repository that lacks it. Put that file's content in the script body (in the Library: Edit, then Import a file).` |
| F22 | A plugin server can be reached: a remote one (`http`, `sse`) has a `url`, a local one (`stdio`) a `command`, and no fields of the other kind | `Plugin "jira" is a remote server with no address. Set its URL, e.g. https://mcp.example.com/mcp.` |
| F23 | A plugin holds no credential: a header or env value whose name says token, key, secret, password or auth is only `${NAME}` (an optional `Bearer `/`Basic ` in front), and no value anywhere has the shape of a known token | `Plugin "github" holds a credential in its header "Authorization". Workflows never store credentials: write \`Bearer ${GITHUB_TOKEN}\` instead and set GITHUB_TOKEN where the agent runs, or remove it to sign in with OAuth.` |
| T10 | An agent with hooks runs only on a harness that runs its hooks in an engine run (QA P15-5): by capability, the machine's readiness (`hooks`) when checked against one, else what FlowBench proved of the harness (`HOOKS_HEADLESS`, proven by `tests/docker/harnesses.ts`: Codex none). Permissions are not affected | `"Implement" runs agent "owner" on Codex, which does not run hooks in an engine run, so its PreToolUse hook "no-main-branch" would never run and the rule it keeps would not hold. Move this rule to a permission, or run "owner" on a harness that enforces hooks.` |
| T9 | An agent step is given tool servers (its needs', its agent's plugins') only on a harness that takes them (ADR-0047): by capability, the machine's readiness (`toolServers`) when checked against one, else the harness's default (`TOOL_SERVERS`: Pi none) | `"Fix" needs a tracker, but its agent "fixer" runs on Pi, which takes no tool servers. Run "fixer" on a harness that does, or take the needs off the step.` |
| T11 | An agent step that keeps its session runs on a harness that can continue one (ADR-0063): the harness's declared default `SESSION_RESUME` (assumption K10), each `true` proven by the pinned ACP agent's recorded `initialize` (`sessionCapabilities.resume` or `loadSession`). Claude Code, Codex and Pi all can today | `"Plan" keeps its session between tries, but its agent "planner" runs on Pi, which cannot continue a session, so every try after the first would stop. Start each try fresh, or run "planner" on a harness that can continue one.` |
| F20 W | A sub-workflow (its Trigger is `called`) is used as a block somewhere | `Sub-workflow "Hotfix" is not used by any workflow, so it never runs. Use it as a block in a workflow, or make its Trigger started by people (a slash command) so it can run on its own.` |
| F26 | Text an agent reads (system, rules, skills, task, done-when) names none of the platform's plumbing (`fb.sh`, `.flowbench/bin/`, `SCRIPT OK`): the engine runs checks, fills settings and gives run files (ADR-0042) | `Rule "run-files" names the platform's own run kit (fb.sh), which is not the workflow's to call. Say what the agent must do or never do, and leave how it is proven to the platform: …` |
| F27 | An agent can do what it is told: a command written as code needs Bash (a prohibition does not); outputs and a question for the person need Write/Edit (not read-only) or Bash; a step's extra skills and peers need Skill and SendMessage, and its needs and its agent's plugins their servers' tools (`mcp__<server>` or `mcp__<server>__*`), never denied (ADR-0042) | `Rule "lint-first" tells agent "planner" to run \`./scripts/lint.sh --fix\`, but it has no Bash tool, so it cannot. Give agent "planner" the Bash tool, or say it without a command (the engine runs the workflow's scripts and checks itself).` |
| F28 | A workflow that passes every other rule makes a run plan the engine accepts (`checkRunPlan`), so a valid workflow can always run | `This workflow cannot run as written: split.do item list has {attempt}, which is not filled there; … Change the artifact paths or texts it names so every {…} is one the engine fills there.` |
| F29 | An input with no type takes the type of the wires into it (handoff, dispatch, message); when they carry different types it has none, and the validator names them (ADR-0052) | `Input "in" of "Review" gets plan from "Planner" and tasks from "Writer", so it has no type. Give the input a type, or make the wires carry one type.` |
| F30 W | No two blocks of a workflow show the same name. A block's name is derived from what it runs unless the person typed one; derived names are numbered apart (ADR-0052) | `Two blocks in "Main" are named "Approve". Runs show blocks by name: rename one, or clear its name so it shows the one it gets from what it runs.` |
| F31 | A workflow has a step between its Trigger and its End, so a run of it does some work (QA (p)). A started workflow with no step is F34 instead when another started workflow of the version has steps; a workflow a block runs is always F31 | `"Hotfix" has no step between its Trigger and its End, so a run of it would do nothing. Add a block on the wire.` |
| F32 | An agent step has a task: what its agent is told to do (QA (p)) | `"Plan" has no task, so its agent is not told what to do. Write the task: what this step does.` |
| F33 W | An agent some block runs has a role prompt; it still runs from the task alone (QA (p); was the web's W3) | `Agent "planner" has no role prompt, so the blocks that run it work from their task alone. Write its role prompt in the Library.` |
| F34 W | Runnability is per entry (QA P13-1, ADR-0048 amendment): a started workflow with no step, beside another started workflow that has steps, cannot be started; the version still compiles and the plan's entries leave it out | `"Main" has no step between its Trigger and its End, so it cannot be started; runs start at the other started workflows. Add a block on its wire to run it.` |
| M1 | (with a machine's readiness, ADR-0046) the machine runs an agent for every harness the workflow uses, and its program is there | `This workflow runs agents on Codex, and this machine runs no Codex agent. Add it in Settings › Runs (or FLOWBENCH_ENGINE_AGENTS).` |
| M2 | Every harness the workflow uses is signed in where it runs, when its agent can say (ACP `auth/status`, the harness's readiness command, or a session opened just to check, AC21) | `Claude Code is not signed in where FlowBench runs it. Sign it in (docs/docker.md, "Sign in"), then check again in Settings › Runs.` |
| M3 W | FlowBench can't tell whether a harness is signed in: its agent does not say and no readiness command is set | `FlowBench can't tell if Pi is signed in. If it is not, its first step stops. Give it a readiness command in Settings › Runs to check.` |
| M4 | Every agent given a remote (http/sse) tool server runs on a harness whose ACP agent takes remote servers | `the run's tracker is the tool server "jira-mcp", reached over HTTP, and Pi's agent takes only local (stdio) servers. …` |
| M5 | Every `${NAME}` a bound tool server reads has a value on the machine (Settings › Runs, or the engine's environment) | `The tool server "jira-mcp" (the run's tracker) needs JIRA_TOKEN, and this machine has no value for it. Set JIRA_TOKEN in Settings › Runs.` |
| M6 | Every tool server a run binds is defined, and a local one's program is on the machine | `The tool server "gh" (the run's tracker) runs "gh-mcp", which is not on this machine. …` |
| M7 | (P7-3, AC23) Every tool server a run binds, where it was checked, can serve: an MCP client's `initialize` and `tools/list` answered, not HTTP 401/403, not unreachable | `The tool server "tracker" (the run's tracker) needs a sign-in: it answers HTTP 401 without a sign-in it takes. Set its token in Settings › Runs, then check again.` |
| M8 | (P15-6, warning) Every token a run's tool server acts as is limited to what runs need: one whose shape (`TOKEN_SHAPES`) says it reaches all its owner can reach is said (ADR-0047 amendment 1) | `GITHUB_TOKEN, which the tool server "github" (the run's tracker) acts as, is a token that reaches every repository its owner can reach, and the run's agents can act on all of it. Set a fine-grained token limited to the repositories runs need in Settings › Runs.` |
| M9 | (P13-2, warning) Every tool server the machine defines (FLOWBENCH_ENGINE_SERVERS) is defined by a Library plugin too: the machine's entry only replaces one by name (ADR-0047) | `"mock-tracker" is set on the engine but no Library plugin defines it, so no step can use it. Define it in the Library (Settings › Runs offers it), and the engine's entry replaces that definition when a step runs.` |

Compile refuses (`ok:false`) on any error. Warnings compile. The CLI prints
`error C22 ship/approve: Decision "reject"…`, one per line, and `--json` prints `Diagnostic[]`.

## 4 · Compile algorithm

`compile(file, {kit, compilerVersion}) → CompileResult`. Pure and deterministic.

1. **Parse + validate.** zod (S0), then §3. Stop on errors.
2. **Normalise.** Apply defaults (types.ts), add fixed ports (check `in/pass/fail`, gate decisions),
   type them from the input, apply `namespace` to agent and skill names, substitute compile params.
3. **Graph per workflow** (`core/src/graph`, shared with validate). Starting edges = handoff,
   dispatch, after. Loop edges are kept aside. Kahn's topological sort with ties broken by step order
   in the file; `stage(s) = 1 + max(stage(pred))`, triggers at 0. Steps in one stage with no edge
   between them are parallel: the prose says "start them in one message".
4. **Depth.** `depth(s)` = dispatch hops from a step run by the orchestrator (orchestrator-run =
   triggers, scripts, checks, gates, nested-workflow blocks, and agent steps reached by handoff/after).
5. **Loops.** Each loop edge → a `ManifestLoop` with counter `loops/<id>.count`; prose before the
   back edge: run `fb.sh attempt $RUN <id> <max>`; `ATTEMPT n/max` → go back with the failing
   report as feedback; `EXHAUSTED` → `onExhausted` step, else `fb.sh halt` and ask the human.
6. **Dispatch.** `forEach` → "read the items in `<path>`; dispatch one `<agent>` per item, at most
   `fanOut` at once, names `<step>-<n>`; continue when all (or the first) report". Done by the
   source: the orchestrator if the source is orchestrator-run, else the source agent's job file
   carries the instruction and the agent gets `Agent` in `tools`.
7. **Nested workflows.** Each workflow compiles to its own orchestrator skill `<ns><id>-run`. A
   workflow block reached by handoff → parent prose "use the Skill tool: `<ns><id>-run` with run
   `$RUN`" (inline, same session). Reached by dispatch → one generated `<ns>workflow-runner` agent per
   item, told to follow that skill (counts one depth level).
8. **Emit** files per block kind (table below), each through a `LineWriter` that tags every line with
   an `Origin`. Kit files are copied with `origin {kind:'kit', id:path}`.
9. **Assemble.** manifest.json, settings fragment, CLAUDE.md block, README, VERSION,
   `harness.lock.json`, `harness.json` (canonical), `origins.json`. Sort files, sha256 each, tree hash.

| Source | Files (harness paths; `payload/claude/` lands in `<target>/.claude/`) |
|---|---|
| root Trigger | `payload/claude/skills/<ns><command>/SKILL.md` — entry skill, `disable-model-invocation: true`, `argument-hint` |
| Workflow | `payload/claude/skills/<ns><id>-run/SKILL.md` — orchestrator, `user-invocable: false` |
| Agent step | `payload/flowbench/jobs/<wf>/<step>.md` — job file |
| Library agent (used) | `payload/claude/agents/<ns><name>.md` (+ `flowbench/files/<name>/…`) |
| Library skill (used) | `payload/claude/skills/<ns><name>/SKILL.md` + files |
| Rule | baked into each agent it applies to; also `payload/flowbench/rules/<name>.md` |
| Artifact type | `payload/flowbench/artifacts/<name>.md` when it has a template |
| Script (used) | `payload/flowbench/scripts/<name>.{sh,py,mjs}`, executable, one allow rule |
| Gate, End, Check, Script step | prose sections in the orchestrator; no file of their own |
| target params | `payload/config.env` (policy `once` → `.flowbench/config.env`) |

Snippets (golden files are the full truth). **Agent file:**
```md
---
name: planner
description: Turns a ticket into a plan
tools: Read, Grep, Glob, Write, Bash
model: sonnet
---
You plan changes. ...

## Rules
- Never push to main. (rule no-main-push)

## How you are run
You are dispatched with a run id and a job file. Read the job file first and do only that job.
Run `bash .flowbench/bin/fb.sh log <run> "<note>"` for anything the human should see.
End with exactly the one REPORT line your job file gives.
```
**Job file** `jobs/ship/plan.md`: `# Job: Plan` · Inputs (paths) · Task (the step's `task`) ·
Write these (port, artifact, path, template) · Done when (criterion — judged by "Approve plan") ·
Report: `REPORT plan DONE` or `REPORT plan BLOCKED <one sentence>`.
**Entry skill** `skills/ship/SKILL.md`: frontmatter `name: ship`, `description`, `argument-hint: "<ticket>"`,
`disable-model-invocation: true`; body: run `fb.sh run-start ship "$ARGUMENTS"` (prints `RUN <id>` or
`RESUME <id>`), write the input to the trigger's artifact path, then use the Skill tool on `ship-run` with that id.
**Orchestrator excerpt** `skills/ship-run/SKILL.md`:
```md
You are the orchestrator of "Ship a ticket". You never do a step's work yourself. Run
`fb.sh state $RUN` first and skip every step it lists as done.
## Stage 1
### Plan · Agent step (planner)
`fb.sh step $RUN plan start`; dispatch agent `planner` named `plan` with the prompt
"Run $RUN. Job: .flowbench/jobs/ship/plan.md". On `REPORT plan DONE`: `fb.sh step $RUN plan done`.
On `REPORT plan BLOCKED …`: `fb.sh halt $RUN plan "<reason>"` and ask the human.
## Stage 2
### Approve plan · Gate
Show `.work/runs/$RUN/plan.md` and ask: "Build this plan?". Wait for the answer; never decide yourself.
| Answer | Record | Then |
|---|---|---|
| approve | `fb.sh gate $RUN approve approve` | Stage 3: Done |
| reject | `fb.sh gate $RUN approve reject "<comment>"`, then `fb.sh attempt $RUN c4 3` | `ATTEMPT n/3` → back to Plan with the comment; `EXHAUSTED` → `fb.sh halt`, ask the human |
```
A **check** section: `bash .flowbench/bin/fb.sh check $RUN tests-red -- bash .flowbench/scripts/verify-red.sh <args>`
→ last line `VERDICT PASS tests-red` / `VERDICT FAIL tests-red exit=<n>` (the kit prints it from the
exit code; authors only exit 0/non-0), then the pass/fail table. **Settings fragment**
`payload/settings.json`: `permissions.allow` = `Bash(bash .flowbench/bin/fb.sh *)` + one
`Bash(bash .flowbench/scripts/<file> *)` per script + union of agents' allow; `ask`, `deny`
unions; `worktree.baseRef: "head"` when any agent uses `workspace: worktree`.

## 5 · FileTree, origins, output layout

Types: `FileTree`, `FileEntry`, `LineOrigin`, `Origin`, `FilePolicy` in types.ts §3. Every emitter
writes through `LineWriter.add(text, origin)`; `finish()` merges adjacent equal origins into
ranges. A test asserts full coverage for every file. `origins.json` (harness-only) stores
`{path: LineOrigin[]}` so the web preview and a future `flowbench explain` read it.

```
<harness>/                               policy
├── README.md  VERSION  .gitattributes   harness-only (VERSION = harness version; eol=lf for *.sh *.md *.json)
├── harness.json                         harness-only  the source WorkflowFile, canonical
├── harness.lock.json                    harness-only  name, version, sourceHash, tree hash, compiler + kit version
├── origins.json  manifest.json (copy)   harness-only
├── install.sh  uninstall.sh             harness-only  kit: `node "$(dirname "$0")/bin/dress.mjs" dress "${1:-.}" "$@"`
├── bin/dress.mjs                        harness-only  kit: bundled planDress/planUndress + fs adapter
└── payload/
    ├── claude/                          managed → <target>/.claude/
    │   ├── agents/<agent>.md
    │   ├── skills/<command>/SKILL.md  skills/<wf>-run/SKILL.md  skills/<lib skill>/…
    │   └── flowbench/  VERSION manifest.json  bin/fb.sh  jobs/<wf>/<step>.md  artifacts/  rules/
    │                   scripts/  files/<agent>/  claude-md-snippet.md
    ├── settings.json                    json-merge → .claude/settings.json
    ├── claude-md-block.md               md-block   → CLAUDE.md
    ├── gitignore.lines                  lines      → .gitignore (.work/ .claude/worktrees/ *.flowbench-new)
    ├── gitattributes.lines              lines      → .gitattributes (`<folder>/** text eol=lf` per folder of managed files)
    └── config.env                       once       → .flowbench/config.env
```
Run state at run time: `.work/runs/<id>/{log.md, input.md, steps/<step>.status, loops/<id>.count,
gates/<step>.decision, channel.md, <artifacts>}` — plain files so bash needs no jq and a new session
resumes. `fb.sh` subcommands: `run-start, state, step, log, attempt, gate, check, script, post,
inbox, halt, config, preflight`. `preflight` checks: every manifest script exists and is executable,
every manifest permission is in `.claude/settings.json` (literal match), every target param set in
config.env, lock hashes of managed files, `.work/` ignored; ends `PREFLIGHT OK` or `PREFLIGHT FAILED <n>`.

## 6 · Dress, undress, upgrade

`planDress(harness: FileTree, target: TargetSnapshot, opts: DressOptions) → DressPlan` and `planUndress(target, opts)`
are pure (core/src/dress; types in types.ts §5). The CLI and `bin/dress.mjs` read the snapshot from disk, call the
planner, print the plan, and on apply write each file via temp + rename, base copies to
`.flowbench/base/<path>.base`, and the lock **last**.

Blockers (nothing written): target not a git repo (`--no-git` overrides); a touched path is dirty
(`--allow-dirty`); the lock names a different harness ("undress first"); `settings.json` is not JSON.

| Policy | Target state | Action |
|---|---|---|
| managed | absent | create |
| managed | equals new | skip |
| managed | in lock, unedited (sha = lock), new differs | update |
| managed | in lock, user edited, new = base | keep |
| managed | in lock, user edited, new ≠ base | 3-way (base, yours, new) with node-diff3 [R9]: clean → merge; else conflict, new beside it as `<path>.flowbench-new` |
| managed | exists, not in lock (foreign) | conflict, new beside it as `<path>.flowbench-new` (not in the lock until yours equals it); `--force` → backup (`<path>.bak`) then overwrite |
| managed | in lock, gone from new harness | unedited → delete; edited → orphan (kept, reported) |
| once | absent / present | create / keep (`--set k=v` only on create; later edits are the user's) |
| json-merge | any | parse (absent = `{}`); arrays under `permissions.{allow,ask,deny}` unioned keeping the user's order then ours; missing keys added; existing scalars never changed; record each addition in that file's `lock.merges[]` entry (one per path: `.claude/settings.json`, `.codex/hooks.json`) |
| md-block | any | (CLAUDE.md, AGENTS.md) replace text between `<!-- flowbench:begin <name> -->` and `<!-- flowbench:end <name> -->`, else append the block; create the file if absent |
| lines | any | (.gitignore, .gitattributes) append lines not already present (exact match); record them in the lock's `gitignore` / `gitattributes` |

`--force` turns conflicts into backup+overwrite; `--dry-run` prints the plan only. **Idempotent:** a
re-dress with the same harness is all `skip`/`keep` and rewrites nothing, not even the lock.
**Upgrade** = dress a newer version of the same harness name (same table; deletes come from the
lock). **Undress** (reverse, from the lock): unedited managed → delete; edited → keep and report
(`--force` → `.bak` + delete); remove our settings additions still present (never a user entry);
remove the CLAUDE.md block (and the file if we created it and it is now empty); remove our
.gitignore and .gitattributes lines (and the file if we created it and it is now empty); delete `config.env` only if unedited; delete base copies, the lock, empty dirs.

## 7 · CLI

| Command | Does | Exit |
|---|---|---|
| `flowbench validate <workflow.json> [--target t,…] [--json]` | parse + validate; one line per diagnostic | 0 clean/warnings, 1 errors |
| `flowbench compile <workflow.json> --out <dir> [--target t,…] [--force] [--json]` | compile, write the tree (refuses a non-empty dir without `harness.lock.json` unless `--force`; removes files of the previous compile) | 0, 1 errors |
| `flowbench dress <target> --harness <dir\|workflow.json> [--dry-run] [--force] [--allow-dirty] [--no-git] [--set k=v]… [--json]` | plan; print `CREATE path`, `UPDATE`, `MERGE`, `CONFLICT path: reason`… then the summary; apply unless dry run | 0, 1 conflicts/blockers |
| `flowbench undress <target> [--dry-run] [--force] [--json]` | reverse from the lock | 0, 1 |
| `flowbench diff <a> <b> [--target t,…] [--json]` | a, b = workflow.json or harness dir; `+ ~ -` per file and a summary; `diff <a> --repo <repo>` = `dress --dry-run` | 0 same, 1 differs |
| `flowbench doctor <repo> [--json]` | the dressed targets, each CLI's `--version`, then the repo's `fb.sh preflight` | 0, 1 a CLI missing or preflight failed |

Usage errors exit 2. Args parsed with Node's `util.parseArgs` (no dependency). `--json` output is
the schema types (`Diagnostic[]`, `DressPlan`), so the web app can read a pasted plan.

## 8 · Web app

- **Stack:** Vite + React 19 + TS; canvas **@xyflow/react 12** [R1, R2]; Tidy up with **@dagrejs/dagre** [R4];
  state **zustand** (React Flow's own choice [R5]); zip **fflate** `zipSync` (compresses, Unix mode for executables) [R8].
- **State:** one store: `doc: WorkflowFile` (sole truth; nodes/edges derived per render, positions written to `layout`),
  `ui` (selection, open workflow, drawer, route), `history` (past docs, undo/redo, max 100). `doc` autosaves to
  localStorage; open/save `.json`; the local Library lives in IndexedDB.
- **Core in the browser:** `validate(doc)` on every change (debounced 150 ms, memoised by canonical hash) feeds badges,
  the Validate drawer and the status pill; `compile(doc, {kit: KIT})` runs when the preview opens, cached by hash.
  A Web Worker only if the fixture takes > 50 ms. `isValidConnection` calls the same graph checks (C13, F6, F7) [R7].
- **Screens** (`03-product-design.md` §3): Library, Canvas + inspector, Validate drawer, Compile preview (tree, file
  view with an `origins` gutter, `diffTrees` vs the last compile), Dress / export (zip = the tree at harness paths;
  the plan step reads a pasted `dress --dry-run --json`, or a folder picked read-only in Chromium, and runs
  `planDress` locally). The browser never writes into a repo.
- **Positioning:** CC Workflow Studio [R10] also uses React Flow and exports `.claude/agents`; our edge is typed
  artifacts, a reusable Library, the manifest + counter kit, and safe, reversible dressing.

## 9 · Testing

| Layer | What | Tool |
|---|---|---|
| schema | zod ⇔ types equality; JSON Schema generated is committed and up to date; fixtures parse | vitest, `expectTypeOf` |
| core unit | each rule has one failing fixture (`fixtures/invalid/<rule>-*.json`) and the valid fixture passes; graph (stages, depth, cycles); each emitter; LineWriter coverage; planDress table: one test per row; json-merge and md-block round-trip; undress ∘ dress = identity | vitest |
| golden | `compile(pad-like)` equals `fixtures/pad-like/golden/` byte for byte for generated files (kit files compared to the kit, so kit edits don't churn the golden); `npm run golden:update` rewrites it and the diff is reviewed by a human | vitest |
| kit | `bash -n` and shellcheck (if installed) on every script; `fb.sh` behaviour (attempt counts, EXHAUSTED at max, gate records, check verdict lines, state/resume) in a temp dir | vitest + child_process |
| e2e CLI | temp git repo with its own settings.json + CLAUDE.md: dress → assert files, merged settings, block, lock, `fb.sh preflight` = `PREFLIGHT OK`; commit; re-dress = 0 changes; edit a managed file, dress v2 → merge/conflict; undress → content equals the pre-dress commit; `install.sh` path works with the zip | vitest + git |
| e2e web | SC9 flow; zip hash = CLI hash; screenshots 1440/768 for the evaluator | Playwright |
| live | SC10 manual run with `claude`, transcript in `docs/smoke/` | human |

`npm run gate` = typecheck + lint + unit + golden + e2e (02-dev-workflow).

## 10 · Importing the POC mock's export (later)

| Mock (`flowbench.workflow/v0`, `cmodel.js`) | v1 |
|---|---|
| `nodes[].kind` trigger/agent/script/check/gate/subflow/end | step `kind` (subflow → `workflow`, `subflows[]` → `workflows[]`) |
| `node.label`, random `n123` ids | `name`; id = slug of label (deduped) |
| `edges[].from/to` `"node.port"`, `@ctl` | `PortRef`; `@ctl` → no port (`after`) |
| edge `facets.retry.max_attempts`, gate `reject` handoff | `kind: loop`, `maxAttempts` |
| `dispatch` facets `max_live`, `join` | `fanOut`, `join` (`fire and forget` → `first`) |
| `read` edge / `ask` edge | target's `reads[]` / `peers` |
| `agents[].facets` identity, system/package, provider_and_model, tools_and_permissions, hooks, limits, workspace | `AgentDef` name, description, system, model, tools + permissions, hooks, limits, workspace |
| agent `files` `skills/<n>/SKILL.md` | `library.skills[]` + agent `skills` |
| `artifacts[]` 5 facets | `ArtifactType` format (structure), path (storage); the rest dropped |
| `rules[]`, `plugins[]` | `RuleDef` (scope.roles → appliesTo); plugins dropped with a warning |
| agent facet `task.done_when "text \| checker"` | `doneWhen[{text, judgedBy}]` |

## 11 · Agent authoring (skill + MCP server)

Goal (G14): an AI agent defines a workflow without touching the app's code. The workflow file stays
the one source of truth; the agent edits it in one of two ways.

1. **Skill** `skills/flowbench-author/` (installed for this repo as `.claude/skills/flowbench-author/`,
   a test keeps the copies identical): `SKILL.md` (the loop), `reference.md` (concepts, fields,
   common rules), `example.workflow.json` (the minimal example, which is exactly what the scripted
   MCP build in `packages/mcp/test/e2e.test.ts` writes). Without the server the loop is: edit the
   JSON → `flowbench validate <file> --json` → fix → `flowbench compile` + `diff`.
2. **MCP server** `packages/mcp`. Tools take a workflow file path (relative to the server's working
   folder; a mutating tool on a missing file starts a blank workflow named after it):

| Group | Tools |
|---|---|
| Read | `get_schema`, `list_examples`, `get_example`, `describe` (compact summary with effective ports and the checks), `list_library`, `validate`, `compile_preview` (file list, tree hash, optional contents), `diff` (against a workflow.json or harness folder) |
| Library | `add_library_entry`, `update_library_entry` (null removes a field; a rename follows every reference), `remove_library_entry` (lists what still uses it) |
| Blocks | `new_workflow`, `set_harness` (meta, params), `add_workflow` (nested), `add_step`, `update_step` (an id rename follows connections, peers, judgedBy, onExhausted, layout), `remove_step` |
| Wiring | `connect` (creates a missing authored port, typed from the other end; one port on a side may be left out), `disconnect`, `set_loop` |

Every mutation: read the file as JSON → edit a copy (`src/ops.ts`, pure) → `parseWorkflow` (S0; a
failing edit is refused and nothing is written) → write atomically (temp + rename, `JSON.stringify(doc,
null, 2)` + LF, the web app's `docText`) → `validate` → return `did`, `notes` and the checks (CLI
`diagnosticLine` text). Graph-level errors are allowed so a workflow can be built one call at a time.
References are names; an unknown one is refused with `valid: [...]`. New objects follow the key order of
`types.ts`; edits keep existing keys in place. Layout: positions of other blocks never move; a new
block is placed right of the rest only when the layout is complete, otherwise the editor's Tidy up
lays it out. `compile_preview` and `diff` use the CLI's `COMPILER_VERSION`, kit and `loadTree`, so a
preview hash equals `flowbench compile`. Tests: one block per tool (`test/tools.test.ts`), the
scripted build over an in-memory transport with the CLI hash check (`test/e2e.test.ts`), the skill
copies (`test/skill.test.ts`), and the web app opening the built file
(`apps/web/test/editor/mcp-open.test.ts`). Registration: `docs/mcp.example.json`.

3. **Agent panel in the editor** `packages/studio` + `apps/web/src/claude/` + `apps/web/src/settings/`.
   The Vite dev server (`apps/web/vite.config.ts`, plugin `flowbench-claude-panel`) loads
   `@flowbench/studio` through `ssrLoadModule` on the first request under `/__flowbench/claude`. The
   server is an **Agent Client Protocol** client (`@agentclientprotocol/sdk` 2.12.1, ACP v1): per turn it
   starts the agent chosen on Settings · Agent over stdio (`agents.ts`: Claude Code through
   `@agentclientprotocol/claude-agent-acp`, Codex through `codex-acp`, Gemini CLI with `--acp`),
   `initialize`s, then `session/resume` (or `session/load`, replay ignored) when the stored session key —
   agent, model, folder, hash of instructions + readable folders — still matches, else `session/new`; sets
   the model through the agent's `category: "model"` config option; sends the message (attachments as
   text/image blocks; instructions as `systemPrompt` when the agent supports it, else ahead of the first
   message) with `session/prompt`. (2026-12-03: only Find's agent ask uses it now, with no MCP
   servers; the editor's Assistant and its workflow tools run on the Assistant service.) `session/update`
   maps to events (`agent_message_chunk` → text, `tool_call(_update)` → tool lines, `usage_update` → cost);
   every `session/request_permission` is asked, with the tool's command or path as `detail`. Agent
   specifics live only in `agents.ts` (e.g. Claude Code gets `_meta.claudeCode.options` with no tools or
   read-only tools and no settings). Settings: `GET /agents` (installed? API-key env names), `PUT /config`
   (`.flowbench/config.json`), `POST /agents/test` (initialize + session/new, models, no tokens). Tests:
   `packages/studio/test/acp.test.ts` (a fake in-process ACP agent: mapping, MCP over HTTP and the
   bridge, permissions, resume guard, routes), `paths.test.ts`, `chats.test.ts`, `live.test.ts`
   (`FLOWBENCH_LIVE=claude`, real agents), and `apps/web/test/claude/*`.

### 11.4 · Runs from the app (studio server, `packages/studio/src/runs/`)

The studio server walks a dressed folder's workflow itself (docs/engine.md): one ACP session per
agent step, every move a run-state command answered in-process by `state.ts` (fb.sh's files and
format) or an fb.sh call for git and the lock. No process lives between drives: a run that waits is
a file on disk (`waits/<key>.wait`, contract v5), and answering starts the next drive. The table
below still describes the files around the run; `manager.ts` is split into `common`, `files`,
`records`, `folders`, `lifecycle`, `walk`, `engine-io`, `agent-turn` and `state`, and the
orchestrator turn it describes is retired.

| File | Holds |
|---|---|
| `types.ts` | `RunRecord`, `EngineRecord`, `WaitFile` (server-only); it re-exports the runs API shapes (`RunState`, `StepRow`, `NeedsItem`, `RunSummary`, `RunView`, `TranscriptLine`, `RunEvent`, launch and folder rows), which live in `packages/schema/src/runs.ts` so the app and the MCP tools import the same definitions |
| `fb.ts` | The injectable runner `Fb = (folder, args, stdin?) => {code, stdout, stderr}` (`shellFb`: `bash .flowbench/bin/fb.sh …`, cwd = folder, 60 s); pure parsers of `fb.sh state` (the WAIT line is `/^WAIT (\S+) (gate\|halt) "(.*)"$/`), `log.md` and wait files; `readDisk` (log, waits, `abandoned`, loop targets, the run's files without fb.sh internals) |
| `derive.ts` | Pure. `stepRows` (stage order, nested workflows and `<key>.<n>` items indented, timings from log.md, tries from RETRY, gate from GATE; a step with an open WAIT reads `start` with `waiting: true`, the root trigger reads `done` once the run exists), `waitItem` (gate answers with consequences from manifest decisions + LOOP counts; halt = Retry / Abandon…), `mergeItems` (one item per open wait: a re-asked wait whose `since` changed keeps the open item of its key; a re-asked wait the person already answered in the app stays answered by you until log.md shows GATE / HALTED / STEP start for the key after the answer (`answeredHere`, `untakenAnswers`); an open wait gone from disk = answered elsewhere), `deriveRun` (abandoned › End done = done / failed › turn in flight = running or needs-you with an open permission › any open item = needs-you › stopped) |
| `store.ts` | `<repo>/.flowbench/runs/<rid>.json` (the record: session, items and answers, turn flag; never step status; atomic) and `<rid>.ndjson` (transcript, agent text merged per message) |
| `manager.ts` | Start (folder in readDirs, dressed, command in `entries`, Claude only via `AgentSpec.runMeta`; `preflight`, `run-start --new --worktree` (each run gets its own git worktree `<repo>/.work/run-wt/<id>` on branch `flowbench/<id>`; the record keeps `folder` = the repo and `dir` = that worktree, from fb.sh's `DIR` line), `put` the inputs), turns (`run-start --resume` from the repo, which makes a removed worktree again, then `runAcpTurn` with cwd = the run's `dir` and readDirs = `dir` + the repo (the run folder `.work/runs/<id>/` lives in the repo's main checkout), no MCP server, `sessionMeta = runMeta()` = `{claudeCode:{options:{settingSources:['project']}}}`, `permissions:'ask'`, the two-line prompt naming the workflow's orchestrator skill `manifest.workflows[].skill`, never the entry skill), at most one turn per run (`lives`); runs with their own worktree go side by side in one repo. The per-folder lock `busy` is held only while a launch dresses and commits, while a run starts, and by the turns of a run without `dir` (a record from before run worktrees reads as `dir` = `folder` and works in the repo's checkout, one turn there at a time, 409); `fb.sh state` / `abandon` run in the run's `dir` while it exists; `file(rid, path)` reads from `dir` (a `.work/` path it does not have from the repo), refresh after tool events (300 ms), every 3 s and at the end; a turn that ends `end_turn` with nothing open becomes a question item; answers (gate / halt retry / reply start the next turn, queued when the asking turn is still ending and kept in the record as `pending` until a turn carries it; Resume sends `pending`, or an app answer the run asked again for, else "Resume it."; permission resolves the ACP request; halt abandon runs `fb.sh abandon`), stop (`session/cancel`), resume, abandon; `GET /runs` reuses the cached view of a finished run (no `fb.sh state`); on the first request after loading, a record left with a turn becomes Stopped "Interrupted when the server stopped" and its permissions expire |
| `routes.ts` | `GET /runs/folders`, `GET/POST /runs`, `GET /runs/<rid>`, `GET /runs/<rid>/file?path=` (a file: text/plain, ≤ 256 KB; a folder: `{ok, dir: true, files:[{path,size,mtime}]}` as application/json, recursive, ≤ 500; no `..`, absolute or `.git` in any case), `POST /runs/<rid>/answer\|stop\|resume\|abandon`, `GET /runs/stream` (SSE `data: <RunEvent>`, `: ping` every 15 s). Every POST under `/runs` needs `content-type: application/json` (415) and a `Sec-Fetch-Site` of `same-origin` or `none` when sent (403), so a page on another site cannot start or steer a run. Mounted by `http.ts` before its 404, behind the same local-only check |
| `launch.ts` | "Run this workflow" (design-2 §1.3). `POST /runs/launch/plan` `{project, workflow, version, doc, folder, replace?}` writes nothing and answers a `LaunchPlan`: **Compile** (`validate` has no errors, the targets include `claude`, `compile(doc, {kit: KIT, compilerVersion: '0.1.0', targets})`: the CLI's call, so the same hash), **Check** (folder in readDirs, a git repo on a branch that is not a run branch `flowbench/*` (the dress commits there and a new run starts from it: the fix names the default branch to check out), not busy, no other harness in the lock; unfinished runs in the repo do not stop a new one (the text says how many are open), no dirty path, except the files the lock owns when the lock already has this hash: those go to Commit), **Dress** (skip when the lock has this hash and `planIsNoop`; else `planDress(tree, snapshot, {set: param defaults})`, never `force` / `allowDirty`; a conflict or blocker fails it. A conflicting managed file (the repo's own file where the harness writes one, e.g. its own `.claude/agents/owner.md`) is offered back as the failed step's `replace`: the dialog's "Use the workflow's version" plans again with `{replace: [paths]}` in the body, and `planDress(…, {replace})` writes the harness's version over it (no `.flowbench-new`, no `.bak`: the committed original stays in git history; an uncommitted one makes Check ask to commit or set it aside first). This works wherever the dialog does, in Docker too, where the Dress page's folder picker cannot), **Commit** (`Dress with <name> <version> (#<hash8>)`, the paths the dress writes, its base copies and the lock), **Preflight**, **Start**. The plan is kept 10 min under `token = sha256(tree hash, folder, HEAD, dirty paths, the dress steps)`. `POST /runs/launch` `{token, inputs, command?}` plans again (409 with the new `plan` when the token differs), holds the folder, then `applyPlan`, `git add -A -- <paths>` + `git commit -- <paths>` (only the paths git shows changed among them), `fb.sh preflight` (must end `PREFLIGHT OK`), and `start(…, {preflighted, held, project, version, harnessHash})`, sending a `launch` RunEvent per stage change; answers `{ok, rid}` or `{ok:false, error, steps}` (200). Success puts the folder first in `runs.recent[project]` |
| `git.ts` | `gitInfo` (repo, branch, HEAD, dirty paths), `commitPaths`, `defaultBranch` (origin/HEAD, else main / master) and `isRunBranch` |

`GET /runs?project=<id>` answers that project's runs plus the runs with no project; `GET /runs/folders?project=<id>` puts the project's recent repos first (`recent: true`) and adds `git` and the lock's `harness.hash`. Records and summaries carry `project`, `workflowId`, `version`, `harnessHash`; `StepRow.outputs` lists a step's manifest output paths with `{run}` replaced. `config.json` keeps `runs.recent` (at most 5 per project); `configStore.save` keeps that key. Tests: `packages/studio/test/launch.test.ts` (real compiler, kit, dresser and preflight on temp git repos).

`globalThis.__flowbenchBusy` counts turns in flight; `vite.config.ts` does not reload the studio module
while it is above 0. SSE listeners live in `globalThis.__flowbenchRunStreams`, so open streams keep
getting events after a reload. `acp.ts` `AcpTurn` gained `sessionMeta?` (replaces the agent's own); every permission is asked,
with the tool's `command` / `file_path` / `path` as `detail` on the permission event. Tests: `packages/studio/test/runs.test.ts` (a fake ACP agent and a fake `Fb`
over a real temp folder).

## 12a · Targets (Decided 2026-11-29)

A workflow compiles for one or more coding agents: `harness.targets` (default `[{id: "claude"}]`)
or the CLI's `--target claude,codex,pi`. Design and verification notes:
`research/harness-targets.md` §5–6. Decided 2026-11-29: the runtime and lock live in
`.flowbench/` (kit 0.4; a kit 0.3 repo upgrades on its next dress); Codex and Pi run agent steps
in exec mode (`fb.sh dispatch` + `.flowbench/targets/<t>/launch.sh`), Claude keeps native
subagents; models come from a per-target alias map plus `AgentDef.models`; no cross-target steps;
a permission a target cannot enforce is a warning (T4); the orchestrator is always an interactive
session.

- **compile** (`core/src/compile/targets/`): shared parts once (jobs, rules, artifacts, scripts,
  agent files, manifest, config, kit), then, when an exec target is on, the exec layer once
  (`shared.ts`: roles in `.flowbench/agents/`, entries, orchestrators and library skills in
  `.agents/skills/` with the exec `Dispatcher`, the `AGENTS.md` block), then each adapter's
  `emit`: `claude.ts` (today's files), `codex.ts` (launcher, `agents/openai.yaml`,
  `.codex/rules/flowbench.rules`, `.codex/hooks.json`), `pi.ts` (launcher, `.pi/prompts/`,
  `.pi/extensions/flowbench-guard.ts`). `harness.lock.json` lists `targets` unless it is Claude
  alone. Goldens: `fixtures/pad-like/golden{,-codex,-pi,-multi}/`, with a test that every file of
  the three-target tree equals the one-target file.
- **validate**: T1 (unknown or repeated target, unknown `models` key), T2 (no model on a target),
  T3 (tool list not enforced or dropped), T4 (permission not enforceable), T5 (memory, hook event,
  live message or peers, JSON item list), T6 (orchestration, dispatched workflow block on exec),
  T7 (Codex bundled skill or Pi command name). F4 and F14 only when Claude is a target.
- **dress**: lock v2 (`flowbench.lock/v2`) has `targets`, an `owner` per file (`ownerOf`, from the
  target path: `.claude/`, `CLAUDE.md` → claude; `.codex/`, `openai.yaml` → codex; `.pi/` → pi;
  `.flowbench/targets/<t>/` → t; else shared) and `merges[]`, one per JSON merge or Markdown block
  (`.claude/settings.json`, `.codex/hooks.json`, `CLAUDE.md`, `AGENTS.md`), each undone on its
  own. A change of target set is an upgrade; a dropped target's merge is taken back to the user's
  bytes. `normalizeLock` reads a v1 lock (`settings`, `claudeMd`).
- **fb.sh** (docs/fb-sh-contract.md v4): `dispatch`; `preflight` checks the settings only when
  Claude is a target and, per exec target, its launcher and permission file, warns when its CLI
  is missing and reminds about project trust. `flowbench doctor <repo>` adds each CLI's version.

## 12 · Stack and sources

TypeScript 5.x strict, Node ≥ 20 (ESM, `util.parseArgs`, global `crypto` not needed: sha256 via
@noble/hashes so core stays sync in Node and browser [R11]); vitest; ESLint flat config; tsup for
package builds and esbuild for `bin/dress.mjs`; `yaml` for frontmatter (stringify with fixed key order).

- [R1] React Flow, <https://reactflow.dev/> and `@xyflow/react` on npm (MIT, v12), <https://www.npmjs.com/package/@xyflow/react>
- [R2] Node-editor comparison (React Flow vs Rete.js vs LiteGraph, Sep 2026): React Flow for React workflow UIs, largest community, active; LiteGraph unmaintained since 2024. <https://www.pistack.xyz/posts/2026-09-09-node-based-ui-editors-react-flow-rete-litegraph-comparison/>
- [R3] Zod JSON Schema (`z.toJSONSchema`, draft 2020-12 default), <https://zod.dev/json-schema>
- [R4] React Flow layouting guide: dagre recommended for tree-like flows, ~40 KB vs elkjs ~1.4 MB, <https://reactflow.dev/learn/layouting/layouting>
- [R5] React Flow state management with zustand, <https://reactflow.dev/learn/advanced-use/state-management>
- [R6] Claude Code subagents: frontmatter fields; subagents may spawn subagents up to three levels; SendMessage between named agents, <https://code.claude.com/docs/en/sub-agents>; skills frontmatter (`disable-model-invocation`, `user-invocable`, `argument-hint`, `context: fork`), <https://code.claude.com/docs/en/skills>
- [R7] React Flow connection validation (`isValidConnection`), <https://reactflow.dev/examples/interaction/validation>
- [R8] client-zip README size/speed table (fflate 11 kB gz, faster than JSZip; client-zip does not compress), <https://github.com/Touffy/client-zip>
- [R9] node-diff3 (diff3 merge), <https://github.com/hfour/node-diff3>
- [R10] CC Workflow Studio README, <https://cdn.jsdelivr.net/gh/breaking-brake/cc-wf-studio@main/README.md>
- [R11] @noble/hashes, <https://npmjs.com/package/@noble/hashes>
